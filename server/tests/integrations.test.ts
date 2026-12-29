import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  availability,
  libraryItems,
  llmCalls,
  recommendations,
  shortlist,
  titles,
  utcnowIso,
} from '@iwanttowatch/engine'
import { afterEach, describe, expect, it } from 'vitest'
import { createServerApp, type ServerAppHandle } from '../src'

const ADMIN = {
  username: 'riya',
  display_name: 'Riya Menon',
  password: 'correct horse',
  region: 'IN',
  languages: ['ml', 'en'],
}

class CookieClient {
  private cookie = ''

  constructor(private readonly handle: ServerAppHandle) {}

  async request(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookie && !headers.has('authorization')) {
      headers.set('cookie', this.cookie)
    }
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
    return this.request(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iwanttowatch-integrations-test-'))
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

describe('Milestone 5: Home Assistant integration & read-only MCP server', () => {
  it('supports all Home Assistant endpoints with session, child profile, and bearer key auth', async () => {
    const dir = makeTempDir()
    const queuedRadarr: Record<string, unknown>[] = []

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.includes('radarr.local')) {
        if (url.includes('/api/v3/system/status')) return new Response(JSON.stringify({ version: '5.0' }), { status: 200 })
        if (url.includes('/api/v3/qualityprofile')) return new Response(JSON.stringify([{ id: 1, name: 'HD-1080p' }]), { status: 200 })
        if (url.includes('/api/v3/rootfolder')) return new Response(JSON.stringify([{ id: 1, path: '/movies', freeSpace: 50 * 1024 ** 3 }]), { status: 200 })
        if (url.includes('/api/v3/movie/lookup')) {
          const tmdbId = Number(new URL(url).searchParams.get('tmdbId') ?? 0)
          return new Response(JSON.stringify({ tmdbId, title: `Movie ${tmdbId}`, titleSlug: `movie-${tmdbId}`, images: [] }), { status: 200 })
        }
        if (url.includes('/api/v3/movie') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          queuedRadarr.push(body)
          return new Response(JSON.stringify({ id: 99, ...body }), { status: 201 })
        }
        if (url.includes('/api/v3/movie') && method === 'GET') {
          const qTmdb = Number(new URL(url).searchParams.get('tmdbId') ?? 0)
          const match = queuedRadarr.find((m) => m.tmdbId === qTmdb)
          return new Response(
            JSON.stringify(match ? [{ id: 99, tmdbId: qTmdb, title: match.title, titleSlug: `movie-${qTmdb}`, hasFile: false, monitored: true, isAvailable: true }] : []),
            { status: 200 },
          )
        }
      }

      if (url.includes('ollama.local')) {
        if (url.includes('/api/tags')) {
          return new Response(JSON.stringify({ models: [{ name: 'gemma4:latest' }] }), { status: 200 })
        }
        if (url.includes('/api/chat')) {
          const reqBody = String(init?.body ?? '')
          if (reqBody.toLowerCase().includes('consensus') || reqBody.toLowerCase().includes('reception')) {
            return new Response(
              JSON.stringify({
                message: {
                  content: JSON.stringify({
                    consensus: 'acclaimed',
                    summary: 'Widely praised for its clever suspense and emotional core.',
                    loved: ['Tight screenplay', 'Mohanlal performance'],
                    criticisms: ['Slow opening act'],
                    best_for: 'Fans of clever family thrillers',
                  }),
                },
              }),
              { status: 200 },
            )
          }
          return new Response(
            JSON.stringify({
              message: {
                content: JSON.stringify({
                  picks: [{ n: 1, why: 'Gripping Malayalam thriller matching your taste.' }],
                }),
              },
            }),
            { status: 200 },
          )
        }
      }

      if (url.includes('wikidata.org')) {
        return new Response(JSON.stringify({ results: { bindings: [] } }), { status: 200 })
      }

      if (url.includes('tmdb.test')) {
        const u = new URL(url)
        if (u.pathname.endsWith('/configuration')) return new Response(JSON.stringify({}), { status: 200 })
        if (u.pathname.includes('/reviews')) return new Response(JSON.stringify({ results: [] }), { status: 200 })
        if (u.pathname.includes('/search/movie')) {
          return new Response(
            JSON.stringify({
              results: [
                { id: 301, title: 'Drishyam', release_date: '2013-12-19', poster_path: '/drishyam.jpg', overview: 'Family thriller.' },
                { id: 402, title: 'Bangalore Days', release_date: '2014-05-30', poster_path: '/bdays.jpg', overview: 'Three cousins.' },
              ],
            }),
            { status: 200 },
          )
        }
        if (u.pathname.includes('/watch/providers')) {
          return new Response(JSON.stringify({ results: { IN: {} } }), { status: 200 })
        }
        if (u.pathname.includes('/collection/700')) {
          return new Response(
            JSON.stringify({
              id: 700,
              name: 'Drishyam Collection',
              parts: [
                { id: 301, title: 'Drishyam', release_date: '2013-12-19', poster_path: '/drishyam.jpg' },
                { id: 304, title: 'Drishyam 2', release_date: '2021-02-19', poster_path: '/drishyam2.jpg' },
              ],
            }),
            { status: 200 },
          )
        }
        if (u.pathname.includes('/person/777')) {
          return new Response(
            JSON.stringify({
              id: 777,
              name: 'Mohanlal',
              known_for_department: 'Acting',
              biography: 'Indian actor.',
              birthday: '1960-05-21',
              deathday: null,
              place_of_birth: 'Elanthoor, Kerala',
              profile_path: '/mohanlal.jpg',
              movie_credits: { cast: [], crew: [] },
            }),
            { status: 200 },
          )
        }
        const m = /\/movie\/(\d+)$/.exec(u.pathname)
        if (m) {
          const id = Number(m[1])
          return new Response(
            JSON.stringify({
              id,
              title: id === 301 ? 'Drishyam' : `Film ${id}`,
              original_title: id === 301 ? 'Drishyam' : `Film ${id}`,
              original_language: 'ml',
              release_date: '2013-12-19',
              status: 'Released',
              runtime: 160,
              genres: [{ id: 18, name: 'Drama' }, { id: 53, name: 'Thriller' }],
              keywords: { keywords: [] },
              credits: { cast: [], crew: [] },
              alternative_titles: { titles: [] },
              translations: { translations: [] },
              release_dates: { results: [] },
              belongs_to_collection: id === 301 ? { id: 700, name: 'Drishyam Collection' } : null,
              vote_average: 8.3,
              vote_count: 900,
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

    // Seed films, recommendations, shortlist, Jellyfin library, availability
    const now = utcnowIso()
    handle.db.delete(recommendations).run()
    handle.db.delete(availability).run()
    handle.db.delete(titles).run()
    handle.db
      .insert(titles)
      .values([
        {
          tmdb_id: 301,
          title: 'Drishyam',
          original_title: 'Drishyam',
          original_language: 'ml',
          year: 2013,
          runtime: 160,
          genres: ['Drama', 'Thriller'],
          poster_path: '/drishyam.jpg',
          imdb_rating: 8.3,
          overview: 'A father protects his family.',
          collection_id: 700,
          collection_name: 'Drishyam Collection',
          fetched_at: now,
        },
        {
          tmdb_id: 302,
          title: 'Kumbalangi Nights',
          original_title: 'Kumbalangi Nights',
          original_language: 'ml',
          year: 2019,
          runtime: 135,
          genres: ['Drama'],
          poster_path: '/kumbalangi.jpg',
          imdb_rating: 8.5,
          fetched_at: now,
        },
        {
          tmdb_id: 303,
          title: 'Low Match Movie',
          original_title: 'Low Match Movie',
          original_language: 'en',
          year: 2020,
          imdb_rating: 5.4,
          fetched_at: now,
        },
      ])
      .run()
    handle.db
      .insert(recommendations)
      .values([
        { user_id: 1, tmdb_id: 301, score: 0.92, rank: 1, reasons: ['Great thriller'] },
        { user_id: 1, tmdb_id: 303, score: 0.55, rank: 2, reasons: [] },
      ])
      .run()
    handle.db.insert(shortlist).values({ user_id: 1, tmdb_id: 302, added_at: now }).run()
    handle.db
      .insert(libraryItems)
      .values({ user_id: 1, item_id: 'jf-301', tmdb_id: 301, name: 'Drishyam', year: 2013 })
      .run()
    handle.db
      .insert(availability)
      .values({
        tmdb_id: 302,
        region: 'IN',
        offers: [{ provider_id: 119, name: 'Amazon Prime Video', logo_path: null, kind: 'flatrate' }],
        link: null,
        checked_at: now,
      })
      .run()

    // 1. Session cookie auth + min_match filter
    const sessRes = await client.get('/api/v1/integrations/home-assistant?min_match=80')
    expect(sessRes.status).toBe(200)
    const sessData = await sessRes.json()
    expect(sessData.user).toBe('Riya Menon')
    expect(sessData.server_version).toBeTruthy()
    expect(sessData.radarr_configured).toBe(false)
    expect(sessData.high_rated_recommendations).toHaveLength(1)
    expect(sessData.high_rated_recommendations[0]).toMatchObject({
      tmdb_id: 301,
      match: 92,
      imdb_rating: 8.3,
      in_jellyfin: true,
      in_shortlist: false,
      poster_url: 'https://image.tmdb.org/t/p/w500/drishyam.jpg',
    })
    expect(sessData.shortlisted).toHaveLength(1)
    expect(sessData.shortlisted[0]).toMatchObject({
      tmdb_id: 302,
      in_shortlist: true,
      streaming_services: ['Amazon Prime Video'],
    })

    // 2. Child profile isolation
    const child = await (await client.post('/api/v1/children', { name: 'Kabir', birth_year: 2018 })).json()
    await client.post(`/api/v1/children/${child.id}/switch`)
    expect((await (await client.get('/api/v1/integrations/home-assistant')).json()).user).toBe('Kabir')
    expect((await client.get('/api/v1/integrations/home-assistant/declutter/marked')).status).toBe(200)
    expect(await (await client.get('/api/v1/integrations/home-assistant/declutter/marked')).json()).toEqual({ tmdb_ids: [] })
    expect((await client.post('/api/v1/integrations/home-assistant/titles/301/radarr')).status).toBe(403)
    expect((await client.post('/api/v1/integrations/home-assistant/declutter/mark-batch', { tmdb_ids: [301], marked: true })).status).toBe(403)
    await client.post('/api/v1/children/exit')

    // 3. Create HA key & MCP key; verify isolation and logout rejection
    const haKey = (await (await client.post('/api/v1/settings/home-assistant')).json()).key as string
    const mcpKey = (await (await client.post('/api/v1/settings/mcp')).json()).key as string
    expect(haKey.startsWith('iwtw_ha_')).toBe(true)
    expect(mcpKey.startsWith('iwtw_')).toBe(true)
    const settings = await (await client.get('/api/v1/settings')).json()
    expect(settings.home_assistant_enabled).toBe(true)
    expect(settings.mcp_enabled).toBe(true)

    // Configure Radarr & Ollama for downstream HA routes
    expect((await client.put('/api/v1/settings/radarr', { url: 'http://radarr.local:7878', api_key: 'radarr-secret' })).status).toBe(200)
    expect(
      (
        await client.put('/api/v1/settings/llm', {
          provider: 'ollama',
          ollama_url: 'http://ollama.local:11434',
          ollama_model: 'gemma4:latest',
        })
      ).status,
    ).toBe(200)

    await client.post('/api/v1/auth/logout')
    expect((await client.get('/api/v1/integrations/home-assistant')).status).toBe(401)
    expect((await client.get('/api/v1/integrations/home-assistant', { Authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await client.get('/api/v1/integrations/home-assistant', { Authorization: `Bearer ${mcpKey}` })).status).toBe(401)

    const haHeaders = { Authorization: `Bearer ${haKey}` }
    const okFeed = await client.get('/api/v1/integrations/home-assistant?username=riya', haHeaders)
    expect(okFeed.status).toBe(200)
    const okData = await okFeed.json()
    expect(okData.radarr_configured).toBe(true)
    expect(okData.llm_configured).toBe(true)

    // 4. Search, detail, remakes, series, reception, person
    const searchItems = await (await client.get('/api/v1/integrations/home-assistant/search?query=Drishyam', haHeaders)).json()
    expect(searchItems).toHaveLength(2)
    expect(searchItems[0]).toMatchObject({ tmdb_id: 301, match: 92, imdb_rating: 8.3 })
    expect(searchItems[1]).toMatchObject({ tmdb_id: 402, match: null })

    const detail = await (await client.get('/api/v1/integrations/home-assistant/titles/301', haHeaders)).json()
    expect(detail.title).toBe('Drishyam')
    expect(detail.runtime).toBe(160)

    const remakes = await (await client.get('/api/v1/integrations/home-assistant/titles/301/remakes', haHeaders)).json()
    expect(remakes.remakes).toEqual([])

    const series = await (await client.get('/api/v1/integrations/home-assistant/titles/301/series', haHeaders)).json()
    expect(series.name).toBe('Drishyam Collection')
    expect(series.parts).toHaveLength(2)

    const reception = await client.post('/api/v1/integrations/home-assistant/titles/301/reception', undefined, haHeaders)
    expect(reception.status).toBe(200)
    expect((await reception.json()).tmdb_id).toBe(301)

    const person = await (await client.get('/api/v1/integrations/home-assistant/people/777', haHeaders)).json()
    expect(person.name).toBe('Mohanlal')

    // 5. Ask AI (while 301 and 303 are both in recommendations)
    const askRes = await client.post(
      '/api/v1/integrations/home-assistant/ask',
      { text: 'gripping thriller' },
      haHeaders,
    )
    expect(askRes.status).toBe(200)
    const askBody = await askRes.json()
    expect(askBody.considered).toBe(2)
    expect(askBody.picks).toHaveLength(1)
    expect(askBody.picks[0]).toMatchObject({
      tmdb_id: 301,
      title: 'Drishyam',
      why: 'Gripping Malayalam thriller matching your taste.',
    })

    // 6. Shortlist add/remove, Radarr status/request, reaction put/delete
    expect((await client.put('/api/v1/integrations/home-assistant/titles/301/shortlist', undefined, haHeaders)).status).toBe(204)
    expect((await client.delete('/api/v1/integrations/home-assistant/titles/301/shortlist', haHeaders)).status).toBe(204)

    const radBefore = await (await client.get('/api/v1/integrations/home-assistant/titles/301/radarr', haHeaders)).json()
    expect(radBefore.status).toBe('not_added')
    const radAfter = await (await client.post('/api/v1/integrations/home-assistant/titles/301/radarr', undefined, haHeaders)).json()
    expect(radAfter.monitored).toBe(true)

    const rxSet = await client.put(
      '/api/v1/integrations/home-assistant/titles/301/reaction',
      { reaction: 'loved', watched: true, tags: [] },
      haHeaders,
    )
    expect(rxSet.status).toBe(200)
    expect((await rxSet.json()).reaction).toBe('loved')
    expect((await client.delete('/api/v1/integrations/home-assistant/titles/301/reaction', haHeaders)).status).toBe(204)

    // 7. Batch actions: reaction, shortlist, declutter mark, radarr
    const bRx = await client.post(
      '/api/v1/integrations/home-assistant/titles/batch/reaction',
      { tmdb_ids: [302, 303], reaction: 'okay' },
      haHeaders,
    )
    expect(bRx.status).toBe(200)
    expect(await bRx.json()).toEqual({ updated_count: 2, failed_count: 0, errors: [] })

    const bSl = await client.post(
      '/api/v1/integrations/home-assistant/titles/batch/shortlist',
      { tmdb_ids: [302, 303], save: true, scope: 'user' },
      haHeaders,
    )
    expect(bSl.status).toBe(200)
    expect(await bSl.json()).toEqual({ updated_count: 2, failed_count: 0, errors: [] })

    const bMark = await client.post(
      '/api/v1/integrations/home-assistant/declutter/mark-batch',
      { tmdb_ids: [302, 303], marked: true },
      haHeaders,
    )
    expect(bMark.status).toBe(200)
    expect(await bMark.json()).toEqual({ tmdb_ids: [302, 303] })
    expect(await (await client.get('/api/v1/integrations/home-assistant/declutter/marked', haHeaders)).json()).toEqual({
      tmdb_ids: [302, 303],
    })

    const bRad = await client.post(
      '/api/v1/integrations/home-assistant/titles/batch/radarr',
      { tmdb_ids: [302, 303] },
      haHeaders,
    )
    expect(bRad.status).toBe(200)
    expect(await bRad.json()).toEqual({ queued_count: 2, failed_count: 0, errors: [] })

    // 8. Removing HA key revokes access
    await client.post('/api/v1/auth/login', { username: ADMIN.username, password: ADMIN.password })
    const delHa = await client.delete('/api/v1/settings/home-assistant')
    expect(delHa.status).toBe(200)
    expect((await delHa.json()).home_assistant_enabled).toBe(false)
    await client.post('/api/v1/auth/logout')
    expect((await client.get('/api/v1/integrations/home-assistant', haHeaders)).status).toBe(401)
  })

  it('serves the read-only debugging MCP protocol over Streamable HTTP at /mcp', async () => {
    const dir = makeTempDir()
    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      startWorkers: false,
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)
    await client.post('/api/v1/setup', ADMIN)

    // Seed catalogue, user subscriptions, Jellyfin library, availability, recommendations, LLM log
    const now = utcnowIso()
    handle.db
      .insert(titles)
      .values([
        {
          tmdb_id: 101,
          title: 'Premam',
          original_title: 'Premam',
          original_language: 'ml',
          year: 2015,
          genres: ['Romance', 'Drama'],
          keywords: ['coming of age'],
          directors: [{ id: 1, name: 'Alphonse Puthren' }],
          vote_average: 8.2,
          vote_count: 600,
          imdb_rating: 8.3,
          imdb_votes: 25000,
          fetched_at: now,
        },
        {
          tmdb_id: 201,
          title: 'Kumbalangi Nights',
          original_title: 'Kumbalangi Nights',
          original_language: 'ml',
          year: 2019,
          genres: ['Drama'],
          vote_count: 450,
          fetched_at: now,
        },
        {
          tmdb_id: 301,
          title: 'Drishyam Remake',
          original_title: 'Drishyam Remake',
          original_language: 'hi',
          year: 2015,
          genres: ['Thriller'],
          vote_count: 300,
          fetched_at: now,
        },
        {
          tmdb_id: 302,
          title: 'Drishyam',
          original_title: 'Drishyam',
          original_language: 'ml',
          year: 2013,
          genres: ['Thriller'],
          vote_count: 800,
          fetched_at: now,
        },
      ])
      .run()
    await client.put('/api/v1/titles/101/reaction', { reaction: 'loved' })
    await client.put('/api/v1/me/streaming', { region: 'IN', subscriptions: [8] })
    handle.db
      .insert(libraryItems)
      .values({ user_id: 1, item_id: 'b'.repeat(32), tmdb_id: 302, name: 'Drishyam', year: 2013 })
      .run()
    handle.db
      .insert(availability)
      .values([
        {
          tmdb_id: 201,
          region: 'IN',
          offers: [{ provider_id: 8, name: 'Netflix', logo_path: null, kind: 'flatrate' }],
          link: null,
          checked_at: now,
        },
        {
          tmdb_id: 301,
          region: 'IN',
          offers: [
            { provider_id: 119, name: 'Amazon Prime Video', logo_path: null, kind: 'flatrate' },
            { provider_id: 2336, name: 'JioHotstar', logo_path: null, kind: 'flatrate' },
            { provider_id: 2, name: 'Apple TV', logo_path: null, kind: 'rent' },
          ],
          link: null,
          checked_at: now,
        },
      ])
      .run()
    handle.db
      .insert(recommendations)
      .values([
        { user_id: 1, tmdb_id: 201, score: 0.91, rank: 0, reasons: ['Like Premam'] },
        { user_id: 1, tmdb_id: 302, score: 0.88, rank: 1, reasons: ['In your library'] },
        { user_id: 1, tmdb_id: 301, score: 0.84, rank: 2, reasons: ['Thriller'] },
      ])
      .run()
    handle.db
      .insert(llmCalls)
      .values({
        purpose: 'why',
        provider: 'ollama',
        model: 'gemma4:latest',
        user_id: 1,
        system: 'sys prompt',
        prompt: 'user prompt',
        reply: 'Great match because of family drama.',
        error: null,
        duration_ms: 420,
        created_at: now,
      })
      .run()

    // Unauthenticated rejected; GET/DELETE return 405 Allow: POST
    const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }
    const unauth = await client.post('/mcp', hello)
    expect(unauth.status).toBe(401)
    expect(unauth.headers.get('www-authenticate')).toBe('Bearer')

    const getMcp = await client.get('/mcp')
    expect(getMcp.status).toBe(405)
    expect(getMcp.headers.get('allow')).toBe('POST')
    expect((await client.delete('/mcp')).status).toBe(405)

    // Create MCP key
    const key = (await (await client.post('/api/v1/settings/mcp')).json()).key as string
    const auth = { Authorization: `Bearer ${key}` }

    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const res = await client.post('/mcp', { jsonrpc: '2.0', id: 1, method, params }, auth)
      expect(res.status).toBe(200)
      return (await res.json()).result
    }
    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await rpc('tools/call', { name, arguments: args })
      expect(res.isError).toBeFalsy()
      return JSON.parse(res.content[0].text)
    }

    const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
    expect(init.protocolVersion).toBe('2025-06-18')
    expect(init.capabilities.tools.listChanged).toBe(false)
    expect(init.serverInfo.name).toBe('iwanttowatch')

    expect(await rpc('ping')).toEqual({})
    expect((await client.post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, auth)).status).toBe(202)

    const tools = (await rpc('tools/list')).tools as { name: string; annotations: { readOnlyHint: boolean } }[]
    expect(tools.map((t) => t.name)).toEqual([
      'server_status',
      'list_users',
      'feed',
      'explain_title',
      'find_title',
      'llm_calls',
      'llm_call',
    ])
    expect(tools.every((t) => t.annotations.readOnlyHint)).toBe(true)

    // server_status & list_users
    const status = await callTool('server_status')
    expect(status.counts.users).toBe(1)
    expect(status.counts.titles).toBe(4)

    const usersList = await callTool('list_users')
    expect(usersList).toHaveLength(1)
    expect(usersList[0]).toMatchObject({ username: 'riya', rated_films: 1, seen_films: 1 })

    // feed (shown vs include_hidden)
    const shown = await callTool('feed', { user: 'Riya Menon' })
    expect(shown.items.map((i: { tmdb_id: number }) => i.tmdb_id)).toEqual([201, 302])
    const everything = await callTool('feed', { user: 'riya', include_hidden: true })
    const hiddenById = Object.fromEntries(
      everything.items.map((i: { tmdb_id: number; hidden_because?: string[] }) => [
        i.tmdb_id,
        i.hidden_because,
      ]),
    )
    expect(hiddenById[201]).toBeUndefined()
    expect(hiddenById[301]).toEqual(['not on Jellyfin or a subscribed service'])

    // explain_title
    const loved = await callTool('explain_title', { user: '1', tmdb_id: 101 })
    expect(loved.verdict).toMatch(/^Not in the stored feed/)
    expect(loved.user_sources).toHaveLength(1)
    expect(loved.user_sources[0]).toMatchObject({ source: 'app', reaction: 'loved' })

    const remake = await callTool('explain_title', { user: 'riya', tmdb_id: 301 })
    expect(remake.verdict).toContain('hidden: not on Jellyfin')
    expect(remake.availability.offers).toEqual([
      'Amazon Prime Video (flatrate)',
      'JioHotstar (flatrate)',
      'Apple TV (rent)',
    ])

    // find_title
    const found = await callTool('find_title', { query: 'drishyam' })
    expect(found.map((f: { tmdb_id: number }) => f.tmdb_id)).toEqual([302, 301])

    // llm_calls & llm_call
    const calls = await callTool('llm_calls', { purpose: 'why' })
    expect(calls.last_hour).toBe(1)
    expect(calls.calls).toHaveLength(1)
    const singleCall = await callTool('llm_call', { id: calls.calls[0].id })
    expect(singleCall.system).toBe('sys prompt')
    expect(singleCall.reply).toBe('Great match because of family drama.')

    // ToolError on unknown user
    const missing = await rpc('tools/call', { name: 'feed', arguments: { user: 'nobody' } })
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toContain('Users: riya')

    // Key rotation & revocation
    const newer = (await (await client.post('/api/v1/settings/mcp')).json()).key as string
    expect((await client.post('/mcp', hello, auth)).status).toBe(401)
    expect((await client.post('/mcp', hello, { Authorization: `Bearer ${newer}` })).status).toBe(200)
    await client.delete('/api/v1/settings/mcp')
    expect((await client.post('/mcp', hello, { Authorization: `Bearer ${newer}` })).status).toBe(401)
  })
})
