/**
 * Import job service: creates import jobs from parsed CSV/ZIP rows, resolves them
 * against TMDb (by IMDb ID or title/year match), and records UserTitle rows.
 */

import {
  TmdbAuthError,
  TmdbError,
  isMovieTitleType,
  ratingToReaction,
  type ImportSource,
  type NormalizedImportRow,
  type TmdbClient,
} from '@iwanttowatch/core'
import { and, asc, eq } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import {
  importJobs,
  importRows,
  userTitles,
  utcnowIso,
  type EngineDb,
} from '../db'
import {
  LOOKUP_CACHE_MS,
  ensureTitle,
  findByTitle,
  isTvShow,
  tmdbClientFromSettings,
} from './catalog'
import { refreshReactionRatings } from './taste'

export function createImportJob(
  db: EngineDb,
  userId: number,
  source: ImportSource,
  filename: string,
  rows: readonly NormalizedImportRow[],
): typeof importJobs.$inferSelect {
  const now = utcnowIso()
  const job = db
    .insert(importJobs)
    .values({
      user_id: userId,
      source,
      filename,
      status: 'pending',
      error: null,
      created_at: now,
      finished_at: null,
    })
    .returning()
    .get()!

  rows.forEach((data, position) => {
    const isMovie = isMovieTitleType(data.title_type ?? 'movie')
    db.insert(importRows)
      .values({
        job_id: job.id,
        position,
        data: data as unknown as Record<string, unknown>,
        status: isMovie ? 'pending' : 'skipped',
        tmdb_id: null,
        candidates: [],
        message: isMovie ? null : `${data.title_type}: iWantToWatch only handles movies`,
      })
      .run()
  })

  return job
}

export function recordImportedRow(
  db: EngineDb,
  userId: number,
  source: string,
  tmdbId: number,
  data: Record<string, unknown>,
): void {
  const rating = typeof data.rating === 'number' ? data.rating : null
  const rated_at = typeof data.rated_at === 'string' ? data.rated_at : null
  const watched_at = typeof data.watched_at === 'string' ? data.watched_at : null
  const liked = Boolean(data.liked)
  const watched = Boolean(rating !== null || watched_at !== null || source === 'netflix')
  const reaction = rating !== null ? ratingToReaction(rating) : null
  const now = utcnowIso()

  const existing = db
    .select()
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, userId),
        eq(userTitles.tmdb_id, tmdbId),
        eq(userTitles.source, source),
      ),
    )
    .get()

  if (existing) {
    db.update(userTitles)
      .set({
        rating: rating ?? existing.rating,
        rated_at: rated_at ?? existing.rated_at,
        watched: existing.watched || watched,
        watched_at: watched_at ?? existing.watched_at,
        favorite: existing.favorite || liked,
        reaction: reaction ?? existing.reaction,
        updated_at: now,
      })
      .where(eq(userTitles.id, existing.id))
      .run()
  } else {
    db.insert(userTitles)
      .values({
        user_id: userId,
        tmdb_id: tmdbId,
        source,
        rating,
        rated_at,
        watched,
        watched_at,
        favorite: liked,
        reaction,
        tags: [],
        note: null,
        updated_at: now,
      })
      .run()
  }
}

async function resolveRowToTmdb(
  tmdb: TmdbClient,
  data: Record<string, unknown>,
): Promise<{
  status: 'matched' | 'review' | 'skipped'
  tmdbId: number | null
  candidates: Record<string, unknown>[]
  message: string | null
}> {
  const imdbId = typeof data.imdb_id === 'string' ? data.imdb_id.trim() : ''
  if (imdbId) {
    const found = await tmdb.get<{ movie_results?: { id?: number }[]; tv_results?: unknown[] }>(
      `/find/${imdbId}`,
      { external_source: 'imdb_id' },
      LOOKUP_CACHE_MS,
    )
    const movie = found.movie_results?.[0]
    if (movie?.id) {
      return { status: 'matched', tmdbId: Number(movie.id), candidates: [], message: null }
    }
    if ((found.tv_results?.length ?? 0) > 0) {
      return {
        status: 'skipped',
        tmdbId: null,
        candidates: [],
        message: 'TV series: iWantToWatch only handles movies',
      }
    }
  }

  const name = String(data.title ?? '').trim()
  const year = typeof data.year === 'number' ? data.year : null
  const watchedAt = typeof data.watched_at === 'string' ? data.watched_at : null
  const latestYear =
    year === null && watchedAt && /^\d{4}/.test(watchedAt)
      ? Number.parseInt(watchedAt.slice(0, 4), 10)
      : null

  if (!name) {
    return { status: 'skipped', tmdbId: null, candidates: [], message: 'Missing title' }
  }

  const match = await findByTitle(tmdb, name, year, latestYear)
  if (match.tmdbId !== null) {
    return {
      status: 'matched',
      tmdbId: match.tmdbId,
      candidates: match.candidates as unknown as Record<string, unknown>[],
      message: null,
    }
  }
  if (year === null && (await isTvShow(tmdb, name))) {
    return {
      status: 'skipped',
      tmdbId: null,
      candidates: [],
      message: 'TV series: iWantToWatch only handles movies',
    }
  }
  return {
    status: 'review',
    tmdbId: null,
    candidates: match.candidates as unknown as Record<string, unknown>[],
    message: match.candidates.length > 0 ? 'Multiple possible matches' : 'No movie found on TMDb',
  }
}

export async function runImportJob(runtime: EngineRuntime, jobId: number): Promise<void> {
  const { db } = runtime
  const job = db.select().from(importJobs).where(eq(importJobs.id, jobId)).get()
  if (!job || job.status === 'done') return

  const tmdb = tmdbClientFromSettings(runtime)
  if (!tmdb) {
    db.update(importJobs)
      .set({ status: 'failed', error: 'Add a TMDb API key in Settings, then retry' })
      .where(eq(importJobs.id, jobId))
      .run()
    return
  }

  db.update(importJobs)
    .set({ status: 'running', error: null })
    .where(eq(importJobs.id, jobId))
    .run()

  const pending = db
    .select()
    .from(importRows)
    .where(and(eq(importRows.job_id, jobId), eq(importRows.status, 'pending')))
    .orderBy(asc(importRows.position))
    .all()

  try {
    for (const row of pending) {
      const resolved = await resolveRowToTmdb(tmdb, row.data)
      if (resolved.status === 'matched' && resolved.tmdbId !== null) {
        await ensureTitle(db, tmdb, resolved.tmdbId)
        recordImportedRow(db, job.user_id, job.source, resolved.tmdbId, row.data)
      }
      db.update(importRows)
        .set({
          status: resolved.status,
          tmdb_id: resolved.tmdbId,
          candidates: resolved.candidates,
          message: resolved.message,
        })
        .where(eq(importRows.id, row.id))
        .run()
    }
    refreshReactionRatings(db, job.user_id)
    db.update(importJobs)
      .set({ status: 'done', error: null, finished_at: utcnowIso() })
      .where(eq(importJobs.id, jobId))
      .run()
    runtime.onFeedRefreshRequested?.(job.user_id, 'build')
  } catch (err) {
    const message =
      err instanceof TmdbAuthError
        ? 'TMDb rejected the API key'
        : err instanceof TmdbError
          ? err.message
          : String(err)
    db.update(importJobs)
      .set({ status: 'failed', error: message })
      .where(eq(importJobs.id, jobId))
      .run()
  }
}

export async function resolveManualImportRow(
  runtime: EngineRuntime,
  userId: number,
  jobId: number,
  rowId: number,
  tmdbId: number | null,
): Promise<typeof importRows.$inferSelect | null> {
  const { db } = runtime
  const job = db
    .select()
    .from(importJobs)
    .where(and(eq(importJobs.id, jobId), eq(importJobs.user_id, userId)))
    .get()
  if (!job) return null
  const row = db
    .select()
    .from(importRows)
    .where(and(eq(importRows.id, rowId), eq(importRows.job_id, jobId)))
    .get()
  if (!row) return null

  if (tmdbId === null) {
    db.update(importRows)
      .set({ status: 'skipped', tmdb_id: null, message: 'Skipped by user' })
      .where(eq(importRows.id, row.id))
      .run()
  } else {
    const tmdb = tmdbClientFromSettings(runtime)
    if (!tmdb) throw new TmdbError('Configure a TMDb API key in Settings first')
    await ensureTitle(db, tmdb, tmdbId)
    recordImportedRow(db, userId, job.source, tmdbId, row.data)
    refreshReactionRatings(db, userId)
    db.update(importRows)
      .set({ status: 'matched', tmdb_id: tmdbId, message: null })
      .where(eq(importRows.id, row.id))
      .run()
    runtime.onFeedRefreshRequested?.(userId, 'rescore')
  }
  return db.select().from(importRows).where(eq(importRows.id, row.id)).get() ?? null
}
