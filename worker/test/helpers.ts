import type { D1Database, Fetcher, KVNamespace, R2Bucket } from '@cloudflare/workers-types'
import { createApp } from '../src/app'
import type { Env } from '../src/env'

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[]
  get(...params: unknown[]): Record<string, unknown> | undefined
  run(...params: unknown[]): { changes: number | bigint, lastInsertRowid: number | bigint }
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
}

// Vite does not treat the experimental node:sqlite builtin as external.
const { DatabaseSync } = (globalThis as unknown as {
  process: { getBuiltinModule(name: string): { DatabaseSync: new (path: string) => SqliteDatabase } }
}).process.getBuiltinModule('node:sqlite')

export class MemoryKV {
  private store = new Map<string, { value: string, expiresAt?: number }>()
  readonly ttls = new Map<string, number | undefined>()

  async get(key: string): Promise<string | null> {
    const row = this.store.get(key)
    if (!row)
      return null
    if (row.expiresAt !== undefined && Date.now() > row.expiresAt) {
      this.store.delete(key)
      return null
    }
    return row.value
  }

  async put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> {
    const ttl = opts?.expirationTtl
    this.ttls.set(key, ttl)
    this.store.set(key, {
      value,
      expiresAt: ttl ? Date.now() + ttl * 1000 : undefined,
    })
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key)
    this.ttls.delete(key)
  }
}

class SqliteD1 {
  constructor(private readonly db: SqliteDatabase) {}

  prepare(sql: string) {
    const db = this.db
    return {
      _params: [] as unknown[],
      bind(...params: unknown[]) {
        return {
          all: async <T>() => {
            const results = params.length ? db.prepare(sql).all(...params) : db.prepare(sql).all()
            return { results: results as T[] }
          },
          first: async <T>() => {
            const row = params.length ? db.prepare(sql).get(...params) : db.prepare(sql).get()
            return (row ?? null) as T | null
          },
          run: async () => {
            const info = params.length ? db.prepare(sql).run(...params) : db.prepare(sql).run()
            return {
              success: true,
              meta: {
                changes: Number(info.changes ?? 0),
                last_row_id: Number(info.lastInsertRowid ?? 0),
              },
            }
          },
        }
      },
      async all<T>() {
        return this.bind().all<T>()
      },
      async first<T>() {
        return this.bind().first<T>()
      },
      async run() {
        return this.bind().run()
      },
    }
  }

  async exec(sql: string) {
    this.db.exec(sql)
    return { count: 0, duration: 0 }
  }
}

export class MemoryR2 {
  readonly objects = new Map<string, { body: Uint8Array, contentType?: string }>()

  async put(key: string, value: ArrayBuffer | Uint8Array | string, opts?: { httpMetadata?: { contentType?: string } }) {
    const body = typeof value === 'string'
      ? new TextEncoder().encode(value)
      : value instanceof Uint8Array
        ? value
        : new Uint8Array(value)
    this.objects.set(key, { body, contentType: opts?.httpMetadata?.contentType })
  }

  async get(key: string) {
    const row = this.objects.get(key)
    if (!row)
      return null
    const bytes = row.body
    return {
      httpMetadata: { contentType: row.contentType },
      async arrayBuffer() {
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      },
    }
  }

  async delete(key: string) {
    this.objects.delete(key)
  }
}

export interface TestEnv extends Env {
  kv: MemoryKV
  bucket: MemoryR2
  sqlite: SqliteDatabase
}

export function createTestEnv(overrides: Partial<Env> = {}): TestEnv {
  const sqlite = new DatabaseSync(':memory:')
  const kv = new MemoryKV()
  const bucket = new MemoryR2()
  const env: TestEnv = {
    DB: new SqliteD1(sqlite) as unknown as D1Database,
    KV: kv as unknown as KVNamespace,
    BUCKET: bucket as unknown as R2Bucket,
    bucket,
    ASSETS: {
      fetch: async () => new Response('asset-miss', { status: 404 }),
    } as unknown as Fetcher,
    kv,
    sqlite,
    ...overrides,
  }
  return env
}

export function createTestApp() {
  return createApp()
}

export interface ApiResult {
  status: number
  headers: Headers
  json: {
    code: number
    msg: string
    data?: any
  }
}

export async function callApi(
  app: ReturnType<typeof createApp>,
  env: Env,
  path: string,
  init: {
    method?: string
    body?: unknown
    token?: string
    ip?: string
    headers?: Record<string, string>
  } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {
    ...(init.headers ?? {}),
  }
  if (init.body !== undefined)
    headers['content-type'] = 'application/json'
  if (init.token)
    headers.token = init.token
  if (init.ip)
    headers['CF-Connecting-IP'] = init.ip
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }, env)
  const text = await res.text()
  let json: ApiResult['json']
  try {
    json = JSON.parse(text)
  }
  catch {
    json = { code: -999, msg: text }
  }
  return { status: res.status, headers: res.headers, json }
}
