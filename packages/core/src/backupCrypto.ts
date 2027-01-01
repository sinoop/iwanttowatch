/**
 * Pure TypeScript authenticated encryption for iWantToWatch data exports.
 * Uses PBKDF2-HMAC-SHA256 key derivation + XChaCha20-Poly1305 AEAD so backups
 * can be safely stored in iCloud Drive, Google Drive, or local files across
 * Node, browsers, and React Native Hermes with zero native dependencies.
 */

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { sha256 } from '@noble/hashes/sha2.js'

export const ENCRYPTED_BACKUP_FORMAT = 'iwanttowatch-encrypted-backup'
export const ENCRYPTED_BACKUP_VERSION = 1
export const DEFAULT_PBKDF2_ITERATIONS = 100_000
const MIN_ITERATIONS = 1_000
const MAX_ITERATIONS = 2_000_000
const SALT_BYTES = 16
const NONCE_BYTES = 24
const KEY_BYTES = 32

export class BackupCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupCryptoError'
  }
}

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT
  version: typeof ENCRYPTED_BACKUP_VERSION
  kdf: 'pbkdf2-sha256'
  iterations: number
  cipher: 'xchacha20-poly1305'
  salt: string
  nonce: string
  ciphertext: string
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = new Int16Array(128).fill(-1)
for (let i = 0; i < B64_ALPHABET.length; i += 1) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  const len = bytes.length
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0
    const b1 = i + 1 < len ? (bytes[i + 1] ?? 0) : 0
    const b2 = i + 2 < len ? (bytes[i + 2] ?? 0) : 0
    const triplet = (b0 << 16) | (b1 << 8) | b2
    out += B64_ALPHABET[(triplet >> 18) & 0x3f]
    out += B64_ALPHABET[(triplet >> 12) & 0x3f]
    out += i + 1 < len ? B64_ALPHABET[(triplet >> 6) & 0x3f] : '='
    out += i + 2 < len ? B64_ALPHABET[triplet & 0x3f] : '='
  }
  return out
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  if (clean.length % 4 !== 0) {
    throw new BackupCryptoError('Corrupted encrypted backup (invalid base64 length).')
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  const outLen = (clean.length / 4) * 3 - pad
  const out = new Uint8Array(outLen)
  let outIdx = 0
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i)
    const c1 = clean.charCodeAt(i + 1)
    const c2 = clean.charCodeAt(i + 2)
    const c3 = clean.charCodeAt(i + 3)
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new BackupCryptoError('Corrupted encrypted backup (invalid base64 characters).')
    }
    const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < outLen) out[outIdx++] = (triplet >> 16) & 0xff
    if (outIdx < outLen) out[outIdx++] = (triplet >> 8) & 0xff
    if (outIdx < outLen) out[outIdx++] = triplet & 0xff
  }
  return out
}

function defaultRandomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf)
    return buf
  }
  for (let i = 0; i < length; i += 1) {
    buf[i] = Math.floor(Math.random() * 256)
  }
  return buf
}

function buildAad(iterations: number, saltB64: string): Uint8Array {
  return new TextEncoder().encode(
    `${ENCRYPTED_BACKUP_FORMAT}:v${ENCRYPTED_BACKUP_VERSION}:pbkdf2-sha256:${iterations}:xchacha20-poly1305:${saltB64}`,
  )
}

/** Check whether a JSON string or parsed object is an iWantToWatch encrypted backup envelope. */
export function isEncryptedBackup(input: unknown): boolean {
  let obj: unknown = input
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed.startsWith('{')) return false
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return false
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false
  const rec = obj as Record<string, unknown>
  return rec.format === ENCRYPTED_BACKUP_FORMAT && rec.version === ENCRYPTED_BACKUP_VERSION
}

/**
 * Encrypt a plaintext JSON export string using a user passphrase.
 * Returns a self-describing JSON envelope safe to save to iCloud Drive, Google Drive, or local storage.
 */
export function encryptBackup(
  plaintext: string,
  passphrase: string,
  options?: { iterations?: number; randomBytes?: (length: number) => Uint8Array },
): string {
  if (passphrase.length < 4) {
    throw new BackupCryptoError('Choose a passphrase of at least 4 characters.')
  }
  const iterations = Math.max(
    MIN_ITERATIONS,
    Math.min(MAX_ITERATIONS, Math.floor(options?.iterations ?? DEFAULT_PBKDF2_ITERATIONS)),
  )
  const rng = options?.randomBytes ?? defaultRandomBytes
  const salt = rng(SALT_BYTES)
  const nonce = rng(NONCE_BYTES)
  const saltB64 = bytesToBase64(salt)

  const encoder = new TextEncoder()
  const key = pbkdf2(sha256, encoder.encode(passphrase), salt, {
    c: iterations,
    dkLen: KEY_BYTES,
  })
  const aad = buildAad(iterations, saltB64)
  const cipher = xchacha20poly1305(key, nonce, aad)
  const ciphertext = cipher.encrypt(encoder.encode(plaintext))

  const envelope: EncryptedBackupEnvelope = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: 'pbkdf2-sha256',
    iterations,
    cipher: 'xchacha20-poly1305',
    salt: saltB64,
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(ciphertext),
  }
  return JSON.stringify(envelope, null, 2)
}

/**
 * Decrypt an iWantToWatch encrypted backup envelope JSON string using the passphrase.
 * Throws BackupCryptoError if the passphrase is wrong or the file was tampered with.
 */
export function decryptBackup(envelopeText: string, passphrase: string): string {
  if (!passphrase) {
    throw new BackupCryptoError('Enter the backup passphrase.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(envelopeText)
  } catch {
    throw new BackupCryptoError('This file is not a valid encrypted backup.')
  }
  if (!isEncryptedBackup(parsed)) {
    throw new BackupCryptoError('This file is not an iWantToWatch encrypted backup.')
  }
  const env = parsed as Partial<EncryptedBackupEnvelope>
  if (
    env.kdf !== 'pbkdf2-sha256' ||
    env.cipher !== 'xchacha20-poly1305' ||
    typeof env.iterations !== 'number' ||
    !Number.isInteger(env.iterations) ||
    env.iterations < MIN_ITERATIONS ||
    env.iterations > MAX_ITERATIONS ||
    typeof env.salt !== 'string' ||
    typeof env.nonce !== 'string' ||
    typeof env.ciphertext !== 'string'
  ) {
    throw new BackupCryptoError('Unsupported or corrupted encrypted backup header.')
  }

  const salt = base64ToBytes(env.salt)
  const nonce = base64ToBytes(env.nonce)
  const ciphertext = base64ToBytes(env.ciphertext)
  if (salt.length !== SALT_BYTES || nonce.length !== NONCE_BYTES || ciphertext.length < 16) {
    throw new BackupCryptoError('Corrupted encrypted backup payload.')
  }

  const encoder = new TextEncoder()
  const key = pbkdf2(sha256, encoder.encode(passphrase), salt, {
    c: env.iterations,
    dkLen: KEY_BYTES,
  })
  const aad = buildAad(env.iterations, env.salt)
  try {
    const plainBytes = xchacha20poly1305(key, nonce, aad).decrypt(ciphertext)
    return new TextDecoder().decode(plainBytes)
  } catch {
    throw new BackupCryptoError('Wrong passphrase or corrupted backup file.')
  }
}
