/**
 * Password hashing (Argon2id via @node-rs/argon2, interoperable with Python argon2-cffi)
 * and at-rest secret encryption (AES-256-GCM) for sensitive app_settings values.
 */

import crypto from 'node:crypto'
import type { SecretCodec } from '@iwanttowatch/engine'
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2'

const ENC_PREFIX = 'enc:v1:'
const ARGON2ID_ALGORITHM = 2

let dummyHashPromise: Promise<string> | null = null

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, {
    algorithm: ARGON2ID_ALGORITHM,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  })
}

async function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('iwanttowatch-dummy-password')
  }
  return dummyHashPromise
}

export async function verifyPassword(
  storedHash: string | null | undefined,
  password: string,
): Promise<boolean> {
  const target = storedHash || (await getDummyHash())
  try {
    const ok = await argon2Verify(target, password)
    return Boolean(storedHash) && ok
  } catch {
    return false
  }
}

export function createNodeSecretCodec(secretKey: string): SecretCodec {
  const derivedKey = crypto.createHash('sha256').update(`iwanttowatch:secrets:v1:${secretKey}`).digest()

  return {
    encrypt(plaintext: string): string {
      if (!plaintext) return plaintext
      if (plaintext.startsWith(ENC_PREFIX)) return plaintext
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv)
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      return `${ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`
    },

    decrypt(ciphertext: string): string {
      if (!ciphertext || !ciphertext.startsWith(ENC_PREFIX)) {
        // Legacy plaintext values (e.g. migrated from Python DB) pass through transparently.
        return ciphertext
      }
      const rest = ciphertext.slice(ENC_PREFIX.length)
      const parts = rest.split('.')
      if (parts.length !== 3) return ciphertext
      const [ivB64, tagB64, dataB64] = parts
      try {
        const iv = Buffer.from(ivB64!, 'base64url')
        const tag = Buffer.from(tagB64!, 'base64url')
        const data = Buffer.from(dataB64!, 'base64url')
        const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv)
        decipher.setAuthTag(tag)
        const plain = Buffer.concat([decipher.update(data), decipher.final()])
        return plain.toString('utf8')
      } catch {
        return ciphertext
      }
    },
  }
}

export function randomToken(byteLength = 24): string {
  return crypto.randomBytes(byteLength).toString('base64url')
}
