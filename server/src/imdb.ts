/**
 * IMDb non-commercial ratings dataset downloader, local SQLite lookup index,
 * and catalogue backfill. Mirrors server/src/iwanttowatch/imdb.py.
 */

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { createGunzip } from 'node:zlib'
import {
  connectorStatus,
  getSetting,
  titles,
  utcnowIso,
  type EngineDb,
  type TitleRow,
} from '@iwanttowatch/engine'
import Database from 'better-sqlite3'
import { and, eq, isNotNull } from 'drizzle-orm'

export const IMDB_RATINGS_URL = 'https://datasets.imdbws.com/title.ratings.tsv.gz'
export const IMDB_SETTING = 'imdb_ratings'
export const IMDB_STATUS_KEY = 'imdb'
export const IMDB_REFRESH_AFTER_MS = 20 * 3600 * 1000
export const IMDB_TIMEOUT_MS = 120_000

export function isImdbEnabled(db: EngineDb): boolean {
  return getSetting(db, IMDB_SETTING) === 'on'
}

export function ratingsFilePath(dataDir: string): string {
  return path.join(dataDir, 'imdb-title-ratings.tsv.gz')
}

export function indexFilePath(dataDir: string): string {
  return path.join(dataDir, 'imdb-ratings-index.db')
}

export async function buildImdbIndex(tsvGzPath: string, dbPath: string): Promise<void> {
  const partial = `${dbPath}.part`
  fs.rmSync(partial, { force: true })
  const conn = new Database(partial)
  try {
    conn.pragma('journal_mode = OFF')
    conn.pragma('synchronous = OFF')
    conn.exec(
      'CREATE TABLE ratings (' +
        'imdb_id TEXT PRIMARY KEY, ' +
        'rating REAL NOT NULL, ' +
        'votes INTEGER NOT NULL' +
        ') WITHOUT ROWID',
    )
    const insertStmt = conn.prepare('INSERT OR REPLACE INTO ratings VALUES (?, ?, ?)')
    const insertBatch = conn.transaction((rows: [string, number, number][]) => {
      for (const [id, rating, votes] of rows) {
        insertStmt.run(id, rating, votes)
      }
    })

    const batch: [string, number, number][] = []
    const stream = fs.createReadStream(tsvGzPath).pipe(createGunzip())
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

    let firstLine = true
    for await (const line of rl) {
      if (firstLine) {
        firstLine = false
        if (line.startsWith('tconst\t')) continue
      }
      const parts = line.split('\t')
      if (parts.length >= 3) {
        const rating = Number.parseFloat(parts[1]!)
        const votes = Number.parseInt(parts[2]!, 10)
        if (parts[0] && Number.isFinite(rating) && Number.isFinite(votes)) {
          batch.push([parts[0], rating, votes])
        }
      }
      if (batch.length >= 50_000) {
        insertBatch(batch)
        batch.length = 0
      }
    }
    if (batch.length > 0) {
      insertBatch(batch)
    }
  } finally {
    conn.close()
  }
  fs.renameSync(partial, dbPath)
}

function currentIndexPath(dataDir: string): string | null {
  const src = ratingsFilePath(dataDir)
  const idx = indexFilePath(dataDir)
  if (!fs.existsSync(src) || !fs.existsSync(idx)) return null
  try {
    if (fs.statSync(idx).mtimeMs >= fs.statSync(src).mtimeMs) {
      return idx
    }
  } catch {
    return null
  }
  return null
}

const indexBuildsInFlight = new Map<string, Promise<string | null>>()

export async function ensureImdbIndex(dataDir: string): Promise<string | null> {
  const src = ratingsFilePath(dataDir)
  if (!fs.existsSync(src)) return null
  const existing = currentIndexPath(dataDir)
  if (existing) return existing
  const idx = indexFilePath(dataDir)
  const inflight = indexBuildsInFlight.get(idx)
  if (inflight) return inflight
  const promise = buildImdbIndex(src, idx)
    .then(() => idx)
    .finally(() => {
      indexBuildsInFlight.delete(idx)
    })
  indexBuildsInFlight.set(idx, promise)
  return promise
}

export function lookupImdbRatings(
  dataDir: string,
  imdbIds: readonly string[],
): Map<string, [number, number]> | null {
  const idx = currentIndexPath(dataDir)
  if (!idx) return null
  const uniqueIds = [...new Set(imdbIds.filter(Boolean))]
  const out = new Map<string, [number, number]>()
  if (uniqueIds.length === 0) return out

  let conn: Database.Database | null = null
  try {
    conn = new Database(idx, { readonly: true, fileMustExist: true })
    for (let start = 0; start < uniqueIds.length; start += 500) {
      const batch = uniqueIds.slice(start, start + 500)
      const placeholders = batch.map(() => '?').join(',')
      const rows = conn
        .prepare(`SELECT imdb_id, rating, votes FROM ratings WHERE imdb_id IN (${placeholders})`)
        .all(...batch) as { imdb_id: string; rating: number; votes: number }[]
      for (const row of rows) {
        out.set(String(row.imdb_id), [Number(row.rating), Number(row.votes)])
      }
    }
  } catch {
    return null
  } finally {
    conn?.close()
  }
  return out
}

export function ensureTitleImdbRating(db: EngineDb, dataDir: string, title: TitleRow): void {
  if (
    !isImdbEnabled(db) ||
    !title.imdb_id ||
    title.imdb_rating != null ||
    title.imdb_votes != null
  ) {
    return
  }
  const found = lookupImdbRatings(dataDir, [title.imdb_id])
  if (!found) return
  const pair = found.get(title.imdb_id)
  const imdbRating = pair ? pair[0] : null
  const imdbVotes = pair ? pair[1] : 0
  db.update(titles)
    .set({ imdb_rating: imdbRating, imdb_votes: imdbVotes })
    .where(and(eq(titles.media_type, title.media_type), eq(titles.tmdb_id, title.tmdb_id)))
    .run()
}

export interface UpdateImdbOptions {
  fetchFn?: typeof fetch
  ratingsUrl?: string
  refreshAfterMs?: number
  onWarn?: (msg: string) => void
}

async function downloadRatingsFile(
  destPath: string,
  ratingsUrl: string,
  fetchFn: typeof fetch,
): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const partial = `${destPath}.part`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), IMDB_TIMEOUT_MS)
  try {
    const res = await fetchFn(ratingsUrl, { signal: controller.signal, redirect: 'follow' })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    fs.writeFileSync(partial, buf)
  } finally {
    clearTimeout(timer)
  }
  fs.renameSync(partial, destPath)
}

export async function updateImdbRatings(
  db: EngineDb,
  dataDir: string,
  options: UpdateImdbOptions = {},
): Promise<number> {
  const fetchFn = options.fetchFn ?? fetch
  const ratingsUrl = options.ratingsUrl ?? IMDB_RATINGS_URL
  const refreshAfterMs = options.refreshAfterMs ?? IMDB_REFRESH_AFTER_MS
  const filePath = ratingsFilePath(dataDir)

  const ageMs = fs.existsSync(filePath) ? Date.now() - fs.statSync(filePath).mtimeMs : null
  if (ageMs === null || ageMs > refreshAfterMs) {
    try {
      await downloadRatingsFile(filePath, ratingsUrl, fetchFn)
      const now = utcnowIso()
      db.insert(connectorStatus)
        .values({ connector: IMDB_STATUS_KEY, synced_at: now, error: null, webhook_at: null })
        .onConflictDoUpdate({
          target: connectorStatus.connector,
          set: { synced_at: now, error: null },
        })
        .run()
    } catch (err) {
      options.onWarn?.(`Downloading IMDb ratings failed: ${String(err)}`)
      const errMsg = "Couldn't download IMDb's ratings; using the last copy"
      const existing = db
        .select()
        .from(connectorStatus)
        .where(eq(connectorStatus.connector, IMDB_STATUS_KEY))
        .get()
      if (existing) {
        db.update(connectorStatus)
          .set({ error: errMsg })
          .where(eq(connectorStatus.connector, IMDB_STATUS_KEY))
          .run()
      } else {
        db.insert(connectorStatus)
          .values({ connector: IMDB_STATUS_KEY, synced_at: null, error: errMsg, webhook_at: null })
          .run()
      }
    }
  }

  if (!fs.existsSync(filePath)) return 0

  const wantedRows = db
    .select({ imdb_id: titles.imdb_id, tmdb_id: titles.tmdb_id })
    .from(titles)
    .where(isNotNull(titles.imdb_id))
    .all()
  const wanted = new Map<string, number>()
  for (const row of wantedRows) {
    if (row.imdb_id) wanted.set(row.imdb_id, row.tmdb_id)
  }

  let updated = 0
  if (wanted.size > 0) {
    const stream = fs.createReadStream(filePath).pipe(createGunzip())
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
    let firstLine = true
    const matches: { imdb_id: string; rating: number; votes: number }[] = []
    for await (const line of rl) {
      if (firstLine) {
        firstLine = false
        if (line.startsWith('tconst\t')) continue
      }
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const tmdbId = wanted.get(parts[0]!)
      if (tmdbId === undefined) continue
      const rating = Number.parseFloat(parts[1]!)
      const votes = Number.parseInt(parts[2]!, 10)
      if (Number.isFinite(rating) && Number.isFinite(votes)) {
        matches.push({ imdb_id: parts[0]!, rating, votes })
      }
    }
    for (const m of matches) {
      db.update(titles)
        .set({ imdb_rating: m.rating, imdb_votes: m.votes })
        .where(eq(titles.imdb_id, m.imdb_id))
        .run()
      updated += 1
    }
  }

  try {
    await ensureImdbIndex(dataDir)
  } catch (err) {
    options.onWarn?.(`Indexing IMDb ratings failed: ${String(err)}`)
  }
  return updated
}

export function forgetImdbRatings(db: EngineDb, dataDir: string): void {
  db.update(titles).set({ imdb_rating: null, imdb_votes: null }).run()
  db.delete(connectorStatus).where(eq(connectorStatus.connector, IMDB_STATUS_KEY)).run()
  fs.rmSync(ratingsFilePath(dataDir), { force: true })
  fs.rmSync(indexFilePath(dataDir), { force: true })
}
