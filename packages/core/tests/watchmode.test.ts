import { describe, expect, it } from 'vitest'
import {
  WatchmodeAuthError,
  WatchmodeClient,
  WatchmodeError,
  mapTmdbProvidersToWatchmodeSourceIds,
  normalizeProviderName,
  type ApiCacheStore,
} from '../src'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const noopSleep = async () => {}

describe('WatchmodeClient', () => {
  it('authenticates via X-API-Key header, caches releases, and parses movies and TV', async () => {
    const store = new Map<string, unknown>()
    const cache: ApiCacheStore = {
      get: (k) => store.get(k) ?? null,
      set: (k, v) => {
        store.set(k, v)
      },
    }
    const seenRequests: { url: string; apiKey: string | null }[] = []
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      seenRequests.push({ url, apiKey: headers.get('X-API-Key') })
      if (url.includes('/status/')) {
        return jsonResponse({ quota: 2500, quotaUsed: 12 })
      }
      if (url.includes('/releases/')) {
        return jsonResponse({
          releases: [
            {
              id: 1001,
              title: 'Catalog Classic on Netflix',
              type: 'movie',
              imdb_id: 'tt1111111',
              tmdb_id: 701,
              tmdb_type: 'movie',
              source_release_date: '2027-01-01',
              source_id: 203,
              source_name: 'Netflix',
              is_original: 0,
            },
            {
              id: 1002,
              title: 'New Netflix Series',
              type: 'tv_series',
              imdb_id: 'tt2222222',
              tmdb_id: 801,
              tmdb_type: 'tv',
              season_number: 2,
              source_release_date: '2026-12-30',
              source_id: 203,
              source_name: 'Netflix',
              is_original: 1,
            },
          ],
        })
      }
      return jsonResponse({}, 404)
    }

    const client = new WatchmodeClient({
      apiKey: 'wm-test-key-1234',
      baseUrl: 'https://watchmode.test/v1',
      cache,
      fetchFn,
      sleepFn: noopSleep,
    })

    const status = await client.getStatus()
    expect(status).toEqual({ quota: 2500, quotaUsed: 12 })
    expect(seenRequests[0]?.apiKey).toBe('wm-test-key-1234')

    const releases = await client.getReleases(
      {
        startDate: '2026-12-25',
        endDate: '2027-01-01',
        region: 'US',
        sourceIds: [203],
      },
      60_000,
    )
    expect(releases).toHaveLength(2)
    expect(releases[0]).toMatchObject({
      tmdb_id: 701,
      tmdb_type: 'movie',
      source_id: 203,
      source_name: 'Netflix',
      is_original: false,
    })
    expect(releases[1]).toMatchObject({
      tmdb_id: 801,
      tmdb_type: 'tv',
      season_number: 2,
      is_original: true,
    })
    expect(seenRequests[1]?.url).toContain('start_date=20261225')
    expect(seenRequests[1]?.url).toContain('end_date=20270101')
    expect(seenRequests[1]?.url).toContain('source_ids=203')
    expect(seenRequests[1]?.url).not.toContain('wm-test-key-1234')

    // Second call hits cache
    const cached = await client.getReleases(
      {
        startDate: '2026-12-25',
        endDate: '2027-01-01',
        region: 'US',
        sourceIds: [203],
      },
      60_000,
    )
    expect(cached).toHaveLength(2)
    expect(seenRequests).toHaveLength(2)
  })

  it('throws WatchmodeAuthError on 401/403 or success:false error body, and WatchmodeError on 500', async () => {
    const authClient = new WatchmodeClient({
      apiKey: 'bad-key-1234',
      baseUrl: 'https://watchmode.test/v1',
      fetchFn: async () => jsonResponse({ statusMessage: 'Unauthorized' }, 401),
      sleepFn: noopSleep,
    })
    await expect(authClient.getStatus()).rejects.toBeInstanceOf(WatchmodeAuthError)

    const bodyAuthClient = new WatchmodeClient({
      apiKey: 'bad-key-1234',
      baseUrl: 'https://watchmode.test/v1',
      fetchFn: async () => jsonResponse({ success: false, errorMessage: 'Invalid API key' }, 200),
      sleepFn: noopSleep,
    })
    await expect(bodyAuthClient.getStatus()).rejects.toBeInstanceOf(WatchmodeAuthError)

    const serverErrClient = new WatchmodeClient({
      apiKey: 'good-key-1234',
      baseUrl: 'https://watchmode.test/v1',
      fetchFn: async () => jsonResponse({ statusMessage: 'Down' }, 500),
      sleepFn: noopSleep,
    })
    await expect(serverErrClient.getStatus()).rejects.toBeInstanceOf(WatchmodeError)
  })

  it('maps TMDb subscription providers to Watchmode source IDs via known table and name matching', () => {
    expect(normalizeProviderName('Amazon Prime Video')).toBe('prime video')
    expect(normalizeProviderName('Netflix Standard with Ads')).toBe('netflix')
    expect(normalizeProviderName('Disney Plus')).toBe('disney+')

    const mapped = mapTmdbProvidersToWatchmodeSourceIds(
      [8, 9, 999],
      [
        { provider_id: 8, name: 'Netflix' },
        { provider_id: 9, name: 'Amazon Prime Video' },
        { provider_id: 999, name: 'Shudder' },
      ],
      [
        { id: 203, name: 'Netflix', type: 'sub', regions: ['US'], logo_100px: null },
        { id: 26, name: 'Prime Video', type: 'sub', regions: ['US'], logo_100px: null },
        { id: 251, name: 'Shudder', type: 'sub', regions: ['US'], logo_100px: null },
      ],
    )
    expect(mapped.sort((a, b) => a - b)).toEqual([26, 203, 251])
  })
})
