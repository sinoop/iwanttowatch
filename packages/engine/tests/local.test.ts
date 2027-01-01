import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_CAPABILITIES, createLocalEngineApp } from '../src'
import { openNodeDatabase, type NodeDatabaseHandle } from '../src/db/node'

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeFakeTmdbFetch(): typeof fetch {
  const movies: Record<number, Record<string, unknown>> = {
    101: {
      id: 101,
      imdb_id: 'tt0101',
      title: 'Kumbalangi Nights',
      original_title: 'കുമ്പളങ്ങി നൈറ്റ്സ്',
      original_language: 'ml',
      spoken_languages: [{ iso_639_1: 'ml' }],
      origin_country: ['IN'],
      release_date: '2019-02-07',
      status: 'Released',
      runtime: 135,
      overview: 'Four brothers living in a fishing village.',
      genres: [{ id: 18, name: 'Drama' }],
      keywords: { keywords: [{ id: 1, name: 'family' }] },
      credits: { cast: [{ id: 1, name: 'Fahadh Faasil' }], crew: [{ id: 2, name: 'Madhu C. Narayanan', job: 'Director' }] },
      alternative_titles: { titles: [] },
      translations: { translations: [] },
      release_dates: { results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'U' }] }] },
      vote_average: 8.4,
      vote_count: 600,
      popularity: 30,
      poster_path: '/kumbalangi.jpg',
    },
    102: {
      id: 102,
      imdb_id: 'tt0102',
      title: 'Inception',
      original_title: 'Inception',
      original_language: 'en',
      spoken_languages: [{ iso_639_1: 'en' }],
      origin_country: ['US'],
      release_date: '2010-07-16',
      status: 'Released',
      runtime: 148,
      overview: 'A thief enters dreams to plant an idea.',
      genres: [{ id: 878, name: 'Science Fiction' }, { id: 53, name: 'Thriller' }],
      keywords: { keywords: [{ id: 2, name: 'dream' }] },
      credits: { cast: [{ id: 3, name: 'Leonardo DiCaprio' }], crew: [{ id: 4, name: 'Christopher Nolan', job: 'Director' }] },
      alternative_titles: { titles: [] },
      translations: { translations: [] },
      release_dates: { results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'UA' }] }] },
      vote_average: 8.4,
      vote_count: 35000,
      popularity: 95,
      poster_path: '/inception.jpg',
    },
    103: {
      id: 103,
      imdb_id: 'tt0103',
      title: 'Maheshinte Prathikaaram',
      original_title: 'മഹേഷിന്റെ പ്രതികാരം',
      original_language: 'ml',
      spoken_languages: [{ iso_639_1: 'ml' }],
      origin_country: ['IN'],
      release_date: '2016-02-05',
      status: 'Released',
      runtime: 120,
      overview: 'A small-town photographer vows revenge.',
      genres: [{ id: 35, name: 'Comedy' }, { id: 18, name: 'Drama' }],
      keywords: { keywords: [{ id: 1, name: 'family' }] },
      credits: { cast: [{ id: 1, name: 'Fahadh Faasil' }], crew: [{ id: 5, name: 'Dileesh Pothan', job: 'Director' }] },
      alternative_titles: { titles: [] },
      translations: { translations: [] },
      release_dates: { results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'U' }] }] },
      vote_average: 8.1,
      vote_count: 250,
      popularity: 20,
      poster_path: '/mahesh.jpg',
    },
  }

  return (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input.toString())
    const path = url.pathname
    if (path.endsWith('/configuration')) return jsonResp({ images: {} })
    if (path.endsWith('/discover/movie')) {
      const lang = url.searchParams.get('with_original_language')
      if (lang === 'ml') return jsonResp({ results: [movies[101], movies[103]], total_pages: 1 })
      if (lang === 'en') return jsonResp({ results: [movies[102]], total_pages: 1 })
      return jsonResp({ results: Object.values(movies), total_pages: 1 })
    }
    if (path.includes('/watch/providers/movie')) {
      return jsonResp({ results: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/netflix.png', display_priority: 1 }] })
    }
    if (path.includes('/watch/providers')) {
      return jsonResp({
        results: {
          IN: {
            link: 'https://www.themoviedb.org/movie/103/watch',
            flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/netflix.png' }],
          },
        },
      })
    }
    if (path.includes('/recommendations')) return jsonResp({ results: [movies[103]] })
    if (path.includes('/find/tt0102')) return jsonResp({ movie_results: [movies[102]] })
    const movieMatch = path.match(/\/movie\/(\d+)$/)
    if (movieMatch?.[1]) {
      const id = Number.parseInt(movieMatch[1], 10)
      if (movies[id]) return jsonResp(movies[id])
      return jsonResp({ status_message: 'Not found' }, 404)
    }
    return jsonResp({ results: [] })
  }) as typeof fetch
}

describe('createLocalEngineApp (standalone local mode)', () => {
  let handle: NodeDatabaseHandle

  beforeEach(() => {
    handle = openNodeDatabase(':memory:')
  })

  afterEach(() => {
    handle.close()
  })

  it('supports passwordless setup, capabilities, onboarding picks, reactions, feed build, child switch, imports, and export', async () => {
    const local = createLocalEngineApp({
      db: handle.db,
      fetchFn: makeFakeTmdbFetch(),
      rateLimitPerSecond: 1000,
      rescoreDebounceMs: 0,
      sleepFn: async () => {},
    })

    // 1. Setup not complete initially
    const setupBefore = await (await local.fetch('/api/v1/setup')).json()
    expect(setupBefore).toEqual({ complete: false, jellyfin_login: false })

    // 2. Passwordless local setup with TMDb key
    const setupResp = await local.fetch('/api/v1/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        display_name: 'Sinoop',
        region: 'IN',
        languages: ['ml', 'en'],
        tmdb_api_key: 'fake-tmdb-key-1234567890',
      }),
    })
    expect(setupResp.status).toBe(201)
    const me = await setupResp.json()
    expect(me.display_name).toBe('Sinoop')
    expect(me.is_admin).toBe(true)
    expect(me.languages).toEqual(['ml', 'en'])

    // 3. Capabilities reflect LOCAL_CAPABILITIES and stubs return empty without 404
    const caps = await (await local.fetch('/api/v1/me/capabilities')).json()
    expect(caps).toEqual(LOCAL_CAPABILITIES)
    expect((await local.fetch('/api/v1/me/in-progress')).status).toBe(200)
    expect((await local.fetch('/api/v1/me/rating-prompts')).status).toBe(200)
    expect((await local.fetch('/api/v1/together/vote')).status).toBe(200)
    expect((await local.fetch('/api/v1/library/declutter/marked')).status).toBe(200)
    expect((await local.fetch('/api/v1/titles/101/radarr')).status).toBe(200)

    // 4. Cold-start onboarding picks interleave chosen languages
    const onboarding = await (await local.fetch('/api/v1/onboarding/picks?limit=10')).json()
    expect(onboarding.rated_count).toBe(0)
    expect(onboarding.items.map((i: { tmdb_id: number }) => i.tmdb_id)).toEqual([101, 102, 103])

    // 5. Rate a film -> excluded from onboarding picks and triggers local feed build
    const rateResp = await local.fetch('/api/v1/titles/101/reaction', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reaction: 'loved', watched: true, tags: ['great_story'], note: '' }),
    })
    expect(rateResp.status).toBe(200)
    await local.flushBackgroundTasks()

    const onboardingAfter = await (await local.fetch('/api/v1/onboarding/picks?limit=10')).json()
    expect(onboardingAfter.rated_count).toBe(1)
    expect(onboardingAfter.items.map((i: { tmdb_id: number }) => i.tmdb_id)).not.toContain(101)

    // Refresh feed explicitly and verify local build populates items
    const refreshResp = await local.fetch('/api/v1/feed/refresh', { method: 'POST' })
    expect(refreshResp.status).toBe(202)
    await local.flushBackgroundTasks()

    const feed = await (await local.fetch('/api/v1/feed?available_only=false')).json()
    expect(feed.status).toBe('ready')
    expect(feed.items.some((i: { tmdb_id: number }) => i.tmdb_id === 103)).toBe(true)

    // 6. Child profile creation and switching in-process
    const childCreate = await local.fetch('/api/v1/children', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Kabir', birth_year: 2018 }),
    })
    expect(childCreate.status).toBe(201)
    const child = await childCreate.json()

    const switched = await (await local.fetch(`/api/v1/children/${child.id}/switch`, { method: 'POST' })).json()
    expect(switched.is_child).toBe(true)
    expect(switched.display_name).toBe('Kabir')

    const meWhileChild = await (await local.fetch('/api/v1/me')).json()
    expect(meWhileChild.is_child).toBe(true)

    const exited = await (await local.fetch('/api/v1/children/exit', { method: 'POST' })).json()
    expect(exited.is_child).toBe(false)
    expect(exited.display_name).toBe('Sinoop')

    // 7. Multipart CSV import runs in-process
    const csv = 'Const,Your Rating,Date Rated,Title,Year\ntt0102,9,2024-01-10,Inception,2010\n'
    const form = new FormData()
    form.append('file', new File([csv], 'ratings.csv', { type: 'text/csv' }))
    const importResp = await local.fetch('/api/v1/imports', { method: 'POST', body: form })
    expect(importResp.status).toBe(201)
    await local.flushBackgroundTasks()

    const jobs = await (await local.fetch('/api/v1/imports')).json()
    expect(jobs[0].status).toBe('done')
    expect(jobs[0].counts.matched).toBe(1)

    // 8. Export JSON contains both rated films
    const exported = await (await local.fetch('/api/v1/me/export')).json()
    expect(exported.entries.map((e: { tmdb_id: number }) => e.tmdb_id).sort()).toEqual([101, 102])
  })

  it('supports optional on-device LLM bridge status, activation, and deactivation', async () => {
    const { db, sqlite } = openNodeDatabase(':memory:')
    try {
      const local = createLocalEngineApp({
        db,
        rescoreDebounceMs: 0,
        onDeviceLlm: {
          isAvailable: async () => ({
            available: true,
            engine: 'Gemini Nano (AICore)',
            model: 'gemini-nano-v1',
          }),
          generate: async () => 'OK',
        },
      })

      await local.fetch('/api/v1/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: 'Alex', region: 'IN', languages: ['en'] }),
      })

      const status = await (await local.fetch('/api/v1/settings/llm/on-device/status')).json()
      expect(status).toEqual({
        available: true,
        engine: 'Gemini Nano (AICore)',
        model: 'gemini-nano-v1',
        reason: null,
      })

      const enableResp = await local.fetch('/api/v1/settings/llm', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'on_device' }),
      })
      expect(enableResp.status).toBe(200)
      const enabled = await enableResp.json()
      expect(enabled.llm.order).toEqual(['on_device'])

      const disableResp = await local.fetch('/api/v1/settings/llm/on_device', { method: 'DELETE' })
      expect(disableResp.status).toBe(200)
      const disabled = await disableResp.json()
      expect(disabled.llm.order).toEqual([])
    } finally {
      sqlite.close()
    }
  })
})
