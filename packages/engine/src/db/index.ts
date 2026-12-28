import type { ApiCacheStore } from '@iwanttowatch/core'
import { eq, lte } from 'drizzle-orm'
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import { apiCache, appSettings, type Schema } from './schema'

export * from './schema'
export * from './ddl'

export type EngineDb = BaseSQLiteDatabase<'sync', unknown, Schema>

export function utcnowIso(now = new Date()): string {
  return now.toISOString()
}

export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function addMsIso(ms: number, now = new Date()): string {
  return new Date(now.getTime() + ms).toISOString()
}

export function getSetting(db: EngineDb, key: string): string | null {
  const row = db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .get()
  return row?.value ?? null
}

export function setSetting(db: EngineDb, key: string, value: string | null): void {
  if (value === null) {
    db.delete(appSettings).where(eq(appSettings.key, key)).run()
    return
  }
  db.insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value } })
    .run()
}

export interface SecretCodec {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

export const noopSecretCodec: SecretCodec = {
  encrypt: (plain) => plain,
  decrypt: (stored) => stored,
}

export class DrizzleApiCacheStore implements ApiCacheStore {
  constructor(private readonly db: EngineDb) {}

  get(key: string): unknown | null {
    const now = utcnowIso()
    this.db.delete(apiCache).where(lte(apiCache.expires_at, now)).run()
    const row = this.db
      .select({ body: apiCache.body })
      .from(apiCache)
      .where(eq(apiCache.key, key))
      .get()
    if (!row) return null
    try {
      return JSON.parse(row.body)
    } catch {
      return null
    }
  }

  set(key: string, value: unknown, ttlMs: number): void {
    const body = JSON.stringify(value)
    const expires_at = addMsIso(ttlMs)
    this.db
      .insert(apiCache)
      .values({ key, body, expires_at })
      .onConflictDoUpdate({ target: apiCache.key, set: { body, expires_at } })
      .run()
  }
}
