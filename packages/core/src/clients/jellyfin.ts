/**
 * Portable fetch-based Jellyfin HTTP client (MediaBrowser auth header, movie listing,
 * user authentication, shortlist playlist sync). Works identically on Node and React Native.
 */

export const JELLYFIN_PAGE_SIZE = 500
export const JELLYFIN_TIMEOUT_MS = 30_000

export class JellyfinError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JellyfinError'
  }
}

export class JellyfinAuthError extends JellyfinError {
  constructor(message: string) {
    super(message)
    this.name = 'JellyfinAuthError'
  }
}

export function normaliseJellyfinId(value: string): string {
  return value.replace(/-/g, '').toLowerCase()
}

export interface JellyfinClientOptions {
  baseUrl: string
  apiKey?: string | null
  version?: string
  device?: string
  deviceId?: string
  fetchFn?: typeof fetch
}

export class JellyfinClient {
  readonly baseUrl: string
  private readonly apiKey: string | null
  private readonly clientFields: Record<string, string>
  private readonly fetchFn: typeof fetch

  constructor(options: JellyfinClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey ?? null
    this.clientFields = {
      Client: 'iWantToWatch',
      Device: options.device ?? 'iWantToWatch server',
      DeviceId: options.deviceId ?? 'iwanttowatch-server',
      Version: options.version ?? '0.1.1',
    }
    this.fetchFn = options.fetchFn ?? fetch
  }

  private async request(
    method: string,
    path: string,
    token: string | null,
    options: { params?: Record<string, string | number>; json?: unknown } = {},
  ): Promise<Record<string, unknown> | null> {
    const fields: Record<string, string> = token
      ? { ...this.clientFields, Token: token }
      : { ...this.clientFields }
    const authHeader =
      'MediaBrowser ' +
      Object.entries(fields)
        .map(([k, v]) => `${k}="${v}"`)
        .join(', ')

    const query = options.params
      ? '?' +
        new URLSearchParams(
          Object.entries(options.params).map(([k, v]) => [k, String(v)]),
        ).toString()
      : ''
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}${query}`
    const headers: Record<string, string> = { Authorization: authHeader }
    let body: string | undefined
    if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.json)
    }

    let response: Response
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), JELLYFIN_TIMEOUT_MS)
      try {
        response = await this.fetchFn(url, { method, headers, body, signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
    } catch (error) {
      throw new JellyfinError(`Couldn't reach Jellyfin: ${String(error)}`)
    }

    if (response.status === 401 || response.status === 403) {
      throw new JellyfinAuthError('Jellyfin rejected the credentials')
    }
    if (!response.ok) {
      throw new JellyfinError(`Jellyfin returned HTTP ${response.status}`)
    }
    const text = await response.text()
    if (!text) return null
    try {
      return JSON.parse(text) as Record<string, unknown>
    } catch {
      throw new JellyfinError("That address doesn't answer like a Jellyfin server")
    }
  }

  async serverName(): Promise<string> {
    const info = (await this.request('GET', '/System/Info', this.apiKey)) ?? {}
    return String(info.ServerName || 'Jellyfin')
  }

  async authenticate(
    username: string,
    password: string,
  ): Promise<{ id: string; name: string } | null> {
    let result: Record<string, unknown> | null
    try {
      result = await this.request('POST', '/Users/AuthenticateByName', null, {
        json: { Username: username, Pw: password },
      })
    } catch (err) {
      if (err instanceof JellyfinAuthError) return null
      throw err
    }
    if (!result) throw new JellyfinError('Jellyfin sent an empty sign-in response')
    const accessToken = typeof result.AccessToken === 'string' ? result.AccessToken : null
    if (accessToken) {
      try {
        await this.request('POST', '/Sessions/Logout', accessToken)
      } catch {
        // non-fatal cleanup failure
      }
    }
    const user = (result.User ?? {}) as Record<string, unknown>
    return {
      id: normaliseJellyfinId(String(user.Id ?? '')),
      name: String(user.Name ?? ''),
    }
  }

  private async *itemsByType(
    userId: string,
    includeItemTypes: 'Movie' | 'Series',
    itemIds?: readonly string[],
  ): AsyncGenerator<Record<string, unknown>> {
    let start = 0
    while (true) {
      const params: Record<string, string | number> = {
        userId,
        includeItemTypes,
        recursive: 'true',
        collapseBoxSetItems: 'false',
        fields: 'ProviderIds,OriginalTitle',
        enableUserData: 'true',
        enableImages: 'false',
        startIndex: start,
        limit: JELLYFIN_PAGE_SIZE,
      }
      if (itemIds && itemIds.length > 0) {
        params.ids = itemIds.join(',')
      }
      const page = (await this.request('GET', '/Items', this.apiKey, { params })) ?? {}
      const items = Array.isArray(page.Items) ? (page.Items as Record<string, unknown>[]) : []
      for (const item of items) yield item
      start += items.length
      const total = Number(page.TotalRecordCount ?? 0)
      if (items.length === 0 || start >= total) return
    }
  }

  async *movies(
    userId: string,
    itemIds?: readonly string[],
  ): AsyncGenerator<Record<string, unknown>> {
    yield* this.itemsByType(userId, 'Movie', itemIds)
  }

  async *series(
    userId: string,
    itemIds?: readonly string[],
  ): AsyncGenerator<Record<string, unknown>> {
    yield* this.itemsByType(userId, 'Series', itemIds)
  }

  async syncShortlistPlaylist(
    userId: string,
    itemIds: readonly string[],
    playlistName = 'iWantToWatch Shortlist',
  ): Promise<number> {
    const uniqueIds = [...new Set(itemIds.filter(Boolean))]
    const data =
      (await this.request('GET', `/Users/${userId}/Items`, this.apiKey, {
        params: {
          IncludeItemTypes: 'Playlist',
          Recursive: 'true',
          Fields: 'Id,Name',
        },
      })) ?? {}
    const existingList = Array.isArray(data.Items) ? (data.Items as Record<string, unknown>[]) : []
    const existing = existingList.find((item) => item.Name === playlistName && item.Id)

    if (!existing) {
      if (uniqueIds.length === 0) return 0
      await this.request('POST', '/Playlists', this.apiKey, {
        json: {
          Name: playlistName,
          Ids: uniqueIds,
          UserId: userId,
          MediaType: 'Video',
        },
      })
      return uniqueIds.length
    }

    const playlistId = String(existing.Id)
    const current =
      (await this.request('GET', `/Playlists/${playlistId}/Items`, this.apiKey, {
        params: { UserId: userId },
      })) ?? {}
    const currentItems = Array.isArray(current.Items)
      ? (current.Items as Record<string, unknown>[])
      : []
    const currentIds = new Set(currentItems.map((i) => String(i.Id ?? '')).filter(Boolean))
    const toAdd = uniqueIds.filter((id) => !currentIds.has(id))
    if (toAdd.length > 0) {
      await this.request('POST', `/Playlists/${playlistId}/Items`, this.apiKey, {
        params: { ids: toAdd.join(','), userId },
      })
    }
    return uniqueIds.length
  }
}
