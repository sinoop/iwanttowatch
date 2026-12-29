import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  apiCache,
  availability,
  guests,
  invites,
  libraryItems,
  recommendations,
  titles,
  userTitles,
  utcnowIso,
} from '@iwanttowatch/engine'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import {
  UpdateChecker,
  createServerApp,
  ensureTitleImdbRating,
  isLowQualityMovie,
  isNewerVersion,
  lookupImdbRatings,
  normalizeVersion,
  parseVersion,
  updateImdbRatings,
  type ServerAppHandle,
} from '../src'

const ADMIN = {
  username: 'riya',
  display_name: 'Riya',
  password: 'correct horse',
  region: 'IN',
  languages: ['ml', 'en'],
}

class CookieClient {
  private cookie = ''

  constructor(private readonly handle: ServerAppHandle) {}

  async request(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookie) headers.set('cookie', this.cookie)
    const res = await this.handle.app.fetch(
      new Request(`http://localhost${pathname}`, { ...init, headers }),
    )
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) {
      const pair = setCookie.split(';')[0] ?? ''
      if (setCookie.includes('Max-Age=0') || pair.endsWith('=')) this.cookie = ''
      else if (pair) this.cookie = pair
    }
    return res
  }

  get(pathname: string, headers?: Record<string, string>) {
    return this.request(pathname, { method: 'GET', headers })
  }

  post(pathname: string, body?: unknown, headers?: Record<string, string>) {
    const isForm = body instanceof FormData
    const isStr = typeof body === 'string'
    return this.request(pathname, {
      method: 'POST',
      headers: isForm
        ? headers
        : { 'content-type': isStr ? 'text/plain' : 'application/json', ...headers },
      body: isForm ? body : isStr ? body : body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  put(pathname: string, body?: unknown, headers?: Record<string, string>) {
    return this.request(pathname, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  delete(pathname: string, headers?: Record<string, string>) {
    return this.request(pathname, { method: 'DELETE', headers })
  }
}

const tempDirs: string[] = []
const openHandles: ServerAppHandle[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iwanttowatch-workers-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (openHandles.length > 0) {
    openHandles.pop()!.close()
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Milestone 4: IMDb dataset, GitHub updates, backups & compaction', () => {
  it('downloads and indexes IMDb ratings TSV.gz, backfills titles, and forgets on disable', async () => {
    const dir = makeTempDir()
    const tsvGz = gzipSync(
      'tconst\taverageRating\tnumVotes\ntt3417422\t8.4\t95000\ntt9999999\t7.1\t1200\n',
    )
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('title.ratings.tsv.gz')) {
        return new Response(tsvGz, { status: 200 })
      }
      if (url.includes('releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.2.5',
            html_url: 'https://github.com/sinoop/iwanttowatch/releases/tag/v0.2.5',
            draft: false,
            prerelease: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('Not Found', { status: 404 })
    }

    const handle = createServerApp({
      config: {
        dataDir: dir,
        secretKey: 'test',
        staticDir: null,
        updateCheckUrl: 'http://github.test/releases/latest',
      },
      fetchFn: fakeFetch,
      startWorkers: false,
      feedWorkerOptions: { imdbRatingsUrl: 'http://imdb.test/title.ratings.tsv.gz' },
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)
    await client.post('/api/v1/setup', ADMIN)

    const now = utcnowIso()
    handle.db
      .insert(titles)
      .values([
        {
          tmdb_id: 100,
          imdb_id: 'tt3417422',
          title: 'Drishyam',
          original_title: 'Drishyam',
          original_language: 'ml',
          year: 2013,
          fetched_at: now,
        },
        {
          tmdb_id: 101,
          imdb_id: 'tt0000001',
          title: 'Unrated Film',
          original_title: 'Unrated Film',
          original_language: 'ml',
          year: 2020,
          fetched_at: now,
        },
      ])
      .run()

    // Enable IMDb via settings endpoint (triggers feedWorker, which downloads & indexes IMDb)
    const enableRes = await client.put('/api/v1/settings/imdb', { enabled: true })
    expect(enableRes.status).toBe(200)
    expect((await enableRes.json()).imdb.enabled).toBe(true)
    await handle.feedWorker.waitUntilIdle()

    const updated = await updateImdbRatings(handle.db, dir, {
      fetchFn: fakeFetch,
      ratingsUrl: 'http://imdb.test/title.ratings.tsv.gz',
    })
    expect(updated).toBe(1)

    const drishyam = handle.db.select().from(titles).where(eq(titles.tmdb_id, 100)).get()!
    expect(drishyam.imdb_rating).toBe(8.4)
    expect(drishyam.imdb_votes).toBe(95000)

    // Indexed lookup works for unseen IMDb IDs, and ensureTitleImdbRating marks unrated as 0 votes
    const idx = lookupImdbRatings(dir, ['tt9999999', 'tt0000001'])
    expect(idx?.get('tt9999999')).toEqual([7.1, 1200])
    const unratedRow = handle.db.select().from(titles).where(eq(titles.tmdb_id, 101)).get()!
    ensureTitleImdbRating(handle.db, dir, unratedRow)
    const afterEnsure = handle.db.select().from(titles).where(eq(titles.tmdb_id, 101)).get()!
    expect(afterEnsure.imdb_rating).toBeNull()
    expect(afterEnsure.imdb_votes).toBe(0)

    // Disabling IMDb forgets ratings & deletes dataset files
    const disableRes = await client.put('/api/v1/settings/imdb', { enabled: false })
    expect(disableRes.status).toBe(200)
    expect((await disableRes.json()).imdb).toMatchObject({ enabled: false, rated_films: 0 })
    expect(lookupImdbRatings(dir, ['tt9999999'])).toBeNull()

    // UpdateChecker & version helpers
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3])
    expect(normalizeVersion('v0.2.5')).toBe('0.2.5')
    expect(isNewerVersion('0.2.5', '0.1.1')).toBe(true)
    expect(isNewerVersion('0.1.1', '0.1.1')).toBe(false)

    const checkRes = await client.post('/api/v1/settings/updates/check')
    expect(checkRes.status).toBe(200)
    const checkBody = await checkRes.json()
    expect(checkBody).toMatchObject({
      update_check_enabled: true,
      latest_version: '0.2.5',
      update_available: true,
    })

    const offRes = await client.put('/api/v1/settings/updates', { enabled: false })
    expect(await offRes.json()).toMatchObject({
      update_check_enabled: false,
      latest_version: null,
      update_available: false,
    })

    // Prerelease ignored by UpdateChecker
    const preChecker = new UpdateChecker({
      apiUrl: 'http://github.test/pre',
      currentVersion: '0.1.1',
      fetchFn: async () =>
        new Response(JSON.stringify({ tag_name: 'v9.0.0', prerelease: true }), { status: 200 }),
    })
    expect((await preChecker.checkNow()).latest_version).toBeNull()
  })

  it('creates/downloads online backups and runs compaction while protecting Guest.labels', async () => {
    const dir = makeTempDir()
    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test', staticDir: null },
      startWorkers: false,
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)
    await client.post('/api/v1/setup', ADMIN)

    // Seed old unreferenced title (900), old title protected by Guest.labels (901), expired cache/invite
    const oldDate = new Date(Date.now() - 120 * 86_400_000).toISOString()
    handle.db
      .insert(titles)
      .values([
        {
          tmdb_id: 900,
          title: 'Old Orphan',
          original_title: 'Old Orphan',
          original_language: 'en',
          year: 2010,
          fetched_at: oldDate,
        },
        {
          tmdb_id: 901,
          title: 'Guest Protected Film',
          original_title: 'Guest Protected Film',
          original_language: 'en',
          year: 2015,
          fetched_at: oldDate,
        },
      ])
      .run()
    handle.db
      .insert(availability)
      .values({
        tmdb_id: 900,
        region: 'IN',
        offers: [],
        link: null,
        checked_at: oldDate,
      })
      .run()
    handle.db
      .insert(guests)
      .values({
        owner_id: 1,
        name: 'Friend',
        link: null,
        labels: [{ tmdb_id: 901, value: 0.9, weight: 1.0, explicit: true }],
        seen: [901],
        fetched_at: utcnowIso(),
      })
      .run()
    handle.db
      .insert(apiCache)
      .values({ key: 'expired-key', body: '{}', expires_at: oldDate })
      .run()
    handle.db
      .insert(invites)
      .values({
        token: 'old-inv',
        created_by: 1,
        name: 'Old',
        created_at: oldDate,
        expires_at: oldDate,
      })
      .run()

    // Create & download backup via API
    const createRes = await client.post('/api/v1/backups')
    expect(createRes.status).toBe(200)
    const backupsBody = (await createRes.json()) as {
      keep: number
      every_hours: number
      backups: { name: string; size: number }[]
    }
    expect(backupsBody.keep).toBe(7)
    expect(backupsBody.every_hours).toBe(24)
    expect(backupsBody.backups.length).toBe(1)

    const dlRes = await client.get(`/api/v1/backups/${backupsBody.backups[0]!.name}`)
    expect(dlRes.status).toBe(200)
    const buf = Buffer.from(await dlRes.arrayBuffer())
    expect(buf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3')
    expect((await client.get('/api/v1/backups/..%2Fiwanttowatch.db')).status).toBe(404)

    // Run compaction: removes 900 + its availability + expired cache/invite, KEEPS 901 (Guest.labels!)
    const compactRes = await client.post('/api/v1/settings/compaction/run')
    expect(compactRes.status).toBe(200)
    const compactBody = await compactRes.json()
    expect(compactBody.titles_removed).toBe(1)
    expect(compactBody.availability_removed).toBe(1)
    expect(compactBody.cache_removed).toBe(2)

    expect(handle.db.select().from(titles).where(eq(titles.tmdb_id, 900)).get()).toBeUndefined()
    expect(handle.db.select().from(titles).where(eq(titles.tmdb_id, 901)).get()).toBeDefined()
  })
})

describe('Milestone 4: Jellyfin worker, webhooks, Radarr, Radar, Auto-Downloader & Declutter', () => {
  it('syncs Jellyfin library, webhooks, in-progress, rating prompts, and shortlist playlist', async () => {
    const dir = makeTempDir()
    const createdPlaylists: unknown[] = []
    let moviePlayed = false

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.includes('jf.local')) {
        if (url.includes('/System/Info')) {
          return new Response(JSON.stringify({ ServerName: 'Home Jellyfin' }), { status: 200 })
        }
        if (url.includes('/Users/AuthenticateByName')) {
          return new Response(
            JSON.stringify({ AccessToken: 'tok', User: { Id: '11111111-2222-3333-4444-555555555555', Name: 'Riya' } }),
            { status: 200 },
          )
        }
        if (url.includes('/Sessions/Logout')) return new Response(null, { status: 204 })
        if (url.includes('/Users/') && url.includes('IncludeItemTypes=Playlist')) {
          return new Response(JSON.stringify({ Items: [] }), { status: 200 })
        }
        if (url.includes('/Playlists') && method === 'POST') {
          createdPlaylists.push(JSON.parse(String(init?.body ?? '{}')))
          return new Response(JSON.stringify({ Id: 'pl-1' }), { status: 200 })
        }
        if (url.includes('/Items')) {
          const allItems = [
            {
              Id: 'aaaa1111bbbb2222cccc3333dddd4444',
              Name: 'Drishyam',
              ProductionYear: 2013,
              ProviderIds: { Tmdb: '100' },
              UserData: {
                Played: moviePlayed,
                IsFavorite: false,
                LastPlayedDate: moviePlayed ? `${new Date().toISOString().slice(0, 10)}T12:00:00Z` : null,
                PlaybackPositionTicks: moviePlayed ? 0 : 12_000_000_000,
                PlayedPercentage: moviePlayed ? 0 : 42.5,
              },
            },
            {
              Id: 'eeee5555ffff6666aaaa7777bbbb8888',
              Name: 'Premam',
              ProductionYear: 2015,
              ProviderIds: { Tmdb: '101' },
              UserData: { Played: false, IsFavorite: false },
            },
          ]
          const idsParam = new URL(url).searchParams.get('ids')
          const wanted = idsParam ? new Set(idsParam.split(',').map((s) => s.trim())) : null
          const filtered = wanted ? allItems.filter((it) => wanted.has(it.Id)) : allItems
          return new Response(
            JSON.stringify({ TotalRecordCount: filtered.length, Items: filtered }),
            { status: 200 },
          )
        }
      }

      if (url.includes('tmdb.test')) {
        if (url.includes('/configuration')) return new Response(JSON.stringify({}), { status: 200 })
        const m = /\/movie\/(\d+)$/.exec(new URL(url).pathname)
        if (m) {
          const id = Number(m[1])
          return new Response(
            JSON.stringify({
              id,
              title: id === 100 ? 'Drishyam' : 'Premam',
              original_title: id === 100 ? 'Drishyam' : 'Premam',
              original_language: 'ml',
              release_date: id === 100 ? '2013-12-19' : '2015-05-29',
              status: 'Released',
              runtime: 160,
              genres: [{ id: 18, name: 'Drama' }],
              keywords: { keywords: [] },
              credits: { cast: [], crew: [] },
              alternative_titles: { titles: [] },
              translations: { translations: [] },
              release_dates: { results: [] },
              vote_average: 8.2,
              vote_count: 800,
              poster_path: `/${id}.jpg`,
            }),
            { status: 200 },
          )
        }
      }
      return new Response('Not Found', { status: 404 })
    }

    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      fetchFn: fakeFetch,
      startWorkers: false,
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)
    await client.post('/api/v1/setup', ADMIN)
    await client.put('/api/v1/settings/tmdb', { api_key: 'tmdb-secret-key-123456' })

    // Connect Jellyfin & link user
    const jfCfg = await client.put('/api/v1/settings/jellyfin', {
      url: 'http://jf.local:8096',
      api_key: 'jf-admin-key',
    })
    expect(jfCfg.status).toBe(200)
    const webhookPath = (await jfCfg.json()).jellyfin.webhook_path as string
    expect(webhookPath).toContain('/api/v1/webhooks/jellyfin?token=')

    const linked = await client.put('/api/v1/me/jellyfin', { username: 'riya', password: 'pw' })
    expect(linked.status).toBe(200)
    expect((await linked.json()).linked).toBe(true)
    await handle.jellyfinWorker.waitUntilIdle()

    // In-progress Continue Watching shelf shows Drishyam (42.5%)
    const inProg = await (await client.get('/api/v1/me/in-progress')).json()
    expect(inProg).toHaveLength(1)
    expect(inProg[0]).toMatchObject({ tmdb_id: 100, playback_percentage: 42.5, is_rewatch: false })

    // Shortlist playlist sync to Jellyfin
    expect((await client.put('/api/v1/titles/101/shortlist')).status).toBe(204)
    const syncPl = await client.post('/api/v1/jellyfin/sync-shortlist')
    expect(syncPl.status).toBe(200)
    expect(await syncPl.json()).toEqual({
      synced_count: 1,
      skipped_count: 0,
      playlist_name: 'iWantToWatch Shortlist',
    })
    expect(createdPlaylists).toHaveLength(1)

    // Webhook with bad token rejected; PlaybackStop with text/plain JSON triggers item sync & rating prompt
    expect((await client.post('/api/v1/webhooks/jellyfin?token=wrong', '{}')).status).toBe(401)
    moviePlayed = true
    const whRes = await client.post(
      webhookPath,
      JSON.stringify({
        NotificationType: 'PlaybackStop',
        ItemType: 'Movie',
        UserId: '11111111-2222-3333-4444-555555555555',
        ItemId: 'aaaa1111bbbb2222cccc3333dddd4444',
      }),
    )
    expect(whRes.status).toBe(204)
    await handle.jellyfinWorker.waitUntilIdle()

    const prompts = await (await client.get('/api/v1/me/rating-prompts')).json()
    expect(prompts).toHaveLength(1)
    expect(prompts[0].tmdb_id).toBe(100)
    expect((await client.post('/api/v1/me/rating-prompts/100/dismiss')).status).toBe(204)
    expect(await (await client.get('/api/v1/me/rating-prompts')).json()).toEqual([])

    // Disconnect Jellyfin removes library items
    const disc = await client.delete('/api/v1/settings/jellyfin')
    expect(disc.status).toBe(200)
    expect((await disc.json()).jellyfin.library_movies).toBe(0)
  })

  it('supports Radarr, Acquisition Radar, Auto-Downloader guardrails, and Declutter Assistant', async () => {
    const dir = makeTempDir()
    const addedMovies: Record<string, unknown>[] = []
    const deletedIds: number[] = []
    const searchedIds: number[] = []

    const radarrCatalog: Record<string, unknown>[] = [
      {
        id: 11,
        tmdbId: 501,
        title: 'CAM Movie',
        year: 2024,
        titleSlug: 'cam-movie',
        hasFile: true,
        monitored: false,
        sizeOnDisk: 2 * 1024 ** 3,
        qualityProfileId: 2,
        movieFile: {
          relativePath: 'CAM.Movie.2024.HDCAM.mp4',
          quality: { quality: { name: 'CAM', source: 'cam', resolution: 480 } },
        },
      },
      {
        id: 12,
        tmdbId: 502,
        title: 'Disliked Movie',
        year: 2022,
        titleSlug: 'disliked-movie',
        hasFile: true,
        monitored: true,
        sizeOnDisk: 5 * 1024 ** 3,
        qualityProfileId: 1,
        movieFile: {
          relativePath: 'Disliked.Movie.2022.1080p.mkv',
          quality: { quality: { name: 'Bluray-1080p', source: 'bluray', resolution: 1080 } },
        },
      },
    ]

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.includes('radarr.local')) {
        if (url.includes('/api/v3/system/status')) return new Response(JSON.stringify({ version: '5.0' }), { status: 200 })
        if (url.includes('/api/v3/qualityprofile')) {
          return new Response(JSON.stringify([{ id: 1, name: 'HD-1080p' }]), { status: 200 })
        }
        if (url.includes('/api/v3/rootfolder')) {
          return new Response(
            JSON.stringify([{ id: 1, path: '/movies', freeSpace: 50 * 1024 ** 3 }]),
            { status: 200 },
          )
        }
        if (url.includes('/api/v3/movie/lookup')) {
          const tmdbId = Number(new URL(url).searchParams.get('tmdbId') ?? 0)
          return new Response(
            JSON.stringify({ tmdbId, title: `Movie ${tmdbId}`, titleSlug: `movie-${tmdbId}`, images: [] }),
            { status: 200 },
          )
        }
        if (url.includes('/api/v3/command') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { movieIds?: number[] }
          searchedIds.push(...(body.movieIds ?? []))
          return new Response(JSON.stringify({ id: 99 }), { status: 201 })
        }
        const delOrPut = /\/api\/v3\/movie\/(\d+)/.exec(new URL(url).pathname)
        if (delOrPut && method === 'DELETE') {
          deletedIds.push(Number(delOrPut[1]))
          return new Response(null, { status: 200 })
        }
        if (delOrPut && method === 'PUT') {
          return new Response(String(init?.body ?? '{}'), { status: 200 })
        }
        if (url.includes('/api/v3/movie') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          addedMovies.push(body)
          return new Response(JSON.stringify({ id: 100 + addedMovies.length, ...body }), { status: 201 })
        }
        if (url.includes('/api/v3/movie') && method === 'GET') {
          const qTmdb = new URL(url).searchParams.get('tmdbId')
          if (qTmdb) {
            const found = radarrCatalog.filter((m) => m.tmdbId === Number(qTmdb))
            return new Response(JSON.stringify(found), { status: 200 })
          }
          return new Response(JSON.stringify(radarrCatalog), { status: 200 })
        }
      }

      if (url.includes('tmdb.test')) {
        if (url.includes('/configuration')) return new Response(JSON.stringify({}), { status: 200 })
        if (url.includes('/watch/providers')) {
          return new Response(JSON.stringify({ results: { IN: {} } }), { status: 200 })
        }
        if (url.includes('/movie/now_playing') || url.includes('/discover/movie')) {
          return new Response(JSON.stringify({ results: [{ id: 601 }] }), { status: 200 })
        }
        const m = /\/movie\/(\d+)$/.exec(new URL(url).pathname)
        if (m) {
          const id = Number(m[1])
          return new Response(
            JSON.stringify({
              id,
              title: `TMDb ${id}`,
              original_title: `TMDb ${id}`,
              original_language: 'en',
              release_date: '2024-05-01',
              status: 'Released',
              runtime: 120,
              genres: [{ id: 18, name: 'Drama' }],
              keywords: { keywords: [] },
              credits: { cast: [], crew: [] },
              alternative_titles: { titles: [] },
              translations: { translations: [] },
              release_dates: { results: [] },
              vote_average: 8.0,
              vote_count: 1500,
              poster_path: `/${id}.jpg`,
            }),
            { status: 200 },
          )
        }
      }
      return new Response('Not Found', { status: 404 })
    }

    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      fetchFn: fakeFetch,
      startWorkers: false,
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)
    await client.post('/api/v1/setup', ADMIN)
    await client.put('/api/v1/settings/tmdb', { api_key: 'tmdb-secret-key-123456' })
    await handle.feedWorker.waitUntilIdle()

    // Connect Radarr
    const radRes = await client.put('/api/v1/settings/radarr', {
      url: 'http://radarr.local:7878',
      api_key: 'radarr-secret',
      auto_sync_shortlist: true,
    })
    expect(radRes.status).toBe(200)
    expect((await radRes.json()).radarr.configured).toBe(true)

    // Seed radar candidates: 601 (eligible), 602 (unreleased), 603 (low votes) + declutter items 501, 502
    const now = utcnowIso()
    handle.db.delete(recommendations).run()
    handle.db.delete(availability).run()
    handle.db.delete(titles).run()
    handle.db
      .insert(titles)
      .values([
        {
          tmdb_id: 501,
          title: 'CAM Movie',
          original_title: 'CAM Movie',
          original_language: 'en',
          year: 2024,
          status: 'Released',
          release_date: '2024-01-01',
          vote_count: 1000,
          fetched_at: now,
        },
        {
          tmdb_id: 502,
          title: 'Disliked Movie',
          original_title: 'Disliked Movie',
          original_language: 'en',
          year: 2022,
          status: 'Released',
          release_date: '2022-01-01',
          vote_count: 1000,
          fetched_at: now,
        },
        {
          tmdb_id: 601,
          title: 'High Match Gem',
          original_title: 'High Match Gem',
          original_language: 'en',
          year: 2023,
          status: 'Released',
          release_date: '2023-06-01',
          vote_count: 2500,
          fetched_at: now,
        },
        {
          tmdb_id: 602,
          title: 'Upcoming Movie',
          original_title: 'Upcoming Movie',
          original_language: 'en',
          year: 2029,
          status: 'Planned',
          release_date: '2029-05-01',
          vote_count: 2500,
          fetched_at: now,
        },
        {
          tmdb_id: 603,
          title: 'Obscure Film',
          original_title: 'Obscure Film',
          original_language: 'en',
          year: 2023,
          status: 'Released',
          release_date: '2023-03-01',
          vote_count: 40,
          fetched_at: now,
        },
      ])
      .run()
    handle.db
      .insert(recommendations)
      .values([
        { user_id: 1, tmdb_id: 601, score: 0.92, rank: 1, reasons: ['Great match'] },
        { user_id: 1, tmdb_id: 602, score: 0.91, rank: 2, reasons: ['Upcoming'] },
        { user_id: 1, tmdb_id: 603, score: 0.9, rank: 3, reasons: ['Obscure'] },
      ])
      .run()
    handle.db
      .insert(userTitles)
      .values({ user_id: 1, tmdb_id: 502, source: 'app', rating: 3.0, reaction: 'disliked', watched: true, updated_at: now })
      .run()
    handle.db
      .insert(availability)
      .values([
        { tmdb_id: 601, region: 'IN', offers: [], link: null, checked_at: now },
        { tmdb_id: 602, region: 'IN', offers: [], link: null, checked_at: now },
        { tmdb_id: 603, region: 'IN', offers: [], link: null, checked_at: now },
      ])
      .run()
    handle.db
      .insert(libraryItems)
      .values([
        { user_id: 1, item_id: 'lib501', tmdb_id: 501, name: 'CAM Movie', year: 2024 },
        { user_id: 1, item_id: 'lib502', tmdb_id: 502, name: 'Disliked Movie', year: 2022, played: true },
      ])
      .run()

    // Acquisition Radar: missing & theatrical
    const missRes = await client.get('/api/v1/library/radar/missing?min_match=80')
    expect(missRes.status).toBe(200)
    expect((await missRes.json()).total_missing).toBe(3)

    const theatRes = await client.get('/api/v1/library/radar/theatrical?min_match=1')
    expect(theatRes.status).toBe(200)
    expect((await theatRes.json()).total_theatrical).toBe(1)

    // Auto-downloader guardrails: queues 601, skips 602 (unreleased) and 603 (below vote floor)
    await client.put('/api/v1/library/radar/auto-download', {
      enabled: true,
      min_match: 85,
      min_free_space_gb: 20,
      weekly_limit: 3,
      min_votes: 500,
      released_only: true,
    })
    const autoRun = await client.post('/api/v1/library/radar/auto-download/run')
    expect(autoRun.status).toBe(200)
    const runBody = await autoRun.json()
    expect(runBody.queued_count).toBe(1)
    expect(runBody.queued_items[0].tmdb_id).toBe(601)
    expect(runBody.skipped_unreleased).toBe(1)
    expect(runBody.skipped_votes).toBe(1)
    expect(addedMovies[0]!.minimumAvailability).toBe('released')

    // Declutter Assistant: low-quality detection + disliked + mark + upgrade + delete
    expect(isLowQualityMovie(radarrCatalog[0])[0]).toBe(true)
    const declutter = await (await client.get('/api/v1/library/declutter')).json()
    expect(declutter.total_candidates).toBe(2)
    const camItem = declutter.items.find((i: { tmdb_id: number }) => i.tmdb_id === 501)
    expect(camItem.categories).toContain('low_quality')
    const disItem = declutter.items.find((i: { tmdb_id: number }) => i.tmdb_id === 502)
    expect(disItem.categories).toContain('disliked')

    // Upgrade CAM movie & delete disliked movie
    const upg = await client.post('/api/v1/library/declutter/upgrade', { tmdb_ids: [501] })
    expect(upg.status).toBe(200)
    expect((await upg.json()).upgraded_count).toBe(1)
    expect(searchedIds).toContain(11)

    const markRes = await client.post('/api/v1/library/declutter/mark', { tmdb_id: 502, marked: true })
    expect((await markRes.json()).tmdb_ids).toEqual([502])

    const del = await client.post('/api/v1/library/declutter/delete', { tmdb_ids: [502] })
    expect(del.status).toBe(200)
    expect((await del.json()).deleted_count).toBe(1)
    expect(deletedIds).toEqual([12])
    expect((await (await client.get('/api/v1/library/declutter/marked')).json()).tmdb_ids).toEqual([])
  })

  it('runs ImportWorker and chains FeedWorker automatically on IMDb CSV upload', async () => {
    const dir = makeTempDir()
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('tmdb.test')) {
        const u = new URL(url)
        if (u.pathname.endsWith('/configuration')) return new Response(JSON.stringify({}), { status: 200 })
        if (u.pathname.includes('/find/tt0111161')) {
          return new Response(JSON.stringify({ movie_results: [{ id: 278 }] }), { status: 200 })
        }
        if (u.pathname.includes('/recommendations') || u.pathname.includes('/similar')) {
          return new Response(JSON.stringify({ results: [{ id: 279 }] }), { status: 200 })
        }
        if (u.pathname.includes('/discover/movie')) {
          return new Response(JSON.stringify({ results: [{ id: 279 }] }), { status: 200 })
        }
        if (u.pathname.includes('/watch/providers')) {
          return new Response(JSON.stringify({ results: { IN: {} } }), { status: 200 })
        }
        const m = /\/movie\/(\d+)$/.exec(u.pathname)
        if (m) {
          const id = Number(m[1])
          return new Response(
            JSON.stringify({
              id,
              title: id === 278 ? 'The Shawshank Redemption' : 'The Green Mile',
              original_title: id === 278 ? 'The Shawshank Redemption' : 'The Green Mile',
              original_language: 'en',
              release_date: id === 278 ? '1994-09-23' : '1999-12-10',
              status: 'Released',
              runtime: 142,
              genres: [{ id: 18, name: 'Drama' }],
              keywords: { keywords: [{ id: 1, name: 'prison' }] },
              credits: { cast: [], crew: [{ id: 4027, name: 'Frank Darabont', job: 'Director' }] },
              alternative_titles: { titles: [] },
              translations: { translations: [] },
              release_dates: { results: [] },
              vote_average: 8.7,
              vote_count: 25000,
              poster_path: `/${id}.jpg`,
            }),
            { status: 200 },
          )
        }
      }
      return new Response('Not Found', { status: 404 })
    }

    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      fetchFn: fakeFetch,
      startWorkers: false,
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)
    await client.post('/api/v1/setup', ADMIN)
    await client.put('/api/v1/settings/tmdb', { api_key: 'tmdb-secret-key-123456' })
    await handle.feedWorker.waitUntilIdle()

    const csv = [
      'Const,Your Rating,Date Rated,Title,Title Type,Year',
      'tt0111161,9,2024-01-10,The Shawshank Redemption,Movie,1994',
    ].join('\n')
    const form = new FormData()
    form.append('file', new File([csv], 'ratings.csv', { type: 'text/csv' }))

    const upload = await client.post('/api/v1/imports', form)
    expect(upload.status).toBe(201)
    const job = await upload.json()
    expect(job.source).toBe('imdb')

    await handle.importWorker.waitUntilIdle()
    await handle.feedWorker.waitUntilIdle()

    const jobs = await (await client.get('/api/v1/imports')).json()
    const doneJob = jobs.find((j: { id: number }) => j.id === job.id)
    expect(doneJob.status).toBe('done')
    expect(doneJob.counts.matched).toBe(1)

    const feed = await (await client.get('/api/v1/feed')).json()
    expect(feed.items.some((it: { tmdb_id: number }) => it.tmdb_id === 279)).toBe(true)
  })
})
