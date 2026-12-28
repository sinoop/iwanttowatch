/**
 * One-time read-only migration tool from the legacy Python/SQLAlchemy SQLite database
 * into a clean v1 Drizzle SQLite database.
 *
 * - Opens the source database strictly read-only (never touches or locks it for writes).
 * - Copies all 32 tables in foreign-key dependency order, preserving IDs, Argon2id
 *   password hashes, JSON payloads, and normalizing SQLAlchemy naive UTC timestamps
 *   to ISO-8601 UTC strings (YYYY-MM-DDTHH:MM:SS.sssZ).
 * - Verifies exact row-count parity per table and runs PRAGMA foreign_key_check.
 */

import fs from 'node:fs'
import path from 'node:path'
import { openNodeDatabase } from '@iwanttowatch/engine/node'
import Database from 'better-sqlite3'

export const MIGRATION_TABLES = [
  'users',
  'app_settings',
  'connector_status',
  'titles',
  'api_cache',
  'invites',
  'user_titles',
  'personas',
  'import_jobs',
  'import_rows',
  'library_items',
  'rating_prompts',
  'availability',
  'recommendations',
  'feedback',
  'shortlist',
  'declutter_marks',
  'group_shortlist',
  'vote_sessions',
  'voters',
  'votes',
  'taste_shares',
  'guests',
  'feed_builds',
  'scoped_feed_builds',
  'scoped_feed_items',
  'ai_picks',
  'explanations',
  'opinion_clashes',
  'outlier_reviews',
  'llm_calls',
  'favorite_people',
] as const

const DATETIME_COLUMNS = new Set([
  'created_at',
  'expires_at',
  'fetched_at',
  'updated_at',
  'generated_at',
  'finished_at',
  'playback_updated_at',
  'synced_at',
  'webhook_at',
  'checked_at',
  'until',
  'added_at',
  'marked_at',
  'built_at',
  'reviewed_at',
])

const SQLALCHEMY_DT_RE =
  /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/

export function normalizeLegacyTimestamp(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  const match = SQLALCHEMY_DT_RE.exec(trimmed)
  if (!match) return value
  const [, datePart, timePart, fracPart, tzPart] = match
  const ms = fracPart ? `.${fracPart.slice(0, 3).padEnd(3, '0')}` : '.000'
  const tz = tzPart ? (tzPart === 'Z' ? 'Z' : tzPart) : 'Z'
  if (tz === 'Z') {
    return `${datePart}T${timePart}${ms}Z`
  }
  const parsed = Date.parse(`${datePart}T${timePart}${ms}${tz}`)
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString()
}

export interface TableMigrationStats {
  table: string
  sourceRows: number
  targetRows: number
  copiedColumns: string[]
}

export interface MigrationReport {
  sourcePath: string
  targetPath: string
  tables: TableMigrationStats[]
  totalRowsCopied: number
  foreignKeyErrors: number
  mismatchedTables: string[]
  usersMigrated: number
}

export interface MigrateLegacyOptions {
  overwrite?: boolean
}

function getTableColumns(sqlite: Database.Database, table: string): string[] {
  const rows = sqlite.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]
  return rows.map((r) => r.name)
}

function getExistingTables(sqlite: Database.Database): Set<string> {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all() as { name: string }[]
  return new Set(rows.map((r) => r.name))
}

export function migrateLegacyDatabase(
  sourcePath: string,
  targetPath: string,
  options: MigrateLegacyOptions = {},
): MigrationReport {
  const resolvedSource = path.resolve(sourcePath)
  const resolvedTarget = path.resolve(targetPath)

  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`Source database not found: ${resolvedSource}`)
  }
  if (resolvedSource === resolvedTarget) {
    throw new Error('Source and target database paths must be different')
  }
  if (fs.existsSync(resolvedTarget)) {
    if (!options.overwrite) {
      throw new Error(
        `Target database already exists: ${resolvedTarget} (pass --overwrite to replace it)`,
      )
    }
    for (const suffix of ['', '-wal', '-shm']) {
      const candidate = `${resolvedTarget}${suffix}`
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate)
    }
  }

  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true })

  const source = new Database(resolvedSource, { readonly: true, fileMustExist: true })
  const targetHandle = openNodeDatabase(resolvedTarget)
  const target = targetHandle.sqlite

  try {
    const sourceTables = getExistingTables(source)
    const tableStats: TableMigrationStats[] = []
    let totalRowsCopied = 0

    target.pragma('foreign_keys = OFF')

    const runCopy = target.transaction(() => {
      for (const table of MIGRATION_TABLES) {
        if (!sourceTables.has(table)) {
          tableStats.push({ table, sourceRows: 0, targetRows: 0, copiedColumns: [] })
          continue
        }

        const srcCols = new Set(getTableColumns(source, table))
        const dstCols = getTableColumns(target, table)
        const commonCols = dstCols.filter((col) => srcCols.has(col))
        if (commonCols.length === 0) {
          tableStats.push({ table, sourceRows: 0, targetRows: 0, copiedColumns: [] })
          continue
        }

        const quotedCols = commonCols.map((c) => `"${c}"`).join(', ')
        const placeholders = commonCols.map(() => '?').join(', ')
        const selectStmt = source.prepare(`SELECT ${quotedCols} FROM "${table}"`)
        const insertStmt = target.prepare(
          `INSERT INTO "${table}" (${quotedCols}) VALUES (${placeholders})`,
        )

        let sourceCount = 0
        for (const row of selectStmt.iterate() as Iterable<Record<string, unknown>>) {
          const values = commonCols.map((col) => {
            const raw = row[col]
            if (DATETIME_COLUMNS.has(col)) {
              return normalizeLegacyTimestamp(raw)
            }
            return raw
          })
          insertStmt.run(...values)
          sourceCount += 1
        }

        const targetCountRow = target
          .prepare(`SELECT count(*) AS cnt FROM "${table}"`)
          .get() as { cnt: number }
        const targetCount = Number(targetCountRow.cnt)
        totalRowsCopied += targetCount
        tableStats.push({
          table,
          sourceRows: sourceCount,
          targetRows: targetCount,
          copiedColumns: commonCols,
        })
      }
    })

    runCopy()

    // Sync sqlite_sequence so future AUTOINCREMENT IDs continue cleanly above migrated IDs.
    const seqTables = target
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'")
      .all() as { name: string }[]
    if (seqTables.length > 0 && sourceTables.has('sqlite_sequence')) {
      const srcSeq = source.prepare('SELECT name, seq FROM sqlite_sequence').all() as {
        name: string
        seq: number
      }[]
      const upsertSeq = target.prepare(
        'INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?) ON CONFLICT DO NOTHING',
      )
      const updateSeq = target.prepare(
        'UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?',
      )
      for (const entry of srcSeq) {
        upsertSeq.run(entry.name, entry.seq)
        updateSeq.run(entry.seq, entry.name)
      }
    }

    target.pragma('foreign_keys = ON')
    const fkErrors = target.pragma('foreign_key_check') as unknown[]

    const mismatchedTables = tableStats
      .filter((s) => s.sourceRows !== s.targetRows)
      .map((s) => s.table)
    const usersStat = tableStats.find((s) => s.table === 'users')

    return {
      sourcePath: resolvedSource,
      targetPath: resolvedTarget,
      tables: tableStats,
      totalRowsCopied,
      foreignKeyErrors: fkErrors.length,
      mismatchedTables,
      usersMigrated: usersStat?.targetRows ?? 0,
    }
  } finally {
    source.close()
    targetHandle.close()
  }
}
