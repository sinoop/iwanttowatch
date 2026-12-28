/**
 * Portable fetch-based TMDb v3 API client with optional cache adapter,
 * shared process rate limiter, and retry/backoff on 429 & 5xx.
 */

export const DEFAULT_TMDB_BASE_URL = 'https://api.themoviedb.org/3'
export const TMDB_REQUESTS_PER_SECOND = 20
export const TMDB_MAX_ATTEMPTS = 5
export const TMDB_TIMEOUT_MS = 15_000

export class TmdbError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TmdbError'
  }
}

export class TmdbAuthError extends TmdbError {
  constructor(message: string) {
    super(message)
    this.name = 'TmdbAuthError'
  }
}

export class TmdbNotFound extends TmdbError {
  constructor(message: string) {
    super(message)
    this.name = 'TmdbNotFound'
  }
}

export interface ApiCacheStore {
  get(key: string): Promise<unknown | null> | unknown | null
  set(key: string, value: unknown, ttlMs: number): Promise<void> | void
}

export interface TmdbClientOptions {
  apiKey: string
  baseUrl?: string
  cache?: ApiCacheStore
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

class RateLimiter {
  private readonly intervalMs: number
  private nextMs = 0

  constructor(perSecond: number) {
    this.intervalMs = perSecond > 0 ? 1000 / perSecond : 0
  }

  async wait(sleepFn: (ms: number) => Promise<void>): Promise<void> {
    if (this.intervalMs <= 0) return
    const now = Date.now()
    const delay = this.nextMs - now
    this.nextMs = Math.max(now, this.nextMs) + this.intervalMs
    if (delay > 0) {
      await sleepFn(delay)
    }
  }
}

const sharedLimiter = new RateLimiter(TMDB_REQUESTS_PER_SECOND)

export class TmdbClient {
  private readonly apiKey: string
  private readonly isBearer: boolean
  private readonly baseUrl: string
  private readonly cache?: ApiCacheStore
  private readonly fetchFn: typeof fetch
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly limiter: RateLimiter

  constructor(options: TmdbClientOptions) {
    this.apiKey = options.apiKey
    this.isBearer = options.apiKey.startsWith('eyJ')
    this.baseUrl = (options.baseUrl ?? DEFAULT_TMDB_BASE_URL).replace(/\/+$/, '')
    this.cache = options.cache
    this.fetchFn = options.fetchFn ?? fetch
    this.sleepFn = options.sleepFn ?? defaultSleep
    this.limiter =
      options.rateLimitPerSecond !== undefined
        ? new RateLimiter(options.rateLimitPerSecond)
        : sharedLimiter
  }

  async get<T = Record<string, unknown>>(
    path: string,
    params?: Readonly<Record<string, string | number | boolean | null | undefined>>,
    cacheForMs?: number,
  ): Promise<T> {
    const cleanParams: Record<string, string> = {}
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined) cleanParams[k] = String(v)
      }
    }
    const cacheKey =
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
    const query = new URLSearchParams(params)
    if (!this.isBearer) {
      query.set('api_key', this.apiKey)
    }
    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    const qs = query.toString()
    const url = `${this.baseUrl}${normalizedPath}${qs ? `?${qs}` : ''}`
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (this.isBearer) {
      headers.Authorization = `Bearer ${this.apiKey}`
    }

    for (let attempt = 0; attempt < TMDB_MAX_ATTEMPTS; attempt++) {
      const lastAttempt = attempt === TMDB_MAX_ATTEMPTS - 1
      await this.limiter.wait(this.sleepFn)
      let response: Response
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), TMDB_TIMEOUT_MS)
        try {
          response = await this.fetchFn(url, { method: 'GET', headers, signal: controller.signal })
        } finally {
          clearTimeout(timer)
        }
      } catch (error) {
        if (lastAttempt) throw new TmdbError(`TMDb is unreachable: ${String(error)}`)
        await this.sleepFn(2 ** attempt * 1000)
        continue
      }

      if (response.status === 401) {
        throw new TmdbAuthError('TMDb rejected the API key')
      }
      if (response.status === 404) {
        throw new TmdbNotFound(path)
      }
      if (response.status === 429 || response.status >= 500) {
        if (lastAttempt) throw new TmdbError(`TMDb returned HTTP ${response.status}`)
        const retryAfter = response.headers.get('Retry-After') ?? ''
        const delaySec = /^\d+$/.test(retryAfter) ? Number.parseInt(retryAfter, 10) : 2 ** attempt
        await this.sleepFn(delaySec * 1000)
        continue
      }
      if (!response.ok) {
        throw new TmdbError(`TMDb returned HTTP ${response.status}`)
      }
      return (await response.json()) as T
    }
    throw new TmdbError('TMDb request failed')
  }
}
