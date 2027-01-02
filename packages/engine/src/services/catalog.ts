/**
 * Title catalog service: TMDb metadata fetching, caching, upsert, lazy backfill,
 * collection lookup, search, and title matching.
 */

import {
  TmdbClient,
  TmdbError,
  TmdbNotFound,
  extractCollectionFields,
  extractTitleFields,
  extractTrailerKey,
  extractTvTitleFields,
  movieCandidate,
  personCandidate,
  selectTitleMatch,
  titleKey,
  titleSimilarity,
  tvCandidate,
  type LlmProvider,
  type MediaType,
  type MovieCandidate,
  type PersonCandidate,
  type PersonRef,
  type TitleRecord,
} from '@iwanttowatch/core'
import { and, eq, inArray } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import { DrizzleApiCacheStore, getSetting, titles, utcnowIso, type EngineDb, type TitleRow } from '../db'

export const TMDB_API_KEY_SETTING = 'tmdb_api_key'
export const TITLE_REFRESH_AFTER_MS = 30 * 24 * 3600 * 1000
export const LOOKUP_CACHE_MS = 30 * 24 * 3600 * 1000
export const COLLECTION_CACHE_MS = 7 * 24 * 3600 * 1000
export const DETAIL_APPENDS = 'credits,keywords,translations,alternative_titles,release_dates,videos'
export const TV_DETAIL_APPENDS =
  'aggregate_credits,credits,keywords,translations,alternative_titles,content_ratings,videos,external_ids'
const CONCURRENCY = 8

export function tmdbClientFromSettings(runtime: EngineRuntime): TmdbClient | null {
  const raw = getSetting(runtime.db, TMDB_API_KEY_SETTING)
  if (!raw) return null
  const apiKey = runtime.secrets.decrypt(raw)
  if (!apiKey) return null
  return new TmdbClient({
    apiKey,
    baseUrl: runtime.tmdbBaseUrl,
    cache: new DrizzleApiCacheStore(runtime.db),
    fetchFn: runtime.fetchFn,
    sleepFn: runtime.sleepFn,
    rateLimitPerSecond: runtime.rateLimitPerSecond,
  })
}

export function rowToTitleRecord(row: TitleRow): TitleRecord {
  return {
    media_type: row.media_type,
    tmdb_id: row.tmdb_id,
    imdb_id: row.imdb_id,
    tvdb_id: row.tvdb_id,
    title: row.title,
    original_title: row.original_title,
    original_language: row.original_language,
    spoken_languages: row.spoken_languages,
    origin_countries: row.origin_countries,
    release_date: row.release_date,
    last_air_date: row.last_air_date,
    in_production: row.in_production,
    status: row.status,
    tv_type: row.tv_type,
    year: row.year,
    runtime: row.runtime,
    episode_run_time: row.episode_run_time,
    number_of_seasons: row.number_of_seasons,
    number_of_episodes: row.number_of_episodes,
    overview: row.overview,
    tagline: row.tagline,
    genres: row.genres,
    keywords: row.keywords,
    networks: row.networks,
    cast: row.cast,
    directors: row.directors,
    creators: row.creators,
    writers: row.writers,
    alternative_titles: row.alternative_titles,
    translations: row.translations,
    certifications: row.certifications,
    vote_average: row.vote_average,
    vote_count: row.vote_count,
    imdb_rating: row.imdb_rating,
    imdb_votes: row.imdb_votes,
    popularity: row.popularity,
    poster_path: row.poster_path,
    backdrop_path: row.backdrop_path,
    trailer_key: row.trailer_key,
    collection_id: row.collection_id,
    collection_name: row.collection_name,
    ai_moods: row.ai_moods,
    themes_note: row.themes_note,
    family_watchability: row.family_watchability,
  }
}

export function isTitleStale(row: TitleRow): boolean {
  const fetchedMs = Date.parse(row.fetched_at)
  if (Number.isNaN(fetchedMs)) return true
  return Date.now() - fetchedMs >= TITLE_REFRESH_AFTER_MS
}

export async function fetchTitleDetails(
  tmdb: TmdbClient,
  tmdbId: number,
  mediaType: MediaType = 'movie',
): Promise<Record<string, unknown>> {
  if (mediaType === 'tv') {
    return tmdb.get(`/tv/${tmdbId}`, { append_to_response: TV_DETAIL_APPENDS })
  }
  return tmdb.get(`/movie/${tmdbId}`, { append_to_response: DETAIL_APPENDS })
}

export async function fetchCollection(
  tmdb: TmdbClient,
  collectionId: number,
): Promise<Record<string, unknown>> {
  return tmdb.get(`/collection/${collectionId}`, undefined, COLLECTION_CACHE_MS)
}

export function storeTitleDetails(
  db: EngineDb,
  tmdbId: number,
  details: Record<string, unknown>,
  mediaType: MediaType = 'movie',
): TitleRow {
  const fields = mediaType === 'tv' ? extractTvTitleFields(details) : extractTitleFields(details)
  const fetched_at = utcnowIso()
  const values = {
    media_type: mediaType,
    tmdb_id: tmdbId,
    imdb_id: fields.imdb_id ?? null,
    tvdb_id: fields.tvdb_id ?? null,
    title: fields.title,
    original_title: fields.original_title,
    original_language: fields.original_language,
    spoken_languages: fields.spoken_languages ?? [],
    origin_countries: fields.origin_countries ?? [],
    release_date: fields.release_date ?? null,
    last_air_date: fields.last_air_date ?? null,
    in_production: fields.in_production ?? null,
    status: fields.status ?? null,
    tv_type: fields.tv_type ?? null,
    year: fields.year ?? null,
    runtime: fields.runtime ?? null,
    episode_run_time: fields.episode_run_time ?? null,
    number_of_seasons: fields.number_of_seasons ?? null,
    number_of_episodes: fields.number_of_episodes ?? null,
    overview: fields.overview,
    tagline: fields.tagline ?? '',
    genres: fields.genres,
    keywords: fields.keywords,
    networks: fields.networks ?? [],
    cast: fields.cast,
    directors: fields.directors,
    creators: fields.creators ?? [],
    writers: fields.writers,
    alternative_titles: fields.alternative_titles ?? [],
    translations: fields.translations ?? {},
    certifications: fields.certifications ?? {},
    vote_average: fields.vote_average ?? null,
    vote_count: fields.vote_count ?? null,
    popularity: fields.popularity ?? null,
    poster_path: fields.poster_path ?? null,
    backdrop_path: fields.backdrop_path ?? '',
    trailer_key: fields.trailer_key ?? '',
    collection_id: fields.collection_id ?? 0,
    collection_name: fields.collection_name ?? null,
    fetched_at,
  }
  const { media_type: _mt, tmdb_id: _ignored, ...updateSet } = values
  db.insert(titles)
    .values(values)
    .onConflictDoUpdate({ target: [titles.media_type, titles.tmdb_id], set: updateSet })
    .run()
  return db
    .select()
    .from(titles)
    .where(and(eq(titles.media_type, mediaType), eq(titles.tmdb_id, tmdbId)))
    .get()!
}

export async function ensureTitle(
  db: EngineDb,
  tmdb: TmdbClient,
  tmdbId: number,
  mediaType: MediaType = 'movie',
): Promise<TitleRow> {
  const existing = db
    .select()
    .from(titles)
    .where(and(eq(titles.media_type, mediaType), eq(titles.tmdb_id, tmdbId)))
    .get()
  if (existing && !isTitleStale(existing)) return existing
  const details = await fetchTitleDetails(tmdb, tmdbId, mediaType)
  return storeTitleDetails(db, tmdbId, details, mediaType)
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from({ length: items.length }) as R[]
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++
      results[idx] = await fn(items[idx]!)
    }
  })
  await Promise.all(workers)
  return results
}

export async function ensureTitles(
  db: EngineDb,
  tmdb: TmdbClient,
  tmdbIds: readonly number[],
  mediaType: MediaType = 'movie',
): Promise<Map<number, TitleRow>> {
  const uniqueIds = [...new Set(tmdbIds)]
  const map = new Map<number, TitleRow>()
  if (uniqueIds.length === 0) return map

  // SQLite variable limit safety: chunk IN queries by 500
  for (let i = 0; i < uniqueIds.length; i += 500) {
    const chunk = uniqueIds.slice(i, i + 500)
    const rows = db
      .select()
      .from(titles)
      .where(and(eq(titles.media_type, mediaType), inArray(titles.tmdb_id, chunk)))
      .all()
    for (const row of rows) map.set(row.tmdb_id, row)
  }

  const due = uniqueIds.filter((id) => {
    const row = map.get(id)
    return !row || isTitleStale(row)
  })
  if (due.length === 0) return map

  // Fetch all network data BEFORE writing to SQLite (avoids holding write lock during HTTP).
  const fetched = await mapWithConcurrency(due, CONCURRENCY, async (id) => {
    try {
      return await fetchTitleDetails(tmdb, id, mediaType)
    } catch (err) {
      if (err instanceof TmdbNotFound) return null
      throw err
    }
  })

  for (let i = 0; i < due.length; i++) {
    const details = fetched[i]
    if (details) {
      const stored = storeTitleDetails(db, due[i]!, details, mediaType)
      map.set(due[i]!, stored)
    }
  }
  return map
}

export async function backfillTitleMetadata(
  db: EngineDb,
  tmdb: TmdbClient,
  row: TitleRow,
): Promise<TitleRow> {
  const needsProfiles = [...row.directors, ...row.cast.slice(0, 8)].some(
    (p) => !('profile_path' in p),
  )
  const needsTrailer = row.trailer_key === null
  const needsBackdrop = row.backdrop_path === null
  const needsCollection = row.media_type === 'movie' && row.collection_id === null
  if (!needsProfiles && !needsTrailer && !needsBackdrop && !needsCollection) return row

  let details: Record<string, unknown>
  try {
    details = await fetchTitleDetails(tmdb, row.tmdb_id, row.media_type)
  } catch (err) {
    if (err instanceof TmdbError) return row
    throw err
  }

  const patch: Partial<typeof titles.$inferInsert> = {}
  if (needsProfiles) {
    const credits = (details.credits ?? details.aggregate_credits ?? {}) as {
      crew?: unknown[]
      cast?: unknown[]
    }
    const byId = new Map<number, string | null>()
    for (const entry of [...(credits.crew ?? []), ...(credits.cast ?? [])]) {
      if (entry && typeof entry === 'object' && 'id' in entry) {
        const rec = entry as Record<string, unknown>
        const id = Number(rec.id)
        if (Number.isFinite(id) && !byId.has(id)) {
          byId.set(id, typeof rec.profile_path === 'string' && rec.profile_path ? rec.profile_path : null)
        }
      }
    }
    const enrich = (list: PersonRef[]): PersonRef[] =>
      list.map((p) => ({
        ...p,
        profile_path: byId.has(p.id) ? byId.get(p.id)! : (p.profile_path ?? null),
      }))
    patch.directors = enrich(row.directors)
    patch.cast = enrich(row.cast)
    patch.writers = enrich(row.writers)
  }
  if (needsTrailer) patch.trailer_key = extractTrailerKey(details.videos)
  if (needsBackdrop) patch.backdrop_path = typeof details.backdrop_path === 'string' ? details.backdrop_path : ''
  if (needsCollection) {
    const [cid, cname] = extractCollectionFields(details)
    patch.collection_id = cid
    patch.collection_name = cname
  }
  if (Object.keys(patch).length > 0) {
    db.update(titles)
      .set(patch)
      .where(and(eq(titles.media_type, row.media_type), eq(titles.tmdb_id, row.tmdb_id)))
      .run()
    return db
      .select()
      .from(titles)
      .where(and(eq(titles.media_type, row.media_type), eq(titles.tmdb_id, row.tmdb_id)))
      .get()!
  }
  return row
}

export async function searchMovies(
  tmdb: TmdbClient,
  query: string,
  year: number | null = null,
): Promise<MovieCandidate[]> {
  const data = await tmdb.get<{ results?: Record<string, unknown>[] }>(
    '/search/movie',
    { query, year: year ?? undefined, include_adult: 'false' },
    LOOKUP_CACHE_MS,
  )
  return (data.results ?? []).map(movieCandidate)
}

export async function searchTv(
  tmdb: TmdbClient,
  query: string,
  year: number | null = null,
): Promise<MovieCandidate[]> {
  const data = await tmdb.get<{ results?: Record<string, unknown>[] }>(
    '/search/tv',
    { query, first_air_date_year: year ?? undefined, include_adult: 'false' },
    LOOKUP_CACHE_MS,
  )
  return (data.results ?? []).map(tvCandidate)
}

export async function searchPeople(
  tmdb: TmdbClient,
  query: string,
): Promise<PersonCandidate[]> {
  const data = await tmdb.get<{ results?: Record<string, unknown>[] }>(
    '/search/person',
    { query, include_adult: 'false' },
    LOOKUP_CACHE_MS,
  )
  return (data.results ?? []).map(personCandidate)
}

export async function searchCatalogAll(
  tmdb: TmdbClient,
  query: string,
  year: number | null = null,
): Promise<{ movies: MovieCandidate[]; people: PersonCandidate[] }> {
  const [movies, tvShows, people] = await Promise.all([
    searchMovies(tmdb, query, year),
    searchTv(tmdb, query, year).catch(() => [] as MovieCandidate[]),
    searchPeople(tmdb, query),
  ])
  const seenKeys = new Set<string>()
  const combined: MovieCandidate[] = []
  // Interleave movies and TV shows by votes/relevance while keeping top matches first
  for (const m of [...movies, ...tvShows]) {
    const k = titleKey(m.media_type, m.tmdb_id)
    if (!seenKeys.has(k)) {
      seenKeys.add(k)
      combined.push(m)
    }
  }
  combined.sort((a, b) => {
    const simA = titleSimilarity(query, a)
    const simB = titleSimilarity(query, b)
    if (Math.abs(simA - simB) >= 0.15) return simB - simA
    return b.votes - a.votes
  })
  for (const p of people) {
    for (const k of p.known_for) {
      const key = titleKey(k.media_type, k.tmdb_id)
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        combined.push(k)
      }
    }
  }
  return { movies: combined, people }
}

const AI_SEARCH_SYSTEM = `You help a movie lover search a film catalog using natural language.
Given a user query (which might be an actor in a role, a vague plot description,
a genre/mood request, a quote, or a theme), identify:
1. "movies": Specific real films that fit the request, best matches first (up to 8).
   Include title, approximate release year, and a brief 1-sentence explanation of how it fits
   (e.g. character name, role, or relevance).
2. "people": Relevant real actors, directors, or crew members directly asked for or key
   to the query (up to 4). Include their full name and a brief 1-sentence role/relevance.

Answer with ONLY valid JSON, no markdown formatting:
{
  "movies": [
    {"title": "...", "year": 2019, "why": "..."}
  ],
  "people": [
    {"name": "...", "why": "..."}
  ]
}`

export async function searchCatalogAi(
  llm: LlmProvider,
  tmdb: TmdbClient,
  query: string,
): Promise<{
  movies: (MovieCandidate & { why?: string })[]
  people: (PersonCandidate & { why?: string })[]
}> {
  const text = await llm.generate(AI_SEARCH_SYSTEM, `Query: ${query.trim()}`, { jsonReply: true })
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error("The LLM's answer wasn't JSON")
  const data = JSON.parse(text.slice(start, end + 1)) as {
    movies?: unknown[]
    people?: unknown[]
  }

  const rawPeople = Array.isArray(data.people) ? data.people.slice(0, 4) : []
  const rawMovies = Array.isArray(data.movies) ? data.movies.slice(0, 8) : []

  const [peopleHits, movieHits] = await Promise.all([
    mapWithConcurrency(rawPeople, CONCURRENCY, async (entry) => {
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const name = String(rec.name ?? '').trim()
      if (!name) return null
      const why = String(rec.why ?? '').trim()
      const cands = await searchPeople(tmdb, name)
      return cands[0] ? { ...cands[0], why } : null
    }),
    mapWithConcurrency(rawMovies, CONCURRENCY, async (entry) => {
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const title = String(rec.title ?? '').trim()
      if (!title) return null
      const rawYear = rec.year
      const year =
        typeof rawYear === 'number' && Number.isInteger(rawYear) && rawYear >= 1880 && rawYear <= 2100
          ? rawYear
          : null
      const why = String(rec.why ?? '').trim()
      let cands = year ? await searchMovies(tmdb, title, year) : []
      if (cands.length === 0) cands = await searchMovies(tmdb, title)
      return cands[0] ? { ...cands[0], why } : null
    }),
  ])

  const resolvedPeople: (PersonCandidate & { why?: string })[] = []
  const seenP = new Set<number>()
  for (const p of peopleHits) {
    if (p && !seenP.has(p.id)) {
      seenP.add(p.id)
      resolvedPeople.push(p)
    }
  }
  const resolvedMovies: (MovieCandidate & { why?: string })[] = []
  const seenM = new Set<number>()
  for (const m of movieHits) {
    if (m && !seenM.has(m.tmdb_id)) {
      seenM.add(m.tmdb_id)
      resolvedMovies.push(m)
    }
  }
  if (resolvedMovies.length === 0) {
    for (const p of resolvedPeople) {
      for (const k of p.known_for) {
        if (!seenM.has(k.tmdb_id)) {
          seenM.add(k.tmdb_id)
          resolvedMovies.push({ ...k })
        }
      }
    }
  }
  return { movies: resolvedMovies, people: resolvedPeople }
}

export async function findByTitle(
  tmdb: TmdbClient,
  name: string,
  year: number | null,
  latestYear: number | null = null,
): Promise<{ tmdbId: number | null; candidates: MovieCandidate[] }> {
  let results = year ? await searchMovies(tmdb, name, year) : []
  if (results.length === 1 && results[0]!.year === year) {
    return { tmdbId: results[0]!.tmdb_id, candidates: results }
  }
  if (results.length === 0) {
    results = await searchMovies(tmdb, name)
  }
  return selectTitleMatch(name, results, year, latestYear)
}

export async function isTvShow(tmdb: TmdbClient, name: string): Promise<boolean> {
  const data = await tmdb.get<{ results?: Record<string, unknown>[] }>(
    '/search/tv',
    { query: name },
    LOOKUP_CACHE_MS,
  )
  return (data.results ?? []).slice(0, 10).some(
    (r) =>
      titleSimilarity(name, {
        title: String(r.name ?? ''),
        original_title: String(r.original_name ?? ''),
      }) >= 0.9,
  )
}
