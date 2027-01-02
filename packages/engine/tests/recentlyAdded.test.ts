import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_CAPABILITIES,
  TMDB_API_KEY_SETTING,
  createEngineApp,
  createEngineRuntime,
  providerCatalogBaselines,
  providerCatalogSeen,
  setSetting,
  sweepProviderCatalogs,
  users,
  utcnowIso,
  type EngineRuntime,
  type UserRow,
} from '../src'
import { openNodeDatabase, type NodeDatabaseHandle } from '../src/db/node'
import { tmdbClientFromSettings } from '../src/services/catalog'

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function fakeMovie(id: number, title: string, releaseDate: string) {
  return {
    id,
    imdb_id: `tt000${id}`,
    title,
    original_title: title,
    original_language: 'en',
    spoken_languages: [{ iso_639_1: 'en' }],
    origin_country: ['US'],
    release_date: releaseDate,
    status: 'Released',
    runtime: 105,
    overview: `${title} overview.`,
    tagline: '',
    genres: [{ id: 18, name: 'Drama' }],
    keywords: { keywords: [] },
    credits: { cast: [], crew: [] },
    alternative_titles: { titles: [] },
    translations: { translations: [] },
    release_dates: {
      results: [{ iso_3166_1: 'US', release_dates: [{ type: 4, certification: 'PG-13' }] }],
    },
    vote_average: 7.5,
    vote_count: 500,
    popularity: 40,
    poster_path: `/m${id}.jpg`,
    backdrop_path: null,
    videos: { results: [] },
  }
}

function fakeTv(id: number, name: string, firstAirDate: string) {
  return {
    id,
    name,
    original_name: name,
    original_language: 'en',
    spoken_languages: [{ iso_639_1: 'en' }],
    origin_country: ['US'],
    first_air_date: firstAirDate,
    last_air_date: firstAirDate,
    in_production: true,
    status: 'Returning Series',
    type: 'Scripted',
    episode_run_time: [50],
    number_of_seasons: 1,
    number_of_episodes: 8,
    overview: `${name} overview.`,
    tagline: '',
    genres: [{ id: 18, name: 'Drama' }],
    keywords: { results: [] },
    networks: [{ id: 213, name: 'Netflix' }],
    aggregate_credits: { cast: [], crew: [] },
    credits: { cast: [], crew: [] },
    created_by: [],
    alternative_titles: { results: [] },
    translations: { translations: [] },
    content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-14' }] },
    external_ids: { imdb_id: `tt900${id}`, tvdb_id: id + 10000 },
    vote_average: 8.0,
    vote_count: 400,
    popularity: 50,
    poster_path: `/tv${id}.jpg`,
    backdrop_path: null,
    videos: { results: [] },
  }
}

describe('Recently added accuracy (Watchmode + TMDb/catalog-diff fallback)', () => {
  let handle: NodeDatabaseHandle
  let user: UserRow
  let watchmodeReleases: Record<string, unknown>[]
  let watchmodeFail: boolean
  let tmdbCatalogMovies: number[]
  let tmdbDigitalMovies: number[]
  let tmdbRecentTv: number[]
  let watchmodeCalls: string[]
  let runtime: EngineRuntime

  const MOVIES: Record<number, Record<string, unknown>> = {
    101: fakeMovie(101, 'Old Netflix Catalog Film', '2018-06-15'),
    102: fakeMovie(102, 'Newly Licensed 2021 Film', '2021-04-10'),
    103: fakeMovie(103, 'Brand New Digital Release', '2027-01-01'),
    104: fakeMovie(104, 'Watchmode Catalog Drop', '2019-11-22'),
  }
  const TV: Record<number, Record<string, unknown>> = {
    201: fakeTv(201, 'Watchmode Netflix Series', '2026-12-30'),
    202: fakeTv(202, 'TMDb Recent Series', '2026-12-29'),
  }

  beforeEach(() => {
    handle = openNodeDatabase(':memory:')
    watchmodeReleases = []
    watchmodeFail = false
    tmdbCatalogMovies = [101]
    tmdbDigitalMovies = [103]
    tmdbRecentTv = [202]
    watchmodeCalls = []

    const now = utcnowIso()
    handle.db
      .insert(users)
      .values({
        username: 'alice',
        display_name: 'Alice',
        is_admin: true,
        region: 'US',
        languages: ['en'],
        subscriptions: [8], // Netflix
        default_content_type: 'movies',
        recently_added_days: 7,
        show_rent_buy: false,
        show_continue_watching: false,
        is_child: false,
        created_at: now,
      })
      .run()
    user = handle.db.select().from(users).get()!
    setSetting(handle.db, TMDB_API_KEY_SETTING, 'tmdb-test-key-123456')

    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()

      if (url.startsWith('https://watchmode.test/')) {
        watchmodeCalls.push(url)
        if (watchmodeFail) return jsonResp({ statusMessage: 'Service down' }, 500)
        if (url.includes('/status/')) return jsonResp({ quota: 2500, quotaUsed: 5 })
        if (url.includes('/sources/')) {
          return jsonResp([
            { id: 203, name: 'Netflix', type: 'sub', regions: ['US'], logo_100px: null },
          ])
        }
        if (url.includes('/releases/')) {
          return jsonResp({ releases: watchmodeReleases })
        }
        return jsonResp({}, 404)
      }

      if (url.includes('/watch/providers/movie')) {
        return jsonResp({
          results: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' }],
        })
      }
      if (url.includes('/discover/movie')) {
        if (url.includes('with_release_type=4')) {
          return jsonResp({
            results: tmdbDigitalMovies.map((id) => ({ id })),
            total_pages: 1,
          })
        }
        return jsonResp({
          results: tmdbCatalogMovies.map((id) => ({ id })),
          total_pages: 1,
        })
      }
      if (url.includes('/discover/tv')) {
        if (url.includes('air_date.gte')) {
          return jsonResp({
            results: tmdbRecentTv.map((id) => ({ id })),
            total_pages: 1,
          })
        }
        return jsonResp({ results: [], total_pages: 1 })
      }

      const movieAvail = url.match(/\/movie\/(\d+)\/watch\/providers/)
      if (movieAvail) {
        return jsonResp({
          results: {
            US: {
              flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' }],
            },
          },
        })
      }
      const tvAvail = url.match(/\/tv\/(\d+)\/watch\/providers/)
      if (tvAvail) {
        return jsonResp({
          results: {
            US: {
              flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' }],
            },
          },
        })
      }

      const movieDetail = url.match(/\/movie\/(\d+)/)
      if (movieDetail) {
        const id = Number(movieDetail[1])
        return MOVIES[id] ? jsonResp(MOVIES[id]) : jsonResp({}, 404)
      }
      const tvDetail = url.match(/\/tv\/(\d+)/)
      if (tvDetail) {
        const id = Number(tvDetail[1])
        return TV[id] ? jsonResp(TV[id]) : jsonResp({}, 404)
      }

      return jsonResp({}, 404)
    }

    runtime = createEngineRuntime({
      db: handle.db,
      tmdbBaseUrl: 'https://tmdb.test/3',
      watchmodeBaseUrl: 'https://watchmode.test/v1',
      fetchFn,
      sleepFn: async () => {},
      rateLimitPerSecond: 1000,
      capabilities: LOCAL_CAPABILITIES,
      resolveUser: () => user,
    })
  })

  afterEach(() => {
    handle.close()
  })

  it('uses Watchmode when configured for movies and TV, and disconnects cleanly', async () => {
    const app = createEngineApp(runtime)

    // Initially Watchmode is not configured
    const s0 = await (await app.request('/api/v1/settings')).json()
    expect(s0.watchmode_configured).toBe(false)

    // Save Watchmode API key
    const putRes = await app.request('/api/v1/settings/watchmode', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'watchmode-key-123456' }),
    })
    expect(putRes.status).toBe(200)
    const s1 = await putRes.json()
    expect(s1.watchmode_configured).toBe(true)

    watchmodeReleases = [
      {
        id: 1,
        title: 'Watchmode Catalog Drop',
        type: 'movie',
        tmdb_id: 104,
        tmdb_type: 'movie',
        source_id: 203,
        source_name: 'Netflix',
        source_release_date: '2027-01-01',
      },
      {
        id: 2,
        title: 'Watchmode Netflix Series',
        type: 'tv_series',
        tmdb_id: 201,
        tmdb_type: 'tv',
        source_id: 203,
        source_name: 'Netflix',
        source_release_date: '2026-12-30',
      },
    ]

    // GET /api/v1/feed?recently_added=true&content_type=all returns Watchmode movie + TV
    const feedRes = await app.request('/api/v1/feed?recently_added=true&content_type=all')
    expect(feedRes.status).toBe(200)
    const feed = await feedRes.json()
    expect(feed.items.map((i: { tmdb_id: number }) => i.tmdb_id).sort()).toEqual([104, 201])
    expect(watchmodeCalls.some((u) => u.includes('/releases/') && u.includes('source_ids=203'))).toBe(
      true,
    )

    // Respects content_type=movies vs content_type=series
    const moviesOnly = await (
      await app.request('/api/v1/feed?recently_added=true&content_type=movies')
    ).json()
    expect(moviesOnly.items.map((i: { tmdb_id: number }) => i.tmdb_id)).toEqual([104])

    const seriesOnly = await (
      await app.request('/api/v1/feed?recently_added=true&content_type=series')
    ).json()
    expect(seriesOnly.items.map((i: { tmdb_id: number }) => i.tmdb_id)).toEqual([201])

    // Disconnect Watchmode
    const delRes = await app.request('/api/v1/settings/watchmode', { method: 'DELETE' })
    expect(delRes.status).toBe(200)
    expect((await delRes.json()).watchmode_configured).toBe(false)
  })

  it('falls back to TMDb + local catalog diffing when Watchmode is not configured or fails', async () => {
    const app = createEngineApp(runtime)
    const tmdb = tmdbClientFromSettings(runtime)!

    // First sweep seeds baseline (movie 101 is already on Netflix, must NOT appear as newly added)
    await sweepProviderCatalogs(handle.db, tmdb, 'US', [8], { force: true })
    const baseline = handle.db.select().from(providerCatalogBaselines).all()
    expect(baseline).toHaveLength(1)
    const seen1 = handle.db.select().from(providerCatalogSeen).all()
    expect(seen1).toHaveLength(1)
    expect(seen1[0]?.is_baseline).toBe(true)

    // Second sweep: older catalog movie 102 newly appears on Netflix!
    tmdbCatalogMovies = [101, 102]
    await sweepProviderCatalogs(handle.db, tmdb, 'US', [8], { force: true })

    // GET /api/v1/feed?recently_added=true&content_type=all returns:
    // - 102 (newly detected catalog addition via local diff)
    // - 103 (brand-new TMDb digital release)
    // - 202 (recent TMDb TV airing)
    // and NOT 101 (baseline catalog item)
    const feedRes = await app.request('/api/v1/feed?recently_added=true&content_type=all')
    expect(feedRes.status).toBe(200)
    const feed = await feedRes.json()
    expect(feed.items.map((i: { tmdb_id: number }) => i.tmdb_id).sort((a: number, b: number) => a - b)).toEqual([
      102, 103, 202,
    ])

    // Even if Watchmode is configured and starts failing (500), refresh still falls back cleanly
    setSetting(handle.db, 'watchmode_api_key', 'broken-watchmode-key')
    watchmodeFail = true
    const refreshRes = await app.request('/api/v1/feed/refresh?recently_added=true', {
      method: 'POST',
    })
    expect(refreshRes.status).toBe(202)
    const afterFail = await (
      await app.request('/api/v1/feed?recently_added=true&content_type=all')
    ).json()
    expect(
      afterFail.items.map((i: { tmdb_id: number }) => i.tmdb_id).sort((a: number, b: number) => a - b),
    ).toEqual([102, 103, 202])
  })
})
