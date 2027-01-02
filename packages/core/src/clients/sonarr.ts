/**
 * Portable fetch-based Sonarr v3 API client (whole-series tracking keyed by tvdbId).
 * Works identically on Node and React Native.
 */

export const SONARR_TIMEOUT_MS = 5_000

export class SonarrError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SonarrError'
  }
}

export class SonarrAuthError extends SonarrError {
  constructor(message: string) {
    super(message)
    this.name = 'SonarrAuthError'
  }
}

export class SonarrNotFoundError extends SonarrError {
  constructor(message: string) {
    super(message)
    this.name = 'SonarrNotFoundError'
  }
}

export interface SonarrClientOptions {
  baseUrl: string
  apiKey: string
  timeoutMs?: number
  fetchFn?: typeof fetch
}

export interface AddSeriesOptions {
  tvdbId: number
  qualityProfileId: number
  rootFolderPath: string
  search?: boolean
  title?: string | null
  year?: number | null
}

export class SonarrClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number
  private readonly fetchFn: typeof fetch

  constructor(options: SonarrClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey
    this.timeoutMs = options.timeoutMs ?? SONARR_TIMEOUT_MS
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
      throw new SonarrError(`Couldn't reach Sonarr: ${String(error)}`)
    }

    if (response.status === 401 || response.status === 403) {
      throw new SonarrAuthError('Sonarr rejected the API key')
    }
    if (response.status === 404) {
      throw new SonarrNotFoundError(`Sonarr route not found: ${path}`)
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
      throw new SonarrError(`Sonarr returned HTTP ${response.status}${detail}`)
    }
    const text = await response.text()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      throw new SonarrError("Sonarr response wasn't valid JSON")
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

  async getSeriesByTvdb(tvdbId: number): Promise<Record<string, unknown> | null> {
    const res = await this.request('GET', '/api/v3/series', { params: { tvdbId } })
    if (Array.isArray(res) && res.length > 0 && res[0] && typeof res[0] === 'object') {
      return res[0] as Record<string, unknown>
    }
    return null
  }

  async getAllSeries(): Promise<Record<string, unknown>[]> {
    const res = await this.request('GET', '/api/v3/series')
    return Array.isArray(res) ? (res as Record<string, unknown>[]) : []
  }

  async lookupSeries(tvdbId: number): Promise<Record<string, unknown> | null> {
    try {
      const res = await this.request('GET', '/api/v3/series/lookup', {
        params: { term: `tvdb:${tvdbId}` },
      })
      if (Array.isArray(res) && res.length > 0 && res[0] && typeof res[0] === 'object') {
        return res[0] as Record<string, unknown>
      }
    } catch {
      // ignore
    }
    return null
  }

  async searchSeries(seriesId: number): Promise<Record<string, unknown>> {
    const res = await this.request('POST', '/api/v3/command', {
      json: { name: 'SeriesSearch', seriesId },
    })
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async updateSeries(
    seriesId: number,
    series: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await this.request('PUT', `/api/v3/series/${seriesId}`, { json: series })
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async addSeries(options: AddSeriesOptions): Promise<Record<string, unknown>> {
    const item =
      (await this.lookupSeries(options.tvdbId)) ??
      ({
        title: options.title || `Series ${options.tvdbId}`,
        tvdbId: options.tvdbId,
        year: options.year ?? 0,
        titleSlug: String(options.tvdbId),
        images: [],
        seasons: [],
      } as Record<string, unknown>)

    item.qualityProfileId = options.qualityProfileId
    item.rootFolderPath = options.rootFolderPath
    item.monitored = true
    item.seasonFolder = true
    item.addOptions = {
      monitor: 'all',
      searchForMissingEpisodes: options.search ?? true,
    }

    const res = await this.request('POST', '/api/v3/series', { json: item })
    return res && typeof res === 'object' && !Array.isArray(res)
      ? (res as Record<string, unknown>)
      : {}
  }

  async addOrSearch(options: AddSeriesOptions): Promise<Record<string, unknown>> {
    const existing = await this.getSeriesByTvdb(options.tvdbId)
    if (existing) {
      const seriesId = typeof existing.id === 'number' ? existing.id : null
      if (!existing.monitored && seriesId) {
        existing.monitored = true
        try {
          await this.updateSeries(seriesId, existing)
        } catch {
          // non-fatal
        }
      }
      if ((options.search ?? true) && seriesId) {
        try {
          await this.searchSeries(seriesId)
        } catch {
          // non-fatal
        }
      }
      return existing
    }
    return this.addSeries(options)
  }

  async deleteSeries(seriesId: number, deleteFiles = false): Promise<void> {
    await this.request('DELETE', `/api/v3/series/${seriesId}`, {
      params: { deleteFiles: deleteFiles ? 'true' : 'false' },
    })
  }
}
