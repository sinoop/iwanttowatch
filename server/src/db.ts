/**
 * Node SQLite database opener using better-sqlite3 + Drizzle ORM and the shared
 * @iwanttowatch/engine v1 schema & DDL.
 */

import { applySchemaV1, schema, type EngineDb } from '@iwanttowatch/engine'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'

export interface NodeDatabaseHandle {
  sqlite: Database.Database
  db: EngineDb
  close(): void
}

export function openNodeDatabase(path = ':memory:'): NodeDatabaseHandle {
  const sqlite = new Database(path)
  if (path !== ':memory:') {
    sqlite.pragma('journal_mode = WAL')
  }
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  applySchemaV1(sqlite)
  const db = drizzle(sqlite, { schema }) as unknown as EngineDb
  return {
    sqlite,
    db,
    close: () => sqlite.close(),
  }
}
