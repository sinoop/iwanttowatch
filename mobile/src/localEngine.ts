import {
  SCHEMA_V1_STATEMENTS,
  createLocalEngineApp,
  noopSecretCodec,
  schema,
  type EngineDb,
  type LocalEngineHost,
  type SecretCodec,
} from '@iwanttowatch/engine'
import { drizzle } from 'drizzle-orm/expo-sqlite'
import * as SecureStore from 'expo-secure-store'
import * as SQLite from 'expo-sqlite'

import appConfig from '../app.json'
import { mobileOnDeviceLlm } from './onDeviceLlm'

const DB_NAME = 'iwanttowatch.db'
const SECURE_PREFIX = 'securestore:'

let hostPromise: Promise<LocalEngineHost> | null = null

async function createSecureStoreCodec(): Promise<SecretCodec> {
  let available = false
  try {
    available = await SecureStore.isAvailableAsync()
  } catch {
    available = false
  }
  if (!available) return noopSecretCodec

  return {
    encrypt(plain: string): string {
      if (!plain) return ''
      const key = `iwtw_secret_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
      try {
        SecureStore.setItem(key, plain)
        return `${SECURE_PREFIX}${key}`
      } catch {
        return plain
      }
    },
    decrypt(stored: string): string {
      if (!stored) return ''
      if (!stored.startsWith(SECURE_PREFIX)) return stored
      const key = stored.slice(SECURE_PREFIX.length)
      try {
        return SecureStore.getItem(key) ?? ''
      } catch {
        return ''
      }
    },
  }
}

async function openLocalHost(): Promise<LocalEngineHost> {
  const sqlite = SQLite.openDatabaseSync(DB_NAME)
  sqlite.execSync('PRAGMA journal_mode = WAL;')
  sqlite.execSync('PRAGMA foreign_keys = ON;')
  for (const statement of SCHEMA_V1_STATEMENTS) {
    sqlite.execSync(statement)
  }

  const db = drizzle(sqlite, { schema }) as unknown as EngineDb
  const secrets = await createSecureStoreCodec()

  return createLocalEngineApp({
    db,
    secrets,
    version: appConfig.expo.version,
    onDeviceLlm: mobileOnDeviceLlm,
  })
}

/**
 * Lazily opens the on-device SQLite database and returns an in-process fetch handler
 * backed by @iwanttowatch/engine so the mobile app runs without a Docker server.
 */
export async function createLocalFetch(): Promise<typeof fetch> {
  if (!hostPromise) {
    hostPromise = openLocalHost().catch((err) => {
      hostPromise = null
      throw err
    })
  }
  const host = await hostPromise
  return host.fetch
}
