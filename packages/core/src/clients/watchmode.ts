/**
 * Portable fetch-based Watchmode v1 API client for accurate "Recently added to
 * streaming" release calendars across subscription and free services.
 */

import type { ApiCacheStore } from './tmdb'

export const DEFAULT_WATCHMODE_BASE_URL = 'https://api.watchmode.com/v1'
export const WATCHMODE_TIMEOUT_MS = 15_000
export const WATCHMODE_MAX_ATTEMPTS = 3

export class WatchmodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WatchmodeError'
  }
}

export class WatchmodeAuthError extends WatchmodeError {
  constructor(message: string) {
    super(message)
    this.name = 'WatchmodeAuthError'
  }
}

export interface WatchmodeSource {
  id: number
  name: string
  type: string
  regions: string[]
  logo_100px: string | null
}

export interface WatchmodeRelease {
  id: number
  title: string
  type: string
  imdb_id: string | null
  tmdb_id: number | null
  tmdb_type: 'movie' | 'tv' | null
  season_number: number | null
  poster_url: string | null
  source_release_date: string | null
  source_id: number | null
  source_name: string | null
  is_original: boolean
}

export interface WatchmodeStatus {
  quota: number | null
  quotaUsed: number | null
}

export interface WatchmodeClientOptions {
  apiKey: string
  baseUrl?: string
  cache?: ApiCacheStore
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
}

export interface WatchmodeReleasesQuery {
  /** YYYY-MM-DD or YYYYMMDD */
  startDate: string
  /** YYYY-MM-DD or YYYYMMDD */
  endDate: string
  region?: string
  sourceIds?: readonly number[]
  sourceTypes?: string
  types?: string
  limit?: number
}

/** Well-known TMDb watch-provider IDs mapped to Watchmode source IDs. */
export const KNOWN_TMDB_TO_WATCHMODE_SOURCE_IDS: Readonly<Record<number, readonly number[]>> = {
  8: [203], // Netflix
  1796: [203], // Netflix Standard with Ads
  9: [26], // Amazon Prime Video
  119: [26], // Amazon Prime Video
  15: [157], // Hulu
  337: [372], // Disney+
  350: [371], // Apple TV+
  1899: [387], // Max
  384: [387], // HBO Max
  386: [389, 388], // Peacock
  387: [388, 389], // Peacock Premium
  531: [444], // Paramount+
  582: [444], // Paramount+ Amazon Channel
  283: [80], // Crunchyroll
  73: [296], // Tubi TV
  300: [391], // Pluto TV
  38: [380], // BBC iPlayer
  230: [373], // Crave
  21: [425], // Stan
  43: [232], // STARZ
  583: [34], // MGM+
  11: [181], // MUBI
  258: [435], // Criterion Channel
  151: [376], // BritBox
  526: [370], // AMC+
  37: [248], // Showtime
}

const PROVIDER_NAME_ALIASES: Readonly<Record<string, string>> = {
  'amazon prime video': 'prime video',
  'amazon prime video with ads': 'prime video',
  'netflix standard with ads': 'netflix',
  'netflix basic with ads': 'netflix',
  'disney plus': 'disney+',
  'apple tv plus': 'appletv+',
  'apple tv+': 'appletv+',
  'paramount plus': 'paramount+',
  'paramount+ with showtime': 'paramount+',
  'hbo max': 'max',
  'peacock premium': 'peacock',
  'peacock premium plus': 'peacock',
  'tubi tv': 'tubi',
  'pluto tv': 'pluto',
  'amc plus': 'amc+',
  'mgm plus': 'mgm+',
}

export function normalizeProviderName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/\b(amazon channel|apple tv channel|roku premium channel)\b/g, '')
    .replace(/[^a-z0-9+]+/g, ' ')
    .trim()
  return PROVIDER_NAME_ALIASES[cleaned] ?? cleaned
}

/**
 * Map a user's TMDb subscription provider IDs to Watchmode source IDs using both
 * a curated ID table and normalized provider-name matching against Watchmode's
 * `/v1/sources/` catalogue.
 */
export function mapTmdbProvidersToWatchmodeSourceIds(
  tmdbProviderIds: readonly number[],
  tmdbCatalogue: readonly { provider_id: number; name: string }[],
  watchmodeSources: readonly WatchmodeSource[],
): number[] {
  const out = new Set<number>()
  const tmdbNames = new Map(tmdbCatalogue.map((p) => [p.provider_id, normalizeProviderName(p.name)]))
  const wmByName = new Map<string, number[]>()
  for (const s of watchmodeSources) {
    const norm = normalizeProviderName(s.name)
    if (!norm) continue
    const list = wmByName.get(norm) ?? []
    list.push(s.id)
    wmByName.set(norm, list)
  }

  for (const tmdbId of tmdbProviderIds) {
    const known = KNOWN_TMDB_TO_WATCHMODE_SOURCE_IDS[tmdbId]
    if (known) {
      for (const id of known) out.add(id)
    }
    const norm = tmdbNames.get(tmdbId)
    if (norm) {
      const matched = wmByName.get(norm)
      if (matched) {
        for (const id of matched) out.add(id)
      }
    }
  }
  return [...out]
}

function toCompactDate(isoOrCompact: string): string {
  return isoOrCompact.replace(/[^0-9]/g, '').slice(0, 8)
}

function inferTmdbType(raw: Record<string, unknown>): 'movie' | 'tv' | null {
  if (raw.tmdb_type === 'movie' || raw.tmdb_type === 'tv') return raw.tmdb_type
  const t = String(raw.type ?? '').toLowerCase()
  if (t === 'movie' || t === 'short_film' || t === 'tv_movie') return 'movie'
  if (t === 'tv_series' || t === 'tv_miniseries' || t === 'tv_special') return 'tv'
  return null
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export class WatchmodeClient {
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly cache?: ApiCacheStore
  private readonly fetchFn: typeof fetch
  private readonly sleepFn: (ms: number) => Promise<void>

  constructor(options: WatchmodeClientOptions) {
    this.apiKey = options.apiKey.trim()
    this.baseUrl = (options.baseUrl ?? DEFAULT_WATCHMODE_BASE_URL).replace(/\/+$/, '')
    this.cache = options.cache
    this.fetchFn = options.fetchFn ?? fetch
    this.sleepFn = options.sleepFn ?? defaultSleep
  }

  async getStatus(): Promise<WatchmodeStatus> {
    const data = await this.get<Record<string, unknown>>('/status/')
    const quota = typeof data.quota === 'number' ? data.quota : null
    const quotaUsed = typeof data.quotaUsed === 'number' ? data.quotaUsed : null
    return { quota, quotaUsed }
  }

  async listSources(region?: string, cacheForMs?: number): Promise<WatchmodeSource[]> {
    const params: Record<string, string | undefined> = {
      types: 'sub,free',
      regions: region || undefined,
    }
    const raw = await this.get<unknown>('/sources/', params, cacheForMs)
    if (!Array.isArray(raw)) return []
    const out: WatchmodeSource[] = []
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      const id = Number(rec.id)
      if (!Number.isFinite(id) || id <= 0) continue
      out.push({
        id,
        name: String(rec.name ?? ''),
        type: String(rec.type ?? ''),
        regions: Array.isArray(rec.regions) ? rec.regions.map((r) => String(r)) : [],
        logo_100px: typeof rec.logo_100px === 'string' ? rec.logo_100px : null,
      })
    }
    return out
  }

  async getReleases(
    query: WatchmodeReleasesQuery,
    cacheForMs?: number,
  ): Promise<WatchmodeRelease[]> {
    const params: Record<string, string | number | undefined> = {
      start_date: toCompactDate(query.startDate),
      end_date: toCompactDate(query.endDate),
      limit: query.limit ?? 250,
      source_types: query.sourceTypes ?? 'sub,free',
      types: query.types ?? 'movie,tv_series,tv_miniseries',
    }
    if (query.region) params.regions = query.region
    if (query.sourceIds && query.sourceIds.length > 0) {
      params.source_ids = [...new Set(query.sourceIds)].sort((a, b) => a - b).join(',')
    }

    const raw = await this.get<Record<string, unknown>>('/releases/', params, cacheForMs)
    const list = Array.isArray(raw.releases) ? raw.releases : []
    const out: WatchmodeRelease[] = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const id = Number(rec.id)
      const tmdbRaw = rec.tmdb_id != null ? Number(rec.tmdb_id) : NaN
      const sourceRaw = rec.source_id != null ? Number(rec.source_id) : NaN
      const seasonRaw = rec.season_number != null ? Number(rec.season_number) : NaN
      out.push({
        id: Number.isFinite(id) ? id : 0,
        title: String(rec.title ?? ''),
        type: String(rec.type ?? ''),
        imdb_id: typeof rec.imdb_id === 'string' && rec.imdb_id ? rec.imdb_id : null,
        tmdb_id: Number.isFinite(tmdbRaw) && tmdbRaw > 0 ? tmdbRaw : null,
        tmdb_type: inferTmdbType(rec),
        season_number: Number.isFinite(seasonRaw) && seasonRaw > 0 ? seasonRaw : null,
        poster_url: typeof rec.poster_url === 'string' && rec.poster_url ? rec.poster_url : null,
        source_release_date:
          typeof rec.source_release_date === 'string' && rec.source_release_date
            ? rec.source_release_date
            : null,
        source_id: Number.isFinite(sourceRaw) && sourceRaw > 0 ? sourceRaw : null,
        source_name:
          typeof rec.source_name === 'string' && rec.source_name ? rec.source_name : null,
        is_original: rec.is_original === 1 || rec.is_original === true,
      })
    }
    return out
  }

  async get<T = Record<string, unknown>>(
    path: string,
    params?: Readonly<Record<string, string | number | boolean | null | undefined>>,
    cacheForMs?: number,
  ): Promise<T> {
    const cleanParams: Record<string, string> = {}
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') cleanParams[k] = String(v)
      }
    }
    const cacheKey =
      'watchmode:' +
      path +
      '?' +
      Object.keys(cleanParams)
        .sort()
        .map((k) => `${k}=${cleanParams[k]}`)
        .join('&')

    if (cacheForMs && this.cache) {
      const cached = await this.cache.get(cacheKey)
      if (cached !== null && cached !== undefined) {
        return cached as T
      }
    }

    const body = await this.request<T>(path, cleanParams)
    if (cacheForMs && this.cache) {
      await this.cache.set(cacheKey, body, cacheForMs)
    }
    return body
  }

  private async request<T>(path: string, params: Record<string, string>): Promise<T> {
    const qs = new URLSearchParams(params).toString()
    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    const url = `${this.baseUrl}${normalizedPath}${qs ? `?${qs}` : ''}`
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-API-Key': this.apiKey,
    }

    let lastErr: Error | null = null
    for (let attempt = 0; attempt < WATCHMODE_MAX_ATTEMPTS; attempt++) {
      let res: Response
      try {
        res = await this.fetchFn(url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(WATCHMODE_TIMEOUT_MS),
        })
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err))
        if (attempt + 1 < WATCHMODE_MAX_ATTEMPTS) {
          await this.sleepFn(500 * 2 ** attempt)
          continue
        }
        throw new WatchmodeError(`Watchmode request failed: ${lastErr.message}`)
      }

      if (res.status === 401 || res.status === 403) {
        throw new WatchmodeAuthError('Watchmode rejected the API key')
      }
      if (res.status === 429 || res.status >= 500) {
        lastErr = new WatchmodeError(`Watchmode HTTP ${res.status}`)
        if (attempt + 1 < WATCHMODE_MAX_ATTEMPTS) {
          const retryAfter = Number(res.headers.get('retry-after'))
          const delayMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 10_000)
              : 500 * 2 ** attempt
          await this.sleepFn(delayMs)
          continue
        }
        throw lastErr
      }
      if (!res.ok) {
        throw new WatchmodeError(`Watchmode HTTP ${res.status}`)
      }

      const text = await res.text()
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          parsed.success === false &&
          typeof parsed.errorMessage === 'string'
        ) {
          throw new WatchmodeAuthError(parsed.errorMessage)
        }
        return parsed as T
      } catch (err) {
        if (err instanceof WatchmodeError) throw err
        throw new WatchmodeError('Watchmode returned invalid JSON')
      }
    }
    throw lastErr ?? new WatchmodeError('Watchmode request failed')
  }
}
