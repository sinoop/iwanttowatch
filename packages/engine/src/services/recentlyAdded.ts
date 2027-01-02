/**
 * Accurate "Recently added to streaming" discovery:
 *
 * 1. When a Watchmode API key is configured, query Watchmode `/v1/releases/`
 *    for the user's region and subscribed providers (exact streaming drop dates
 *    for both brand-new releases and licensed catalog additions, movies + TV).
 * 2. When Watchmode is not configured (or fails/returns empty), fall back to:
 *    - Improved TMDb `/discover/movie` (digital releases, paginated, regional,
 *      flatrate|free|ads) + `/discover/tv` (recent airings, paginated)
 *    - Local provider-catalog diff tracking (`provider_catalog_seen` +
 *      `provider_catalog_baselines`) that detects older catalog titles newly
 *      appearing on a subscribed provider after an initial baseline sweep.
 */

import {
  TmdbError,
  WatchmodeClient,
  WatchmodeError,
  mapTmdbProvidersToWatchmodeSourceIds,
  type MediaType,
  type TmdbClient,
} from '@iwanttowatch/core'
import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import {
  DrizzleApiCacheStore,
  getSetting,
  providerCatalogBaselines,
  providerCatalogSeen,
  utcnowIso,
  type AvailabilityOffer,
  type EngineDb,
  type UserRow,
} from '../db'
import { providerCatalogue } from './availability'

export const WATCHMODE_API_KEY_SETTING = 'watchmode_api_key'

export const WATCHMODE_SOURCES_CACHE_MS = 7 * 24 * 3600 * 1000
export const WATCHMODE_RELEASES_CACHE_MS = 6 * 3600 * 1000
export const RECENTLY_ADDED_DISCOVER_CACHE_MS = 6 * 3600 * 1000
export const CATALOG_SWEEP_INTERVAL_MS = 12 * 3600 * 1000

const EXCLUDED_TV_GENRE_IDS = '10763,10764,10766,10767' // News, Reality, Soap, Talk
const STREAMABLE_KINDS = new Set(['flatrate', 'free', 'ads'])
const MAX_SWEEP_PROVIDERS = 8

export function watchmodeClientFromSettings(runtime: EngineRuntime): WatchmodeClient | null {
  const raw = getSetting(runtime.db, WATCHMODE_API_KEY_SETTING)
  if (!raw) return null
  const apiKey = runtime.secrets.decrypt(raw)
  if (!apiKey) return null
  return new WatchmodeClient({
    apiKey,
    baseUrl: runtime.watchmodeBaseUrl,
    cache: new DrizzleApiCacheStore(runtime.db),
    fetchFn: runtime.fetchFn,
    sleepFn: runtime.sleepFn,
  })
}

/**
 * Record streamable offers observed via `upsertAvailability` into
 * `provider_catalog_seen`. Providers without a seeded baseline yet are stored
 * with `is_baseline = true` so they do not falsely trigger as newly added.
 */
export function recordProviderOffers(
  db: EngineDb,
  mediaType: MediaType,
  tmdbId: number,
  region: string,
  offers: readonly AvailabilityOffer[],
): void {
  const streamableProviderIds = [
    ...new Set(offers.filter((o) => STREAMABLE_KINDS.has(o.kind)).map((o) => o.provider_id)),
  ]
  if (streamableProviderIds.length === 0) return

  const baselined = new Set(
    db
      .select({ provider_id: providerCatalogBaselines.provider_id })
      .from(providerCatalogBaselines)
      .where(
        and(
          eq(providerCatalogBaselines.region, region),
          inArray(providerCatalogBaselines.provider_id, streamableProviderIds),
        ),
      )
      .all()
      .map((r) => r.provider_id),
  )

  const now = utcnowIso()
  for (const providerId of streamableProviderIds) {
    db.insert(providerCatalogSeen)
      .values({
        media_type: mediaType,
        tmdb_id: tmdbId,
        region,
        provider_id: providerId,
        first_seen_at: now,
        last_seen_at: now,
        is_baseline: !baselined.has(providerId),
      })
      .onConflictDoUpdate({
        target: [
          providerCatalogSeen.media_type,
          providerCatalogSeen.tmdb_id,
          providerCatalogSeen.region,
          providerCatalogSeen.provider_id,
        ],
        set: { last_seen_at: now },
      })
      .run()
  }
}

async function discoverPagedIds(
  tmdb: TmdbClient,
  endpoint: '/discover/movie' | '/discover/tv',
  params: Record<string, string | number>,
  maxPages: number,
  cacheForMs: number = RECENTLY_ADDED_DISCOVER_CACHE_MS,
): Promise<number[]> {
  const out: number[] = []
  const seen = new Set<number>()
  for (let page = 1; page <= maxPages; page++) {
    let data: { results?: { id?: number }[]; total_pages?: number }
    try {
      data = await tmdb.get<{ results?: { id?: number }[]; total_pages?: number }>(
        endpoint,
        { ...params, page, include_adult: 'false' },
        cacheForMs > 0 ? cacheForMs : undefined,
      )
    } catch (err) {
      if (err instanceof TmdbError) break
      throw err
    }
    for (const item of data.results ?? []) {
      const id = Number(item.id)
      if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
    if (page >= (data.total_pages ?? 1)) break
  }
  return out
}

/**
 * Sweep TMDb discover catalogs for the given providers in `region`.
 * First sweep for a `(region, provider_id)` seeds the baseline (`is_baseline = true`)
 * without flagging the entire existing catalog as recently added. Subsequent sweeps
 * insert newly appearing titles with `is_baseline = false` and `first_seen_at = now`.
 */
export async function sweepProviderCatalogs(
  db: EngineDb,
  tmdb: TmdbClient,
  region: string,
  providerIds: readonly number[],
  opts?: { force?: boolean },
): Promise<void> {
  const uniqueProviders = [...new Set(providerIds)].slice(0, MAX_SWEEP_PROVIDERS)
  if (uniqueProviders.length === 0) return

  const existingBaselines = new Map(
    db
      .select()
      .from(providerCatalogBaselines)
      .where(
        and(
          eq(providerCatalogBaselines.region, region),
          inArray(providerCatalogBaselines.provider_id, uniqueProviders),
        ),
      )
      .all()
      .map((b) => [b.provider_id, b]),
  )

  const nowMs = Date.now()
  for (const providerId of uniqueProviders) {
    const baseline = existingBaselines.get(providerId)
    if (!opts?.force && baseline) {
      const sweptMs = Date.parse(baseline.last_swept_at)
      if (!Number.isNaN(sweptMs) && nowMs - sweptMs < CATALOG_SWEEP_INTERVAL_MS) {
        continue
      }
    }

    const movieIds = await discoverPagedIds(
      tmdb,
      '/discover/movie',
      {
        watch_region: region,
        with_watch_providers: providerId,
        with_watch_monetization_types: 'flatrate|free|ads',
        sort_by: 'popularity.desc',
      },
      3,
      0,
    )
    const tvIds = await discoverPagedIds(
      tmdb,
      '/discover/tv',
      {
        watch_region: region,
        with_watch_providers: providerId,
        with_watch_monetization_types: 'flatrate|free|ads',
        without_genres: EXCLUDED_TV_GENRE_IDS,
        sort_by: 'popularity.desc',
      },
      2,
      0,
    )

    const nowIso = utcnowIso()
    const isInitialBaseline = !baseline
    db.transaction((tx) => {
      for (const id of movieIds) {
        tx.insert(providerCatalogSeen)
          .values({
            media_type: 'movie',
            tmdb_id: id,
            region,
            provider_id: providerId,
            first_seen_at: nowIso,
            last_seen_at: nowIso,
            is_baseline: isInitialBaseline,
          })
          .onConflictDoUpdate({
            target: [
              providerCatalogSeen.media_type,
              providerCatalogSeen.tmdb_id,
              providerCatalogSeen.region,
              providerCatalogSeen.provider_id,
            ],
            set: { last_seen_at: nowIso },
          })
          .run()
      }
      for (const id of tvIds) {
        tx.insert(providerCatalogSeen)
          .values({
            media_type: 'tv',
            tmdb_id: id,
            region,
            provider_id: providerId,
            first_seen_at: nowIso,
            last_seen_at: nowIso,
            is_baseline: isInitialBaseline,
          })
          .onConflictDoUpdate({
            target: [
              providerCatalogSeen.media_type,
              providerCatalogSeen.tmdb_id,
              providerCatalogSeen.region,
              providerCatalogSeen.provider_id,
            ],
            set: { last_seen_at: nowIso },
          })
          .run()
      }
      tx.insert(providerCatalogBaselines)
        .values({
          region,
          provider_id: providerId,
          seeded_at: baseline?.seeded_at ?? nowIso,
          last_swept_at: nowIso,
        })
        .onConflictDoUpdate({
          target: [providerCatalogBaselines.region, providerCatalogBaselines.provider_id],
          set: { last_swept_at: nowIso },
        })
        .run()
    })
  }
}

/**
 * Return titles newly observed on the user's subscribed providers within the
 * last `days` days (excluding initial baseline rows).
 */
export function recentlyAddedFromCatalogDiff(
  db: EngineDb,
  region: string,
  providerIds: readonly number[],
  days: number,
): { movieIds: number[]; tvIds: number[] } {
  const cutoffIso = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString()
  const conditions = [
    eq(providerCatalogSeen.region, region),
    eq(providerCatalogSeen.is_baseline, false),
    gte(providerCatalogSeen.first_seen_at, cutoffIso),
  ]
  if (providerIds.length > 0) {
    conditions.push(inArray(providerCatalogSeen.provider_id, [...providerIds]))
  }
  const rows = db
    .select({
      media_type: providerCatalogSeen.media_type,
      tmdb_id: providerCatalogSeen.tmdb_id,
    })
    .from(providerCatalogSeen)
    .where(and(...conditions))
    .orderBy(desc(providerCatalogSeen.first_seen_at))
    .limit(120)
    .all()

  const movieIds: number[] = []
  const tvIds: number[] = []
  const seenMovies = new Set<number>()
  const seenTv = new Set<number>()
  for (const row of rows) {
    if (row.media_type === 'tv') {
      if (!seenTv.has(row.tmdb_id)) {
        seenTv.add(row.tmdb_id)
        tvIds.push(row.tmdb_id)
      }
    } else if (!seenMovies.has(row.tmdb_id)) {
      seenMovies.add(row.tmdb_id)
      movieIds.push(row.tmdb_id)
    }
  }
  return { movieIds, tvIds }
}

export interface RecentlyAddedDiscoveryResult {
  movieIds: number[]
  tvIds: number[]
  source: 'watchmode' | 'tmdb_hybrid'
}

/**
 * Discover recently added streaming candidates (movies + TV) for `user`.
 * Prefers Watchmode `/v1/releases/` when configured; falls back to TMDb
 * digital-release + TV-airing discovery combined with local provider catalog
 * diffing.
 */
export async function discoverRecentlyAddedCandidates(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  seenMovie: ReadonlySet<number>,
  seenTv: ReadonlySet<number>,
  opts?: { forceSweep?: boolean },
): Promise<RecentlyAddedDiscoveryResult> {
  const today = new Date()
  const from = new Date(today.getTime() - user.recently_added_days * 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10)
  const to = today.toISOString().slice(0, 10)

  const movieIds = new Set<number>()
  const tvIds = new Set<number>()

  // 1. Primary path: Watchmode API when configured
  const watchmode = watchmodeClientFromSettings(runtime)
  if (watchmode) {
    try {
      let sourceIds: number[] | undefined
      if (user.subscriptions.length > 0) {
        const [wmSources, tmdbProviders] = await Promise.all([
          watchmode.listSources(user.region, WATCHMODE_SOURCES_CACHE_MS),
          providerCatalogue(tmdb, user.region).catch(() => []),
        ])
        const mapped = mapTmdbProvidersToWatchmodeSourceIds(
          user.subscriptions,
          tmdbProviders,
          wmSources,
        )
        if (mapped.length > 0) sourceIds = mapped
      }

      const releases = await watchmode.getReleases(
        {
          startDate: from,
          endDate: to,
          region: user.region,
          sourceIds,
          sourceTypes: 'sub,free',
          types: 'movie,tv_series,tv_miniseries',
          limit: 250,
        },
        WATCHMODE_RELEASES_CACHE_MS,
      )

      for (const rel of releases) {
        if (!rel.tmdb_id) continue
        if (rel.tmdb_type === 'tv') {
          if (!seenTv.has(rel.tmdb_id)) tvIds.add(rel.tmdb_id)
        } else if (rel.tmdb_type === 'movie') {
          if (!seenMovie.has(rel.tmdb_id)) movieIds.add(rel.tmdb_id)
        }
      }

      if (movieIds.size > 0 || tvIds.size > 0) {
        return { movieIds: [...movieIds], tvIds: [...tvIds], source: 'watchmode' }
      }
    } catch (err) {
      if (!(err instanceof WatchmodeError)) throw err
      // Fall through to TMDb + local catalog diff fallback on Watchmode error
    }
  }

  // 2. Fallback path A: Improved TMDb recent digital releases (movies) + recent airings (TV)
  const providerPipe = user.subscriptions.length > 0 ? user.subscriptions.join('|') : undefined

  const movieParams: Record<string, string | number> = {
    watch_region: user.region,
    region: user.region,
    'release_date.gte': from,
    'release_date.lte': to,
    with_release_type: '4',
    with_watch_monetization_types: 'flatrate|free|ads',
    sort_by: 'popularity.desc',
  }
  if (providerPipe) movieParams.with_watch_providers = providerPipe
  for (const id of await discoverPagedIds(tmdb, '/discover/movie', movieParams, 3)) {
    if (!seenMovie.has(id)) movieIds.add(id)
  }

  const tvParams: Record<string, string | number> = {
    watch_region: user.region,
    'air_date.gte': from,
    'air_date.lte': to,
    without_genres: EXCLUDED_TV_GENRE_IDS,
    with_watch_monetization_types: 'flatrate|free|ads',
    sort_by: 'popularity.desc',
  }
  if (providerPipe) tvParams.with_watch_providers = providerPipe
  for (const id of await discoverPagedIds(tmdb, '/discover/tv', tvParams, 2)) {
    if (!seenTv.has(id)) tvIds.add(id)
  }

  // 3. Fallback path B: Local provider-catalog diff tracking
  if (user.subscriptions.length > 0) {
    await sweepProviderCatalogs(runtime.db, tmdb, user.region, user.subscriptions, {
      force: opts?.forceSweep,
    })
  }
  const diffed = recentlyAddedFromCatalogDiff(
    runtime.db,
    user.region,
    user.subscriptions,
    user.recently_added_days,
  )
  for (const id of diffed.movieIds) {
    if (!seenMovie.has(id)) movieIds.add(id)
  }
  for (const id of diffed.tvIds) {
    if (!seenTv.has(id)) tvIds.add(id)
  }

  return { movieIds: [...movieIds], tvIds: [...tvIds], source: 'tmdb_hybrid' }
}
