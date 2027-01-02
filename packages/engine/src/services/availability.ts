/**
 * Streaming availability per region via TMDb watch providers (JustWatch data),
 * cached for 3 days per (tmdb_id, region).
 */

import { TmdbError, TmdbNotFound, type TmdbClient } from '@iwanttowatch/core'
import { and, eq, inArray } from 'drizzle-orm'
import {
  availability as availabilityTable,
  utcnowIso,
  type AvailabilityOffer,
  type EngineDb,
} from '../db'
import { mapWithConcurrency } from './catalog'
import { recordProviderOffers } from './recentlyAdded'

export const AVAILABILITY_RECHECK_MS = 3 * 24 * 3600 * 1000
export const CATALOGUE_CACHE_MS = 7 * 24 * 3600 * 1000
const KINDS = ['flatrate', 'free', 'ads', 'rent', 'buy'] as const
const FREE_KINDS = new Set(['free', 'ads'])
const CONCURRENCY = 8

export interface ProviderSummary {
  provider_id: number
  name: string
  logo_path: string | null
}

export interface RegionInfo {
  code: string
  name: string
}

function priorityKey(region: string, p: Record<string, unknown>): [number, string] {
  const priorities = p.display_priorities as Record<string, number> | undefined
  const raw = priorities?.[region] ?? (typeof p.display_priority === 'number' ? p.display_priority : undefined)
  return [raw ?? 1000, String(p.provider_name ?? '')]
}

function sortByPriority(region: string, items: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...items].sort((a, b) => {
    const [pa, na] = priorityKey(region, a)
    const [pb, nb] = priorityKey(region, b)
    return pa !== pb ? pa - pb : na.localeCompare(nb)
  })
}

export async function providerCatalogue(
  tmdb: TmdbClient,
  region: string,
): Promise<ProviderSummary[]> {
  const found = await tmdb.get<{ results?: Record<string, unknown>[] }>(
    '/watch/providers/movie',
    { watch_region: region },
    CATALOGUE_CACHE_MS,
  )
  return sortByPriority(region, found.results ?? []).map((p) => ({
    provider_id: Number(p.provider_id),
    name: String(p.provider_name ?? ''),
    logo_path: typeof p.logo_path === 'string' ? p.logo_path : null,
  }))
}

export async function streamingRegions(tmdb: TmdbClient): Promise<RegionInfo[]> {
  const found = await tmdb.get<{ results?: Record<string, unknown>[] }>(
    '/watch/providers/regions',
    undefined,
    CATALOGUE_CACHE_MS,
  )
  return (found.results ?? [])
    .map((r) => ({
      code: String(r.iso_3166_1 ?? ''),
      name: String(r.english_name ?? ''),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function isAvailabilityStale(checkedAt: string): boolean {
  const ms = Date.parse(checkedAt)
  if (Number.isNaN(ms)) return true
  return Date.now() - ms >= AVAILABILITY_RECHECK_MS
}

export function upsertAvailability(
  db: EngineDb,
  tmdbId: number,
  region: string,
  result: { offers: AvailabilityOffer[]; link: string | null } | null,
  mediaType: 'movie' | 'tv' = 'movie',
): void {
  if (!result) return
  const checked_at = utcnowIso()
  db.insert(availabilityTable)
    .values({
      media_type: mediaType,
      tmdb_id: tmdbId,
      region,
      offers: result.offers,
      link: result.link,
      checked_at,
    })
    .onConflictDoUpdate({
      target: [availabilityTable.media_type, availabilityTable.tmdb_id, availabilityTable.region],
      set: { offers: result.offers, link: result.link, checked_at },
    })
    .run()
  recordProviderOffers(db, mediaType, tmdbId, region, result.offers)
}

async function fetchOffers(
  tmdb: TmdbClient,
  tmdbId: number,
  region: string,
  mediaType: 'movie' | 'tv' = 'movie',
): Promise<{ offers: AvailabilityOffer[]; link: string | null } | null> {
  let results: Record<string, Record<string, unknown>>
  try {
    const endpoint =
      mediaType === 'tv' ? `/tv/${tmdbId}/watch/providers` : `/movie/${tmdbId}/watch/providers`
    const res = await tmdb.get<{ results?: Record<string, Record<string, unknown>> }>(endpoint)
    results = res.results ?? {}
  } catch (err) {
    if (err instanceof TmdbNotFound) return { offers: [], link: null }
    if (err instanceof TmdbError) return null
    throw err
  }
  const here = results[region] ?? {}
  const offers: AvailabilityOffer[] = []
  for (const kind of KINDS) {
    const list = Array.isArray(here[kind]) ? (here[kind] as Record<string, unknown>[]) : []
    for (const p of sortByPriority(region, list)) {
      offers.push({
        provider_id: Number(p.provider_id),
        name: String(p.provider_name ?? ''),
        logo_path: typeof p.logo_path === 'string' ? p.logo_path : null,
        kind,
      })
    }
  }
  return {
    offers,
    link: typeof here.link === 'string' ? here.link : null,
  }
}

export async function getAvailability(
  db: EngineDb,
  tmdb: TmdbClient,
  tmdbIds: readonly number[],
  region: string,
  mediaType: 'movie' | 'tv' = 'movie',
): Promise<Map<number, typeof availabilityTable.$inferSelect>> {
  const uniqueIds = [...new Set(tmdbIds)]
  const known = new Map<number, typeof availabilityTable.$inferSelect>()
  if (uniqueIds.length === 0) return known

  for (let i = 0; i < uniqueIds.length; i += 500) {
    const chunk = uniqueIds.slice(i, i + 500)
    const rows = db
      .select()
      .from(availabilityTable)
      .where(
        and(
          eq(availabilityTable.media_type, mediaType),
          inArray(availabilityTable.tmdb_id, chunk),
          eq(availabilityTable.region, region),
        ),
      )
      .all()
    for (const row of rows) known.set(row.tmdb_id, row)
  }

  const due = uniqueIds.filter((id) => {
    const row = known.get(id)
    return !row || isAvailabilityStale(row.checked_at)
  })
  if (due.length > 0) {
    const fetched = await mapWithConcurrency(due, CONCURRENCY, (id) =>
      fetchOffers(tmdb, id, region, mediaType),
    )
    for (let i = 0; i < due.length; i++) {
      upsertAvailability(db, due[i]!, region, fetched[i] ?? null, mediaType)
    }
    for (let i = 0; i < due.length; i += 500) {
      const chunk = due.slice(i, i + 500)
      const refreshed = db
        .select()
        .from(availabilityTable)
        .where(
          and(
            eq(availabilityTable.media_type, mediaType),
            inArray(availabilityTable.tmdb_id, chunk),
            eq(availabilityTable.region, region),
          ),
        )
        .all()
      for (const row of refreshed) known.set(row.tmdb_id, row)
    }
  }

  return known
}

export function watchableOffers(
  offers: readonly AvailabilityOffer[],
  subscriptions: readonly number[],
): AvailabilityOffer[] {
  const subs = new Set(subscriptions)
  const playable = new Map<number, AvailabilityOffer>()
  for (const offer of offers) {
    if (FREE_KINDS.has(offer.kind) || (offer.kind === 'flatrate' && subs.has(offer.provider_id))) {
      if (!playable.has(offer.provider_id)) playable.set(offer.provider_id, offer)
    }
  }
  return [...playable.values()]
}

export function otherOffers(
  offers: readonly AvailabilityOffer[],
  subscriptions: readonly number[],
): AvailabilityOffer[] {
  const playableKeys = new Set(
    watchableOffers(offers, subscriptions).map((o) => `${o.provider_id}|${o.kind}`),
  )
  const others = new Map<string, AvailabilityOffer>()
  for (const offer of offers) {
    const key = `${offer.provider_id}|${offer.kind}`
    if (!playableKeys.has(key) && !others.has(key)) others.set(key, offer)
  }
  return [...others.values()]
}
