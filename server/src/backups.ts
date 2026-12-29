/**
 * Online SQLite database backups, orphan-pruning compaction (protecting Guest.labels,
 * DeclutterMarks, and VoteSession ballots), and scheduled BackupWorker.
 * Mirrors server/src/iwanttowatch/backups.py with Batch 7 improvements baked in.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  aiPicks,
  apiCache,
  availability,
  declutterMarks,
  explanations,
  feedback,
  getSetting,
  groupShortlist,
  guests,
  invites,
  libraryItems,
  opinionClashes,
  outlierReviews,
  ratingPrompts,
  recommendations,
  scopedFeedItems,
  setSetting,
  shortlist,
  titles,
  userTitles,
  utcnowIso,
  voteSessions,
  type EngineDb,
} from '@iwanttowatch/engine'
import type Database from 'better-sqlite3'
import { and, isNotNull, lt, lte, notInArray, or } from 'drizzle-orm'

export const BACKUP_KEEP = 7
export const BACKUP_EVERY_MS = 24 * 3600 * 1000
export const BACKUP_CHECK_EVERY_MS = 3600 * 1000
export const BACKUP_NAME_RE = /^iwanttowatch-(\d{8}-\d{6})(-before-upgrade)?\.db$/

export const DB_COMPACT_ENABLED_SETTING = 'db_compact_enabled'
export const DB_COMPACT_DAYS_SETTING = 'db_compact_days'
export const DB_COMPACT_LAST_AT_SETTING = 'db_compact_last_at'
export const DEFAULT_COMPACT_DAYS = 30

export interface BackupEntry {
  name: string
  created_at: string
  size: number
}

export interface CompactionResult {
  titles_removed: number
  availability_removed: number
  cache_removed: number
  size_before: number
  size_after: number
}

function formatBackupTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  )
}

function parseBackupTimestamp(stamp: string): string {
  const year = stamp.slice(0, 4)
  const month = stamp.slice(4, 6)
  const day = stamp.slice(6, 8)
  const hour = stamp.slice(9, 11)
  const min = stamp.slice(11, 13)
  const sec = stamp.slice(13, 15)
  return `${year}-${month}-${day}T${hour}:${min}:${sec}.000Z`
}

export function listBackups(folder: string): BackupEntry[] {
  if (!fs.existsSync(folder)) return []
  const found: BackupEntry[] = []
  for (const name of fs.readdirSync(folder)) {
    const match = BACKUP_NAME_RE.exec(name)
    if (!match) continue
    const full = path.join(folder, name)
    try {
      const st = fs.statSync(full)
      if (!st.isFile()) continue
      found.push({
        name,
        created_at: parseBackupTimestamp(match[1]!),
        size: st.size,
      })
    } catch {
      // ignore races
    }
  }
  return found.sort((a, b) => b.name.localeCompare(a.name))
}

export async function backUpDatabase(
  sqlite: Database.Database,
  folder: string,
  beforeUpgrade = false,
): Promise<BackupEntry> {
  fs.mkdirSync(folder, { recursive: true })
  const suffix = beforeUpgrade ? '-before-upgrade' : ''
  const now = new Date()
  let name = `iwanttowatch-${formatBackupTimestamp(now)}${suffix}.db`
  // Avoid collision when two backups run within the same second.
  if (fs.existsSync(path.join(folder, name))) {
    name = `iwanttowatch-${formatBackupTimestamp(new Date(now.getTime() + 1000))}${suffix}.db`
  }
  const partial = path.join(folder, `.${name}.partial`)
  fs.rmSync(partial, { force: true })
  try {
    await sqlite.backup(partial)
  } catch (err) {
    fs.rmSync(partial, { force: true })
    throw err
  }
  fs.renameSync(partial, path.join(folder, name))

  const all = listBackups(folder)
  for (const old of all.slice(BACKUP_KEEP)) {
    fs.rmSync(path.join(folder, old.name), { force: true })
  }
  const created = listBackups(folder).find((b) => b.name === name)
  if (!created) {
    const st = fs.statSync(path.join(folder, name))
    return { name, created_at: now.toISOString(), size: st.size }
  }
  return created
}

export function dbSizeBytes(sqlite: Database.Database): number {
  const pageCount = Number(sqlite.pragma('page_count', { simple: true }) ?? 0)
  const pageSize = Number(sqlite.pragma('page_size', { simple: true }) ?? 0)
  return pageCount * pageSize
}

export function protectedTmdbIds(db: EngineDb): Set<number> {
  const ids = new Set<number>()
  const addAll = (rows: { tmdb_id: number | null }[]) => {
    for (const r of rows) {
      if (r.tmdb_id != null) ids.add(r.tmdb_id)
    }
  }

  addAll(db.select({ tmdb_id: userTitles.tmdb_id }).from(userTitles).all())
  addAll(
    db
      .select({ tmdb_id: libraryItems.tmdb_id })
      .from(libraryItems)
      .where(isNotNull(libraryItems.tmdb_id))
      .all(),
  )
  addAll(db.select({ tmdb_id: ratingPrompts.tmdb_id }).from(ratingPrompts).all())
  addAll(db.select({ tmdb_id: recommendations.tmdb_id }).from(recommendations).all())
  addAll(db.select({ tmdb_id: scopedFeedItems.tmdb_id }).from(scopedFeedItems).all())
  addAll(db.select({ tmdb_id: feedback.tmdb_id }).from(feedback).all())
  addAll(db.select({ tmdb_id: shortlist.tmdb_id }).from(shortlist).all())
  addAll(db.select({ tmdb_id: groupShortlist.tmdb_id }).from(groupShortlist).all())
  addAll(db.select({ tmdb_id: aiPicks.tmdb_id }).from(aiPicks).all())
  addAll(db.select({ tmdb_id: outlierReviews.tmdb_id }).from(outlierReviews).all())
  addAll(db.select({ tmdb_id: explanations.tmdb_id }).from(explanations).all())
  addAll(db.select({ tmdb_id: opinionClashes.tmdb_id }).from(opinionClashes).all())
  addAll(db.select({ tmdb_id: declutterMarks.tmdb_id }).from(declutterMarks).all())

  // Batch 7 fix: protect titles referenced inside Guest.labels and active VoteSession ballots
  for (const g of db.select({ labels: guests.labels }).from(guests).all()) {
    for (const label of g.labels ?? []) {
      if (typeof label.tmdb_id === 'number') ids.add(label.tmdb_id)
    }
  }
  for (const vs of db.select({ ballot: voteSessions.ballot }).from(voteSessions).all()) {
    for (const entry of vs.ballot ?? []) {
      if (typeof entry.tmdb_id === 'number') ids.add(entry.tmdb_id)
    }
  }

  return ids
}

function changesOf(res: unknown): number {
  if (res && typeof res === 'object' && 'changes' in res) {
    return Number((res as { changes?: unknown }).changes ?? 0)
  }
  return 0
}

export function compactDatabase(
  db: EngineDb,
  sqlite: Database.Database,
  retentionDays = DEFAULT_COMPACT_DAYS,
  options: { vacuum?: boolean } = {},
): CompactionResult {
  const days = Math.max(1, Math.min(365, retentionDays))
  const nowMs = Date.now()
  const cutoffIso = new Date(nowMs - days * 24 * 3600 * 1000).toISOString()
  const nowIso = new Date(nowMs).toISOString()
  const sizeBefore = dbSizeBytes(sqlite)

  const protectedList = [...protectedTmdbIds(db)]

  const titleRes =
    protectedList.length > 0
      ? db
          .delete(titles)
          .where(and(lt(titles.fetched_at, cutoffIso), notInArray(titles.tmdb_id, protectedList)))
          .run()
      : db.delete(titles).where(lt(titles.fetched_at, cutoffIso)).run()
  const titlesRemoved = changesOf(titleRes)

  const remainingTitleIds = db
    .select({ tmdb_id: titles.tmdb_id })
    .from(titles)
    .all()
    .map((r) => r.tmdb_id)

  let availabilityRemoved = 0
  if (remainingTitleIds.length === 0) {
    availabilityRemoved = changesOf(db.delete(availability).run())
  } else {
    const staleCond =
      protectedList.length > 0
        ? and(lt(availability.checked_at, cutoffIso), notInArray(availability.tmdb_id, protectedList))
        : lt(availability.checked_at, cutoffIso)
    const availRes = db
      .delete(availability)
      .where(or(notInArray(availability.tmdb_id, remainingTitleIds), staleCond))
      .run()
    availabilityRemoved = changesOf(availRes)
  }

  const cacheRes = db.delete(apiCache).where(lte(apiCache.expires_at, nowIso)).run()
  const inviteRes = db.delete(invites).where(lt(invites.expires_at, nowIso)).run()
  const voteRes = db.delete(voteSessions).where(lt(voteSessions.expires_at, nowIso)).run()
  const cacheRemoved = changesOf(cacheRes) + changesOf(inviteRes) + changesOf(voteRes)

  setSetting(db, DB_COMPACT_LAST_AT_SETTING, nowIso)

  if (options.vacuum !== false) {
    sqlite.exec('VACUUM')
  }

  const sizeAfter = dbSizeBytes(sqlite)
  return {
    titles_removed: titlesRemoved,
    availability_removed: availabilityRemoved,
    cache_removed: cacheRemoved,
    size_before: sizeBefore,
    size_after: sizeAfter,
  }
}

export interface BackupWorkerOptions {
  checkEveryMs?: number
  everyMs?: number
  quietHourUtc?: number | null
  onError?: (msg: string) => void
}

export class BackupWorker {
  private timer: ReturnType<typeof setInterval> | null = null
  private running: Promise<void> = Promise.resolve()
  private readonly checkEveryMs: number
  private readonly everyMs: number
  private readonly quietHourUtc: number | null
  private readonly onError?: (msg: string) => void

  constructor(
    private readonly db: EngineDb,
    private readonly sqlite: Database.Database,
    private readonly folder: string,
    options: BackupWorkerOptions = {},
  ) {
    this.checkEveryMs = options.checkEveryMs ?? BACKUP_CHECK_EVERY_MS
    this.everyMs = options.everyMs ?? BACKUP_EVERY_MS
    this.quietHourUtc = options.quietHourUtc ?? null
    this.onError = options.onError
  }

  start(): void {
    if (this.timer) return
    void this.runIfDue()
    this.timer = setInterval(() => {
      void this.runIfDue()
    }, this.checkEveryMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  runIfDue(nowMs = Date.now()): Promise<void> {
    this.running = this.running.then(async () => {
      try {
        const newest = listBackups(this.folder)[0]
        if (newest && nowMs - Date.parse(newest.created_at) < this.everyMs) {
          return
        }
        await backUpDatabase(this.sqlite, this.folder)
        const autoCompact = getSetting(this.db, DB_COMPACT_ENABLED_SETTING) === 'on'
        if (autoCompact) {
          const isQuietHour =
            this.quietHourUtc === null || new Date(nowMs).getUTCHours() === this.quietHourUtc
          const rawDays = getSetting(this.db, DB_COMPACT_DAYS_SETTING)
          const days =
            rawDays && /^\d+$/.test(rawDays)
              ? Number.parseInt(rawDays, 10)
              : DEFAULT_COMPACT_DAYS
          compactDatabase(this.db, this.sqlite, days, { vacuum: isQuietHour })
        }
      } catch (err) {
        this.onError?.(`Couldn't back up or compact database in ${this.folder}: ${String(err)}`)
      }
    })
    return this.running
  }

  waitUntilIdle(): Promise<void> {
    return this.running
  }
}

export function backupUpdatedAtIso(): string {
  return utcnowIso()
}
