/**
 * Portable fetch-based Radarr v3 API client. Works identically on Node and React Native.
 */

export const DEFAULT_RADARR_MIN_AVAILABILITY = 'announced'
export const RADARR_TIMEOUT_MS = 5_000

export class RadarrError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RadarrError'
  }
}

export class RadarrAuthError extends RadarrError {
  constructor(message: string) {
    super(message)
    this.name = 'RadarrAuthError'
  }
}

export class RadarrNotFoundError extends RadarrError {
  constructor(message: string) {
    super(message)
    this.name = 'RadarrNotFoundError'
  }
}

export interface RadarrClientOptions {
  baseUrl: string
  apiKey: string
  timeoutMs?: number
  fetchFn?: typeof fetch
}

export interface AddMovieOptions {
  tmdbId: number
  qualityProfileId: number
  rootFolderPath: string
  minimumAvailability?: string
  search?: boolean
  title?: string | null
  year?: number | null
}

export class RadarrClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number
  private readonly fetchFn: typeof fetch

  constructor(options: RadarrClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey
    this.timeoutMs = options.timeoutMs ?? RADARR_TIMEOUT_MS
    this.fetchFn = options.fetchFn ?? fetch
  }

  private async request(
    method: string,
    path: string,
    options: { params?: Record<string, string | number>; json?: unknown } = {},
  ): Promise<unknown> {
    const query = options.params
      ? '?' +
        new URLSearchParams(
          Object.entries(options.params).map(([k, v]) => [k, String(v)]),
        ).toString()
      : ''
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}${query}`
    const headers: Record<string, string> = {
      'X-Api-Key': this.apiKey,
      Accept: 'application/json',
    }
    let body: string | undefined
    if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.json)
    }

    let response: Response
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        response = await this.fetchFn(url, { method, headers, body, signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
    } catch (error) {
      throw new RadarrError(`Couldn't reach Radarr: ${String(error)}`)
    }

    if (response.status === 401 || response.status === 403) {
      throw new RadarrAuthError('Radarr rejected the API key')
    }
    if (response.status === 404) {
      throw new RadarrNotFoundError(`Radarr route not found: ${path}`)
    }
    if (!response.ok) {
      let detail = ''
      try {
        const errData = (await response.json()) as unknown
        if (
          Array.isArray(errData) &&
          errData.length > 0 &&
          errData[0] &&
          typeof errData[0] === 'object' &&
          'errorMessage' in errData[0]
        ) {
          detail = `: ${String((errData[0] as { errorMessage: unknown }).errorMessage)}`
        } else if (errData && typeof errData === 'object' && 'message' in errData) {
          detail = `: ${String((errData as { message: unknown }).message)}`
        }
      } catch {
        // ignore
      }
      throw new RadarrError(`Radarr returned HTTP ${response.status}${detail}`)
    }
    const text = await response.text()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      throw new RadarrError("Radarr response wasn't valid JSON")
    }
  }

  async systemStatus(): Promise<Record<string, unknown>> {
    const res = await this.request('GET', '/api/v3/system/status')
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async qualityProfiles(): Promise<Record<string, unknown>[]> {
    const res = await this.request('GET', '/api/v3/qualityprofile')
    return Array.isArray(res) ? (res as Record<string, unknown>[]) : []
  }

  async rootFolders(): Promise<Record<string, unknown>[]> {
    const res = await this.request('GET', '/api/v3/rootfolder')
    return Array.isArray(res) ? (res as Record<string, unknown>[]) : []
  }

  async getMovieByTmdb(tmdbId: number): Promise<Record<string, unknown> | null> {
    const res = await this.request('GET', '/api/v3/movie', { params: { tmdbId } })
    if (Array.isArray(res) && res.length > 0 && res[0] && typeof res[0] === 'object') {
      return res[0] as Record<string, unknown>
    }
    return null
  }

  async getAllMovies(): Promise<Record<string, unknown>[]> {
    const res = await this.request('GET', '/api/v3/movie')
    return Array.isArray(res) ? (res as Record<string, unknown>[]) : []
  }

  async lookupMovie(tmdbId: number): Promise<Record<string, unknown> | null> {
    try {
      const res = await this.request('GET', '/api/v3/movie/lookup/tmdb', { params: { tmdbId } })
      if (res && typeof res === 'object' && !Array.isArray(res)) {
        return res as Record<string, unknown>
      }
    } catch {
      // fall through to general lookup
    }
    try {
      const res = await this.request('GET', '/api/v3/movie/lookup', {
        params: { term: `tmdb:${tmdbId}` },
      })
      if (Array.isArray(res) && res.length > 0 && res[0] && typeof res[0] === 'object') {
        return res[0] as Record<string, unknown>
      }
    } catch {
      // ignore
    }
    return null
  }

  async searchMovies(movieIds: readonly number[]): Promise<Record<string, unknown>> {
    const res = await this.request('POST', '/api/v3/command', {
      json: { name: 'MoviesSearch', movieIds },
    })
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async updateMovie(
    movieId: number,
    movie: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await this.request('PUT', `/api/v3/movie/${movieId}`, { json: movie })
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async addMovie(options: AddMovieOptions): Promise<Record<string, unknown>> {
    const item =
      (await this.lookupMovie(options.tmdbId)) ??
      ({
        title: options.title || `Movie ${options.tmdbId}`,
        tmdbId: options.tmdbId,
        year: options.year ?? 0,
        titleSlug: String(options.tmdbId),
        images: [],
      } as Record<string, unknown>)

    item.qualityProfileId = options.qualityProfileId
    item.rootFolderPath = options.rootFolderPath
    item.monitored = true
    item.minimumAvailability = options.minimumAvailability ?? DEFAULT_RADARR_MIN_AVAILABILITY
    item.addOptions = { searchForMovie: options.search ?? true }

    const res = await this.request('POST', '/api/v3/movie', { json: item })
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async addOrSearch(options: AddMovieOptions): Promise<Record<string, unknown>> {
    const existing = await this.getMovieByTmdb(options.tmdbId)
    const minAvail = options.minimumAvailability ?? DEFAULT_RADARR_MIN_AVAILABILITY
    if (existing) {
      const movieId = typeof existing.id === 'number' ? existing.id : null
      let updated = false
      if (!existing.monitored && movieId) {
        existing.monitored = true
        updated = true
      }
      if (minAvail && existing.minimumAvailability !== minAvail) {
        existing.minimumAvailability = minAvail
        updated = true
      }
      if (updated && movieId) {
        try {
          await this.updateMovie(movieId, existing)
        } catch {
          // non-fatal
        }
      }
      if ((options.search ?? true) && movieId) {
        try {
          await this.searchMovies([movieId])
        } catch {
          // non-fatal
        }
      }
      return existing
    }
    return this.addMovie(options)
  }

  async deleteMovie(
    movieId: number,
    options: { deleteFiles?: boolean; addImportExclusion?: boolean } = {},
  ): Promise<boolean> {
    await this.request('DELETE', `/api/v3/movie/${movieId}`, {
      params: {
        deleteFiles: (options.deleteFiles ?? true) ? 'true' : 'false',
        addImportExclusion: (options.addImportExclusion ?? false) ? 'true' : 'false',
      },
    })
    return true
  }
}
