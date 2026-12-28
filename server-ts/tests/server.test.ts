import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  availability,
  recommendations,
  setSetting,
  titles,
  userTitles,
  utcnowIso,
} from '@iwanttowatch/engine'
import { afterEach, describe, expect, it } from 'vitest'
import {
  JELLYFIN_API_KEY_SETTING,
  JELLYFIN_URL_SETTING,
  createNodeSecretCodec,
  createServerApp,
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

  async request(
    pathname: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookie) headers.set('cookie', this.cookie)
    const res = await this.handle.app.fetch(
      new Request(`http://localhost${pathname}`, { ...init, headers }),
    )
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) {
      const pair = setCookie.split(';')[0] ?? ''
      if (pair.includes('Max-Age=0') || setCookie.includes('Max-Age=0') || pair.endsWith('=')) {
        this.cookie = ''
      } else if (pair) {
        this.cookie = pair
      }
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

function makeFakeFetch(): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/Users/AuthenticateByName')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { Username?: string; Pw?: string }
      if (body.Username === 'dev' && body.Pw === 'jf-secret') {
        return new Response(
          JSON.stringify({
            AccessToken: 'tok-123',
            User: { Id: 'AABBCCDD-1122-3344-5566-778899001122', Name: 'Dev' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (body.Username === 'down') {
        throw new Error('ECONNREFUSED')
      }
      return new Response('Unauthorized', { status: 401 })
    }
    if (url.includes('/Sessions/Logout')) {
      return new Response(null, { status: 204 })
    }
    if (url.includes('/configuration')) {
      return new Response(JSON.stringify({ images: { secure_base_url: 'https://image.tmdb.org/t/p/' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/search/movie')) {
      const q = new URL(url).searchParams.get('query') ?? ''
      const results = q.toLowerCase().includes('kumbalangi')
        ? [{ id: 201, title: 'Kumbalangi Nights', original_title: 'Kumbalangi Nights', release_date: '2019-02-07' }]
        : q.toLowerCase().includes('drishyam')
          ? [{ id: 301, title: 'Drishyam', original_title: 'Drishyam', release_date: '2013-12-19' }]
          : []
      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const movieMatch = /\/movie\/(\d+)$/.exec(new URL(url).pathname)
    if (movieMatch) {
      const id = Number(movieMatch[1])
      const title = id === 201 ? 'Kumbalangi Nights' : id === 301 ? 'Drishyam' : `Movie ${id}`
      return new Response(
        JSON.stringify({
          id,
          title,
          original_title: title,
          original_language: 'ml',
          spoken_languages: [{ iso_639_1: 'ml' }],
          origin_country: ['IN'],
          release_date: '2019-02-07',
          status: 'Released',
          runtime: 135,
          overview: 'Drama',
          tagline: '',
          genres: [{ id: 18, name: 'Drama' }],
          keywords: { keywords: [] },
          credits: { cast: [], crew: [] },
          alternative_titles: { titles: [] },
          translations: { translations: [] },
          release_dates: {
            results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'U' }] }],
          },
          vote_average: 8.2,
          vote_count: 500,
          popularity: 20,
          poster_path: `/${id}.jpg`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (url.includes('/watch/providers')) {
      const match = /\/movie\/(\d+)\/watch\/providers/.exec(new URL(url).pathname)
      const id = match ? Number(match[1]) : 0
      // 301 is NOT on host's Netflix (8) — only rent
      const regionData =
        id === 301
          ? { rent: [{ provider_id: 2, provider_name: 'Apple TV', logo_path: '/a.jpg', display_priority: 1 }] }
          : {
              link: `https://tmdb.org/movie/${id}/watch`,
              flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/n.jpg', display_priority: 1 }],
            }
      return new Response(JSON.stringify({ results: { IN: regionData } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/certification/movie/list')) {
      return new Response(
        JSON.stringify({
          certifications: {
            IN: [
              { certification: 'U', order: 1 },
              { certification: 'U/A 7+', order: 2 },
              { certification: 'U/A 13+', order: 3 },
              { certification: 'A', order: 4 },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('Not Found', { status: 404 })
  }
}

const tempDirs: string[] = []
const openHandles: ServerAppHandle[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iwanttowatch-server-test-'))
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

describe('@iwanttowatch/server core shell', () => {
  it('handles first-run setup, Argon2id login, signed cookies, profile updates, and Jellyfin fallback', async () => {
    const dir = makeTempDir()
    let syncRequested = 0
    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test-secret', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      fetchFn: makeFakeFetch(),
      authHooks: { onJellyfinSyncRequested: () => { syncRequested += 1 } },
    })
    openHandles.push(handle)
    const client = new CookieClient(handle)

    expect(await (await client.get('/api/v1/setup')).json()).toEqual({
      complete: false,
      jellyfin_login: false,
    })
    expect((await client.get('/api/v1/me')).status).toBe(401)

    const created = await client.post('/api/v1/setup', ADMIN)
    expect(created.status).toBe(201)
    const createdBody = await created.json()
    expect(createdBody.is_admin).toBe(true)
    expect(createdBody.languages).toEqual(['ml', 'en'])

    expect((await (await client.get('/api/v1/me')).json()).username).toBe('riya')
    expect(await (await client.get('/api/v1/setup')).json()).toEqual({
      complete: true,
      jellyfin_login: false,
    })

    // Second setup attempt is rejected
    expect((await client.post('/api/v1/setup', { ...ADMIN, username: 'intruder' })).status).toBe(409)

    // Profile update parity
    const profRes = await client.put('/api/v1/me/profile', {
      show_continue_watching: true,
      recently_added_days: 14,
      birth_year: 1990,
    })
    expect(profRes.status).toBe(200)
    expect(await profRes.json()).toMatchObject({
      show_continue_watching: true,
      recently_added_days: 14,
      birth_year: 1990,
    })
    expect((await client.put('/api/v1/me/profile', { birth_year: 2099 })).status).toBe(422)

    // Logout & login checks
    expect((await client.post('/api/v1/auth/logout')).status).toBe(204)
    expect((await client.get('/api/v1/me')).status).toBe(401)
    expect(
      (await client.post('/api/v1/auth/login', { username: 'riya', password: 'wrong password' })).status,
    ).toBe(401)
    expect(
      (await client.post('/api/v1/auth/login', { username: 'nobody', password: 'correct horse' })).status,
    ).toBe(401)
    expect(
      (await client.post('/api/v1/auth/login', { username: 'riya', password: 'correct horse' })).status,
    ).toBe(200)

    // Tampered cookie is rejected
    const tampered = await handle.app.fetch(
      new Request('http://localhost/api/v1/me', {
        headers: { cookie: 'iwanttowatch_session=tampered.invalidsig' },
      }),
    )
    expect(tampered.status).toBe(401)

    // Jellyfin login fallback creates household user on first sign-in
    setSetting(handle.db, JELLYFIN_URL_SETTING, 'http://jf.local:8096')
    setSetting(handle.db, JELLYFIN_API_KEY_SETTING, handle.runtime.secrets.encrypt('jf-api-key'))
    expect(await (await client.get('/api/v1/setup')).json()).toEqual({
      complete: true,
      jellyfin_login: true,
    })

    const jfClient = new CookieClient(handle)
    const jfDown = await jfClient.post('/api/v1/auth/login', { username: 'down', password: 'x' })
    expect(jfDown.status).toBe(503)

    const jfOk = await jfClient.post('/api/v1/auth/login', { username: 'dev', password: 'jf-secret' })
    expect(jfOk.status).toBe(200)
    const jfMe = await jfOk.json()
    expect(jfMe).toMatchObject({ username: 'Dev', is_admin: false, region: 'IN', languages: ['ml', 'en'] })
    expect(syncRequested).toBe(1)
  })

  it('supports one-time household invites, child switching, admin settings, logs, and secret encryption', async () => {
    const dir = makeTempDir()
    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test-secret', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      fetchFn: makeFakeFetch(),
    })
    openHandles.push(handle)
    const admin = new CookieClient(handle)
    await admin.post('/api/v1/setup', ADMIN)

    // Invites lifecycle
    const invRes = await admin.post('/api/v1/invites', { name: 'Asha' })
    expect(invRes.status).toBe(201)
    const invite = (await invRes.json()) as { id: number; token: string }

    const guest = new CookieClient(handle)
    expect(await (await guest.get(`/api/v1/invites/${invite.token}`)).json()).toEqual({
      name: 'Asha',
      invited_by: 'Riya',
      jellyfin_login: false,
    })

    const account = { username: 'asha', display_name: 'Asha', password: 'asha-password' }
    expect(
      (await guest.post(`/api/v1/invites/${invite.token}/accept`, { ...account, username: 'riya' }))
        .status,
    ).toBe(409)

    const accepted = await guest.post(`/api/v1/invites/${invite.token}/accept`, account)
    expect(accepted.status).toBe(201)
    const asha = await accepted.json()
    expect(asha).toMatchObject({ username: 'asha', is_admin: false, region: 'IN', languages: ['ml', 'en'] })
    expect((await guest.post(`/api/v1/invites/${invite.token}/accept`, account)).status).toBe(404)
    expect(await (await admin.get('/api/v1/invites')).json()).toEqual([])
    expect((await guest.post('/api/v1/invites', {})).status).toBe(403)

    const revoked = (await (await admin.post('/api/v1/invites', {})).json()) as {
      id: number
      token: string
    }
    expect((await admin.delete(`/api/v1/invites/${revoked.id}`)).status).toBe(204)
    expect((await guest.get(`/api/v1/invites/${revoked.token}`)).status).toBe(404)

    // Child profile switch & exit
    const childRes = await admin.post('/api/v1/children', { name: 'Maya', birth_year: 2016 })
    expect(childRes.status).toBe(201)
    const child = (await childRes.json()) as { id: number }

    const sw = await admin.post(`/api/v1/children/${child.id}/switch`)
    expect(sw.status).toBe(200)
    expect((await sw.json()).is_child).toBe(true)
    expect((await (await admin.get('/api/v1/me')).json()).is_child).toBe(true)
    // Child still sees /children and can exit back to parent
    expect((await (await admin.get('/api/v1/children')).json()).length).toBe(1)
    const ex = await admin.post('/api/v1/children/exit')
    expect(ex.status).toBe(200)
    expect((await ex.json()).username).toBe('riya')

    // Admin settings, encryption at rest, profiling, compaction, logs
    const tmdbRes = await admin.put('/api/v1/settings/tmdb', {
      api_key: 'tmdb-secret-key-123456',
    })
    expect(tmdbRes.status).toBe(200)
    const settingsBody = await tmdbRes.json()
    expect(settingsBody.tmdb_configured).toBe(true)
    expect(settingsBody.version).toBe('0.1.1')
    expect(settingsBody.db_size_bytes).toBeGreaterThan(0)

    // Stored key is AES-256-GCM encrypted in SQLite
    const rawRow = handle.sqlite
      .prepare("SELECT value FROM app_settings WHERE key = 'tmdb_api_key'")
      .get() as { value: string }
    expect(rawRow.value.startsWith('enc:v1:')).toBe(true)
    const codec = createNodeSecretCodec('test-secret')
    expect(codec.decrypt(rawRow.value)).toBe('tmdb-secret-key-123456')
    expect(codec.decrypt('legacy-plaintext-key')).toBe('legacy-plaintext-key')

    expect(
      (await (await admin.put('/api/v1/settings/profiling', { enabled: true })).json())
        .profiling_enabled,
    ).toBe(true)
    expect(
      (await (await admin.put('/api/v1/settings/compaction', { enabled: true, retention_days: 45 })).json()),
    ).toMatchObject({ db_compact_enabled: true, db_compact_days: 45 })

    handle.logBuffer.warn('iwanttowatch.jellyfin', 'Jellyfin sync timeout')
    handle.logBuffer.error('iwanttowatch.feed', 'Feed build failed')
    const warnLogs = await (await admin.get('/api/v1/settings/logs?level=WARNING')).json()
    expect(warnLogs.total).toBeGreaterThanOrEqual(2)
    const searchLogs = await (await admin.get('/api/v1/settings/logs?search=jellyfin')).json()
    expect(searchLogs.entries.some((e: { message: string }) => e.message.includes('Jellyfin'))).toBe(true)
    expect(await (await admin.delete('/api/v1/settings/logs')).json()).toEqual({ total: 0, entries: [] })
  })

  it('runs guest voting rooms end-to-end with search, ballot additions, tallying, and rate limiting', async () => {
    const dir = makeTempDir()
    const handle = createServerApp({
      config: { dataDir: dir, secretKey: 'test-secret', staticDir: null, tmdbBaseUrl: 'http://tmdb.test/3' },
      fetchFn: makeFakeFetch(),
      voteOptions: { guestRequestsPerMinute: 20 },
    })
    openHandles.push(handle)
    const host = new CookieClient(handle)
    const guest = new CookieClient(handle)

    await host.post('/api/v1/setup', ADMIN)
    await host.put('/api/v1/settings/tmdb', { api_key: 'tmdb-secret-key-123456' })
    await host.put('/api/v1/me/streaming', { region: 'IN', subscriptions: [8], show_rent_buy: false })

    // Seed rated + candidate titles & recommendations
    const now = utcnowIso()
    handle.db
      .insert(titles)
      .values([
        {
          tmdb_id: 100,
          title: 'Premam',
          original_title: 'Premam',
          original_language: 'ml',
          year: 2015,
          genres: ['Romance', 'Drama'],
          vote_average: 8.1,
          vote_count: 600,
          fetched_at: now,
        },
        {
          tmdb_id: 101,
          title: 'Bangalore Days',
          original_title: 'Bangalore Days',
          original_language: 'ml',
          year: 2014,
          genres: ['Romance', 'Drama'],
          vote_average: 8.0,
          vote_count: 500,
          fetched_at: now,
        },
      ])
      .run()
    handle.db
      .insert(userTitles)
      .values({ user_id: 1, tmdb_id: 100, source: 'app', rating: 9, watched: true, updated_at: now })
      .run()
    handle.db
      .insert(recommendations)
      .values({ user_id: 1, tmdb_id: 101, score: 0.85, rank: 1, reasons: ['Similar mood'] })
      .run()
    handle.db
      .insert(availability)
      .values({
        tmdb_id: 101,
        region: 'IN',
        offers: [{ provider_id: 8, name: 'Netflix', logo_path: '/n.jpg', kind: 'flatrate' }],
        link: 'https://tmdb.org/movie/101/watch',
        checked_at: now,
      })
      .run()

    const started = await host.post('/api/v1/together/vote', { users: [1] })
    expect(started.status).toBe(201)
    const { token } = (await started.json()) as { token: string }
    expect((await guest.get('/api/v1/together/vote')).status).toBe(401)

    const ballot = await guest.get(`/api/v1/vote/${token}`)
    expect(ballot.status).toBe(200)
    expect((await ballot.json()).films.map((f: { tmdb_id: number }) => f.tmdb_id)).toEqual([101])

    // Unjoined guest cannot vote or add
    expect((await guest.put(`/api/v1/vote/${token}/votes/101`, { choice: 'yes' })).status).toBe(401)
    expect((await guest.post(`/api/v1/vote/${token}/films/201`)).status).toBe(401)

    const joined = await guest.post(`/api/v1/vote/${token}/join`, { name: 'Anu' })
    expect(joined.status).toBe(201)
    const { voter_token } = (await joined.json()) as { voter_token: string }
    const voterHeaders = { 'x-voter': voter_token }

    // Search & add playable film (201), reject unstreamable film (301)
    const foundPlayable = await (await guest.get(`/api/v1/vote/${token}/search?query=kumbalangi`)).json()
    expect(foundPlayable.map((r: { tmdb_id: number }) => r.tmdb_id)).toEqual([201])
    expect((await guest.post(`/api/v1/vote/${token}/films/201`, undefined, voterHeaders)).status).toBe(204)
    expect((await guest.post(`/api/v1/vote/${token}/films/301`, undefined, voterHeaders)).status).toBe(404)

    // Cast votes & check host tally
    expect(
      (await guest.put(`/api/v1/vote/${token}/votes/201`, { choice: 'yes' }, voterHeaders)).status,
    ).toBe(204)
    expect(
      (await guest.put(`/api/v1/vote/${token}/votes/101`, { choice: 'seen' }, voterHeaders)).status,
    ).toBe(204)

    const tally = await (await host.get('/api/v1/together/vote')).json()
    expect(tally.voters).toEqual(['Anu'])
    expect(tally.films[0].tmdb_id).toBe(201)
    expect(tally.films[0].tally.yes).toEqual(['Anu'])
    expect(tally.films[1].tmdb_id).toBe(101)
    expect(tally.films[1].score).toBeNull()

    // Close vote
    expect((await host.delete('/api/v1/together/vote')).status).toBe(204)
    expect((await guest.get(`/api/v1/vote/${token}`)).status).toBe(404)
    expect(await (await host.get('/api/v1/together/vote')).json()).toBeNull()
  })

  it('serves static SPA with immutable gzipped assets, blocks traversal, and exposes /healthz & OpenAPI', async () => {
    const dir = makeTempDir()
    const staticDir = path.join(dir, 'web')
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<div id=root></div>')
    const scriptBody = 'console.log(1);'.repeat(200)
    fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), scriptBody)
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside web root')

    const handle = createServerApp({
      config: { dataDir: path.join(dir, 'data'), secretKey: 'test-secret', staticDir },
    })
    openHandles.push(handle)

    const asset = await handle.app.fetch(
      new Request('http://localhost/assets/app.js', { headers: { 'accept-encoding': 'gzip' } }),
    )
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect(asset.headers.get('content-encoding')).toBe('gzip')
    expect(gunzipSync(Buffer.from(await asset.arrayBuffer())).toString('utf8')).toBe(scriptBody)

    const spa = await handle.app.fetch(new Request('http://localhost/discover/123'))
    expect(spa.status).toBe(200)
    expect(await spa.text()).toBe('<div id=root></div>')
    expect(spa.headers.get('cache-control')).toBe('no-cache')

    const traversal = await handle.app.fetch(new Request('http://localhost/%2E%2E/secret.txt'))
    expect(await traversal.text()).toBe('<div id=root></div>')

    expect((await handle.app.fetch(new Request('http://localhost/api/v1/does-not-exist'))).status).toBe(404)
    expect(
      (await handle.app.fetch(new Request('http://localhost/.well-known/oauth-authorization-server')))
        .status,
    ).toBe(404)

    const health = await handle.app.fetch(new Request('http://localhost/healthz'))
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok' })

    const doc = handle.openApiDocument()
    expect(doc.openapi).toBe('3.1.0')
    expect(Object.keys(doc.paths)).toContain('/api/v1/auth/login')
    expect(Object.keys(doc.paths)).toContain('/api/v1/invites')
    expect(Object.keys(doc.paths)).toContain('/api/v1/together/vote')
    expect(Object.keys(doc.paths)).toContain('/api/v1/settings/logs')
    expect(Object.keys(doc.paths)).toContain('/api/v1/feed')
  })
})
