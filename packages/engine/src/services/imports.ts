/**
 * Import job service: creates import jobs from parsed CSV/ZIP rows, resolves them
 * against TMDb (by IMDb ID or title/year match), and records UserTitle rows.
 */

import {
  TmdbAuthError,
  TmdbError,
  importMediaType,
  ratingToReaction,
  type ImportSource,
  type MediaType,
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
  searchTv,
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
    const mediaType = importMediaType(data.title_type ?? 'movie')
    db.insert(importRows)
      .values({
        job_id: job.id,
        position,
        data: data as unknown as Record<string, unknown>,
        status: mediaType ? 'pending' : 'skipped',
        media_type: mediaType ?? 'movie',
        tmdb_id: null,
        candidates: [],
        message: mediaType ? null : `${data.title_type}: unsupported title type`,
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
  mediaType: MediaType = 'movie',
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
        eq(userTitles.media_type, mediaType),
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
        media_type: mediaType,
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

async function resolveTvByTitle(
  tmdb: TmdbClient,
  name: string,
  year: number | null,
): Promise<{ tmdbId: number | null; candidates: Record<string, unknown>[] }> {
  const candidates = await searchTv(tmdb, name)
  if (candidates.length === 0) return { tmdbId: null, candidates: [] }
  const lower = name.toLowerCase()
  const exact = candidates.filter(
    (c) =>
      c.title.toLowerCase() === lower &&
      (year === null || c.year === null || Math.abs(c.year - year) <= 1),
  )
  if (exact.length === 1) {
    return { tmdbId: exact[0]!.tmdb_id, candidates: candidates as unknown as Record<string, unknown>[] }
  }
  if (candidates.length === 1 && candidates[0]!.title.toLowerCase() === lower) {
    return { tmdbId: candidates[0]!.tmdb_id, candidates: candidates as unknown as Record<string, unknown>[] }
  }
  return { tmdbId: null, candidates: candidates as unknown as Record<string, unknown>[] }
}

async function resolveRowToTmdb(
  tmdb: TmdbClient,
  data: Record<string, unknown>,
  expectedMediaType: MediaType = 'movie',
): Promise<{
  status: 'matched' | 'review' | 'skipped'
  mediaType: MediaType
  tmdbId: number | null
  candidates: Record<string, unknown>[]
  message: string | null
}> {
  const imdbId = typeof data.imdb_id === 'string' ? data.imdb_id.trim() : ''
  if (imdbId) {
    const found = await tmdb.get<{ movie_results?: { id?: number }[]; tv_results?: { id?: number }[] }>(
      `/find/${imdbId}`,
      { external_source: 'imdb_id' },
      LOOKUP_CACHE_MS,
    )
    if (expectedMediaType === 'tv') {
      const tv = found.tv_results?.[0]
      if (tv?.id) {
        return { status: 'matched', mediaType: 'tv', tmdbId: Number(tv.id), candidates: [], message: null }
      }
    }
    const movie = found.movie_results?.[0]
    if (movie?.id) {
      return { status: 'matched', mediaType: 'movie', tmdbId: Number(movie.id), candidates: [], message: null }
    }
    const tv = found.tv_results?.[0]
    if (tv?.id) {
      return { status: 'matched', mediaType: 'tv', tmdbId: Number(tv.id), candidates: [], message: null }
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
    return { status: 'skipped', mediaType: expectedMediaType, tmdbId: null, candidates: [], message: 'Missing title' }
  }

  if (expectedMediaType === 'tv') {
    const tvMatch = await resolveTvByTitle(tmdb, name, year)
    if (tvMatch.tmdbId !== null) {
      return {
        status: 'matched',
        mediaType: 'tv',
        tmdbId: tvMatch.tmdbId,
        candidates: tvMatch.candidates,
        message: null,
      }
    }
    return {
      status: 'review',
      mediaType: 'tv',
      tmdbId: null,
      candidates: tvMatch.candidates,
      message: tvMatch.candidates.length > 0 ? 'Multiple possible series matches' : 'No series found on TMDb',
    }
  }

  const match = await findByTitle(tmdb, name, year, latestYear)
  if (match.tmdbId !== null) {
    return {
      status: 'matched',
      mediaType: 'movie',
      tmdbId: match.tmdbId,
      candidates: match.candidates as unknown as Record<string, unknown>[],
      message: null,
    }
  }
  if (year === null) {
    const tvMatch = await resolveTvByTitle(tmdb, name, null)
    if (tvMatch.tmdbId !== null) {
      return {
        status: 'matched',
        mediaType: 'tv',
        tmdbId: tvMatch.tmdbId,
        candidates: tvMatch.candidates,
        message: null,
      }
    }
  }
  return {
    status: 'review',
    mediaType: 'movie',
    tmdbId: null,
    candidates: match.candidates as unknown as Record<string, unknown>[],
    message: match.candidates.length > 0 ? 'Multiple possible matches' : 'No title found on TMDb',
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
      const resolved = await resolveRowToTmdb(tmdb, row.data, row.media_type)
      if (resolved.status === 'matched' && resolved.tmdbId !== null) {
        await ensureTitle(db, tmdb, resolved.tmdbId, resolved.mediaType)
        recordImportedRow(db, job.user_id, job.source, resolved.tmdbId, row.data, resolved.mediaType)
      }
      db.update(importRows)
        .set({
          status: resolved.status,
          media_type: resolved.mediaType,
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
  mediaType?: MediaType,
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
    const resolvedMediaType = mediaType ?? row.media_type
    await ensureTitle(db, tmdb, tmdbId, resolvedMediaType)
    recordImportedRow(db, userId, job.source, tmdbId, row.data, resolvedMediaType)
    refreshReactionRatings(db, userId)
    db.update(importRows)
      .set({ status: 'matched', media_type: resolvedMediaType, tmdb_id: tmdbId, message: null })
      .where(eq(importRows.id, row.id))
      .run()
    runtime.onFeedRefreshRequested?.(userId, 'rescore')
  }
  return db.select().from(importRows).where(eq(importRows.id, row.id)).get() ?? null
}
