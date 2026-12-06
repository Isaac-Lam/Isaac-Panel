import { createHash, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'

export const PBKDF2_ITERATIONS = 100_000
const PBKDF2_MAX_ITERATIONS = 600_000

export function safeEqual(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length)
    return false
  return timingSafeEqual(left, right)
}

function bytesToB64Url(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function b64UrlToBytes(value: string) {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4))
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/') + pad
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    out[i] = binary.charCodeAt(i)
  return out
}

function md5Hex(value: string) {
  return createHash('md5').update(value).digest('hex')
}

export function tripleMd5(password: string) {
  return md5Hex(md5Hex(md5Hex(password)))
}

async function pbkdf2Bits(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt,
    iterations,
    hash: 'SHA-256',
  }, key, 256)
  return new Uint8Array(bits)
}

export async function hashPassword(password: string) {
  const salt = new Uint8Array(16)
  crypto.getRandomValues(salt)
  const bits = await pbkdf2Bits(password, salt, PBKDF2_ITERATIONS)
  const encoded = `pbkdf2$sha256$${PBKDF2_ITERATIONS}$${bytesToB64Url(salt)}$${bytesToB64Url(bits)}`
  if (encoded.length > 128)
    throw new Error('password hash exceeds the user.password column')
  return encoded
}

async function verifyPbkdf2(stored: string, plain: string) {
  const parts = stored.split('$')
  if (parts.length !== 5 || parts[0] !== 'pbkdf2' || parts[1] !== 'sha256')
    return false
  const iterations = Number(parts[2])
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_MAX_ITERATIONS)
    return false
  let salt: Uint8Array
  let expected: Uint8Array
  try {
    salt = b64UrlToBytes(parts[3])
    expected = b64UrlToBytes(parts[4])
  }
  catch {
    return false
  }
  if (salt.byteLength === 0 || expected.byteLength === 0)
    return false
  const actual = await pbkdf2Bits(plain, salt, iterations)
  if (actual.byteLength !== expected.byteLength)
    return false
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

export function isBcryptHash(stored: string) {
  return stored.startsWith('$2a$') || stored.startsWith('$2b$') || stored.startsWith('$2y$')
}

export async function verifyPassword(storedHash: string, plain: string): Promise<{ matched: boolean, needsUpgrade: boolean }> {
  if (!storedHash)
    return { matched: false, needsUpgrade: false }
  if (storedHash.startsWith('pbkdf2$')) {
    const matched = await verifyPbkdf2(storedHash, plain)
    return { matched, needsUpgrade: false }
  }
  if (isBcryptHash(storedHash)) {
    let matched = false
    try {
      matched = bcrypt.compareSync(plain, storedHash)
    }
    catch {
      matched = false
    }
    return { matched, needsUpgrade: matched }
  }
  const matched = safeEqual(storedHash, tripleMd5(plain))
  return { matched, needsUpgrade: matched }
}
