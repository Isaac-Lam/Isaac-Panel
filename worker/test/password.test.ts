import { createHash } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { describe, expect, test } from 'vitest'
import { hashPassword, verifyPassword } from '../src/password'

function tripleMd5(password: string) {
  const md5 = (value: string) => createHash('md5').update(value).digest('hex')
  return md5(md5(md5(password)))
}

describe('password hashing', () => {
  test('new hashes are PBKDF2-SHA256 with a random salt and reject the wrong password', async () => {
    const a = await hashPassword('correct horse')
    const b = await hashPassword('correct horse')
    expect(a).toMatch(/^pbkdf2\$sha256\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
    expect(a.length).toBeLessThanOrEqual(128)
    expect(a).not.toBe(b)
    const ok = await verifyPassword(a, 'correct horse')
    expect(ok).toEqual({ matched: true, needsUpgrade: false })
    const bad = await verifyPassword(a, 'wrong horse')
    expect(bad).toEqual({ matched: false, needsUpgrade: false })
    expect(await verifyPassword('', 'x')).toEqual({ matched: false, needsUpgrade: false })
  })

  test('bcrypt $2a $2b and $2y hashes match and request an upgrade', async () => {
    const base = bcrypt.hashSync('s3cret', 4)
    for (const prefix of ['$2a$', '$2b$', '$2y$']) {
      const stored = base.replace(/^\$2[aby]\$/, prefix)
      const result = await verifyPassword(stored, 's3cret')
      expect(result.matched).toBe(true)
      expect(result.needsUpgrade).toBe(true)
      expect((await verifyPassword(stored, 'other')).matched).toBe(false)
    }
  })

  test('legacy triple-MD5 matches and requests an upgrade', async () => {
    const stored = tripleMd5('admin')
    expect(await verifyPassword(stored, 'admin')).toEqual({ matched: true, needsUpgrade: true })
    expect((await verifyPassword(stored, 'admin2')).matched).toBe(false)
    expect((await verifyPassword('0'.repeat(32), 'admin')).matched).toBe(false)
  })
})
