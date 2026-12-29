import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_CAPABILITIES,
  createEngineApp,
  createEngineRuntime,
  getEngineOpenApiDocument,
  users,
  utcnowIso,
  type EngineRuntime,
  type UserRow,
} from '../src'
import { openNodeDatabase, type NodeDatabaseHandle } from '../src/db/node'

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const FAKE_MOVIES: Record<number, Record<string, unknown>> = {
  100: {
    id: 100,
    imdb_id: 'tt3417422',
    title: 'Drishyam',
    original_title: 'ദൃശ്യം',
    original_language: 'ml',
    spoken_languages: [{ iso_639_1: 'ml' }],
    origin_country: ['IN'],
    release_date: '2013-12-19',
    status: 'Released',
    runtime: 160,
    overview: 'A family man protects his family after an unexpected crime.',
    tagline: 'Visuals can be deceptive',
    genres: [{ id: 18, name: 'Drama' }, { id: 53, name: 'Thriller' }],
    keywords: { keywords: [{ id: 1, name: 'suspense' }, { id: 2, name: 'twist ending' }] },
    credits: {
      cast: [{ id: 501, name: 'Mohanlal', profile_path: '/m.jpg' }],
      crew: [
        { id: 601, name: 'Jeethu Joseph', job: 'Director', department: 'Directing', profile_path: '/j.jpg' },
        { id: 601, name: 'Jeethu Joseph', job: 'Writer', department: 'Writing', profile_path: '/j.jpg' },
      ],
    },
    alternative_titles: { titles: [{ title: 'Drishyam' }] },
    translations: { translations: [] },
    release_dates: {
      results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'U' }] }],
    },
    vote_average: 8.2,
    vote_count: 500,
    popularity: 25.0,
    poster_path: '/drishyam.jpg',
    backdrop_path: '/drishyam_bg.jpg',
    videos: { results: [{ site: 'YouTube', type: 'Trailer', official: true, key: 'abc123' }] },
    belongs_to_collection: { id: 900, name: 'Drishyam Collection' },
  },
  101: {
    id: 101,
    imdb_id: 'tt12361178',
    title: 'Drishyam 2',
    original_title: 'ദൃശ്യം 2',
    original_language: 'ml',
    spoken_languages: [{ iso_639_1: 'ml' }],
    origin_country: ['IN'],
    release_date: '2021-02-19',
    status: 'Released',
    runtime: 152,
    overview: 'Six years later, the investigation resumes.',
    tagline: 'The Resumption',
    genres: [{ id: 18, name: 'Drama' }, { id: 53, name: 'Thriller' }],
    keywords: { keywords: [{ id: 1, name: 'suspense' }, { id: 2, name: 'twist ending' }] },
    credits: {
      cast: [{ id: 501, name: 'Mohanlal', profile_path: '/m.jpg' }],
      crew: [{ id: 601, name: 'Jeethu Joseph', job: 'Director', department: 'Directing' }],
    },
    alternative_titles: { titles: [] },
    translations: { translations: [] },
    release_dates: {
      results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'U/A 13+' }] }],
    },
    vote_average: 8.1,
    vote_count: 420,
    popularity: 22.0,
    poster_path: '/drishyam2.jpg',
    backdrop_path: '/drishyam2_bg.jpg',
    videos: { results: [] },
    belongs_to_collection: { id: 900, name: 'Drishyam Collection' },
  },
  200: {
    id: 200,
    imdb_id: 'tt4430212',
    title: 'Drishyam',
    original_title: 'दृश्यम',
    original_language: 'hi',
    spoken_languages: [{ iso_639_1: 'hi' }],
    origin_country: ['IN'],
    release_date: '2015-07-31',
    status: 'Released',
    runtime: 163,
    overview: 'Hindi remake of Drishyam.',
    tagline: '',
    genres: [{ id: 18, name: 'Drama' }, { id: 53, name: 'Thriller' }],
    keywords: { keywords: [{ id: 3, name: 'remake' }, { id: 1, name: 'suspense' }] },
    credits: {
      cast: [{ id: 502, name: 'Ajay Devgn', profile_path: '/a.jpg' }],
      crew: [{ id: 602, name: 'Nishikant Kamat', job: 'Director', department: 'Directing' }],
    },
    alternative_titles: { titles: [] },
    translations: { translations: [] },
    release_dates: {
      results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'U/A 13+' }] }],
    },
    vote_average: 7.9,
    vote_count: 350,
    popularity: 20.0,
    poster_path: '/drishyam_hi.jpg',
    backdrop_path: '',
    videos: { results: [] },
    belongs_to_collection: null,
  },
  300: {
    id: 300,
    imdb_id: 'tt0114709',
    title: 'Toy Story',
    original_title: 'Toy Story',
    original_language: 'en',
    spoken_languages: [{ iso_639_1: 'en' }],
    origin_country: ['US'],
    release_date: '1995-11-22',
    status: 'Released',
    runtime: 81,
    overview: 'Toys come to life when humans leave.',
    tagline: '',
    genres: [{ id: 16, name: 'Animation' }, { id: 10751, name: 'Family' }],
    keywords: { keywords: [{ id: 4, name: 'friendship' }, { id: 5, name: 'wholesome' }] },
    credits: {
      cast: [{ id: 503, name: 'Tom Hanks', profile_path: '/t.jpg' }],
      crew: [{ id: 603, name: 'John Lasseter', job: 'Director', department: 'Directing' }],
    },
    alternative_titles: { titles: [] },
    translations: { translations: [] },
    release_dates: {
      results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, certification: 'U' }] }],
    },
    vote_average: 8.0,
    vote_count: 18000,
    popularity: 80.0,
    poster_path: '/toystory.jpg',
    backdrop_path: '',
    videos: { results: [] },
    belongs_to_collection: null,
  },
}

function createFakeFetch(): typeof fetch {
  return async (input, init) => {
    const url = String(input)

    // TMDb endpoints
    if (url.includes('/configuration')) return jsonResp({ images: {} })
    if (url.includes('/watch/providers/regions')) {
      return jsonResp({
        results: [
          { iso_3166_1: 'IN', english_name: 'India' },
          { iso_3166_1: 'US', english_name: 'United States' },
        ],
      })
    }
    if (url.includes('/watch/providers/movie')) {
      return jsonResp({
        results: [
          { provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png', display_priority: 1 },
          { provider_id: 119, provider_name: 'Amazon Prime Video', logo_path: '/pv.png', display_priority: 2 },
        ],
      })
    }
    const watchMatch = /\/movie\/(\d+)\/watch\/providers/.exec(url)
    if (watchMatch) {
      return jsonResp({
        results: {
          IN: {
            link: `https://tmdb.org/movie/${watchMatch[1]}/watch`,
            flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png', display_priority: 1 }],
            rent: [{ provider_id: 2, provider_name: 'Apple TV', logo_path: '/atv.png', display_priority: 5 }],
          },
        },
      })
    }
    const revMatch = /\/movie\/(\d+)\/reviews/.exec(url)
    if (revMatch) {
      return jsonResp({
        results: [
          {
            id: 'r1',
            author: 'CriticOne',
            author_details: { name: 'Critic One', rating: 9 },
            content: 'Masterful tension and memorable family drama.',
            created_at: '2024-01-01T00:00:00Z',
            url: 'https://tmdb.org/review/r1',
          },
        ],
      })
    }
    const recMatch = /\/movie\/(\d+)\/recommendations/.exec(url)
    if (recMatch) {
      return jsonResp({ results: [{ id: 101 }, { id: 300 }] })
    }
    const movieMatch = /\/movie\/(\d+)(\?|$)/.exec(url)
    if (movieMatch) {
      const m = FAKE_MOVIES[Number(movieMatch[1])]
      return m ? jsonResp(m) : jsonResp({}, 404)
    }
    if (url.includes('/collection/900')) {
      return jsonResp({
        id: 900,
        name: 'Drishyam Collection',
        overview: 'Georgekutty protects his family.',
        poster_path: '/coll.jpg',
        backdrop_path: '/coll_bg.jpg',
        parts: [{ id: 100 }, { id: 101 }],
      })
    }
    if (url.includes('/discover/movie') || url.includes('/movie/now_playing')) {
      return jsonResp({ results: [{ id: 100 }, { id: 101 }, { id: 200 }, { id: 300 }], total_pages: 1 })
    }
    if (url.includes('/find/tt3417422')) {
      return jsonResp({ movie_results: [{ id: 100 }], tv_results: [] })
    }
    if (url.includes('/search/movie')) {
      return jsonResp({
        results: [
          {
            id: 100,
            title: 'Drishyam',
            original_title: 'ദൃശ്യം',
            original_language: 'ml',
            release_date: '2013-12-19',
            poster_path: '/drishyam.jpg',
            vote_count: 500,
          },
        ],
      })
    }
    if (url.includes('/search/person')) {
      return jsonResp({
        results: [
          {
            id: 501,
            name: 'Mohanlal',
            profile_path: '/m.jpg',
            known_for_department: 'Acting',
            known_for: [{ id: 100, media_type: 'movie', title: 'Drishyam', release_date: '2013-12-19', vote_count: 500 }],
          },
        ],
      })
    }
    if (url.includes('/person/501')) {
      return jsonResp({
        id: 501,
        name: 'Mohanlal',
        biography: 'Indian actor.',
        profile_path: '/m.jpg',
        known_for_department: 'Acting',
        movie_credits: {
          cast: [
            { id: 100, title: 'Drishyam', original_title: 'Drishyam', release_date: '2013-12-19', character: 'Georgekutty', vote_average: 8.2, vote_count: 500, popularity: 25 },
            { id: 101, title: 'Drishyam 2', original_title: 'Drishyam 2', release_date: '2021-02-19', character: 'Georgekutty', vote_average: 8.1, vote_count: 420, popularity: 22 },
          ],
          crew: [],
        },
      })
    }

    // Wikidata SPARQL
    if (url.includes('query.wikidata.org')) {
      return jsonResp({
        results: {
          bindings: [{ kind: { value: 'remakes' }, tmdb: { value: '200' } }],
        },
      })
    }

    // Ollama fake LLM
    if (url.includes('/api/tags')) {
      return jsonResp({
        models: [{ name: 'gemma4:latest', details: { parameter_size: '27B' } }],
      })
    }
    if (url.includes('/api/chat')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role?: string; content?: string }[]
      }
      const sys = body.messages?.[0]?.content ?? ''
      if (sys.includes('What People Say')) {
        return jsonResp({
          message: {
            content: JSON.stringify({
              consensus: 'acclaimed',
              summary: 'Widely praised for its gripping suspense and family core.',
              praised: ['Tight writing', 'Compelling lead performance'],
              criticisms: ['Unrushed opening act'],
              best_for: 'Fans of smart, grounded thrillers',
            }),
          },
        })
      }
      if (sys.includes('how well a film fits')) {
        return jsonResp({
          message: {
            content:
              '+ Smart suspense that aligns with your Malayalam favourites\n- Deliberate opening\n\n- Values: Family loyalty\n- Real story: No\n- Remake: Remade in Hindi\n- Other famous films: Memories',
          },
        })
      }
      if (sys.includes('family watchability')) {
        return jsonResp({
          message: {
            content: JSON.stringify({
              score: 8,
              recommended_age: '13+',
              summary: 'Great for families with teens.',
              sex_nudity: { level: 'none', note: 'None' },
              violence_gore: { level: 'mild', note: 'Mild tension' },
              profanity: { level: 'none', note: 'Clean' },
              substances: { level: 'mild', note: 'Brief drinking' },
              frightening: { level: 'moderate', note: 'Tense scenes' },
            }),
          },
        })
      }
      if (sys.includes('hypotheses')) {
        return jsonResp({
          message: {
            content: JSON.stringify({
              summary: 'You rated it lower than the crowd.',
              hypotheses: [
                { question: 'Did the pacing feel too slow?', kind: 'tag', tag_id: 'too_slow' },
                { question: 'Just not in the mood?', kind: 'outlier' },
              ],
            }),
          },
        })
      }
      if (sys.includes('well-read film critic')) {
        return jsonResp({
          message: {
            content: JSON.stringify({
              ratings: [{ n: 1, rating: 8.5, why: 'Matches your love for tense dramas.', moods: ['Thrilling'] }],
              new: [],
            }),
          },
        })
      }
      return jsonResp({ message: { content: 'You love tense, grounded regional thrillers.' } })
    }

    return jsonResp({ detail: `Unhandled fake URL: ${url}` }, 404)
  }
}

describe('@iwanttowatch/engine end-to-end API', () => {
  let handle: NodeDatabaseHandle
  let admin: UserRow
  let runtime: EngineRuntime
  let app: ReturnType<typeof createEngineApp>

  beforeEach(() => {
    handle = openNodeDatabase(':memory:')
    admin = handle.db
      .insert(users)
      .values({
        username: 'sinoop',
        display_name: 'Sinoop',
        password_hash: null,
        jellyfin_user_id: null,
        is_admin: true,
        region: 'IN',
        languages: ['ml', 'en'],
        subscriptions: [8],
        birth_year: 1990,
        is_child: false,
        created_at: utcnowIso(),
      })
      .returning()
      .get()!

    runtime = createEngineRuntime({
      db: handle.db,
      fetchFn: createFakeFetch(),
      sleepFn: async () => {},
      rateLimitPerSecond: 0,
      capabilities: LOCAL_CAPABILITIES,
      resolveUser: () => handle.db.select().from(users).all()[0] ?? null,
    })
    app = createEngineApp(runtime)
  })

  afterEach(() => {
    handle.close()
  })

  it('generates a valid OpenAPI 3.1 document covering core engine routes', () => {
    const doc = getEngineOpenApiDocument(app)
    expect(doc.openapi).toBe('3.1.0')
    const paths = Object.keys(doc.paths ?? {})
    expect(paths).toContain('/api/v1/feed')
    expect(paths).toContain('/api/v1/titles/{tmdb_id}')
    expect(paths).toContain('/api/v1/titles/{tmdb_id}/series')
    expect(paths).toContain('/api/v1/titles/{tmdb_id}/remakes')
    expect(paths).toContain('/api/v1/titles/{tmdb_id}/reception')
    expect(paths).toContain('/api/v1/titles/{tmdb_id}/reaction')
    expect(paths).toContain('/api/v1/ratings')
    expect(paths).toContain('/api/v1/people/{person_id}')
    expect(paths).toContain('/api/v1/together/picks')
    expect(paths).toContain('/api/v1/me/export')
  })

  it('configures TMDb & LLM, builds feed, handles reactions, details, series, remakes, reception, why & clash', async () => {
    // 1. Configure TMDb & Ollama via in-process Request (same pattern as Local mode!)
    const tmdbRes = await app.fetch(
      new Request('http://local/api/v1/settings/tmdb', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: 'fake-tmdb-key-123456' }),
      }),
    )
    expect(tmdbRes.status).toBe(200)
    expect((await tmdbRes.json()).tmdb_configured).toBe(true)

    const llmRes = await app.fetch(
      new Request('http://local/api/v1/settings/llm', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'ollama',
          ollama_url: 'http://ollama.local:11434',
          model: 'gemma4:latest',
        }),
      }),
    )
    expect(llmRes.status).toBe(200)
    expect((await llmRes.json()).llm.order).toEqual(['ollama'])

    const modelsRes = await app.request('/api/v1/settings/llm/models/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'ollama' }),
    })
    expect(modelsRes.status).toBe(200)
    expect(await modelsRes.json()).toEqual({
      models: ['gemma4:latest'],
      details: [{ id: 'gemma4:latest', tier: 'Medium' }],
    })

    // 2. Rate Drishyam (100) as disliked (to also exercise clash playground)
    const reactRes = await app.request('/api/v1/titles/100/reaction', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reaction: 'disliked',
        tags: ['weak_story'],
        note: 'Not for me',
      }),
    })
    expect(reactRes.status).toBe(200)
    const reactBody = (await reactRes.json()) as { reaction: string; tag_aspects: unknown[] }
    expect(reactBody.reaction).toBe('disliked')
    expect(reactBody.tag_aspects.length).toBeGreaterThan(10)

    // 3. Build Discover feed
    const refreshRes = await app.request('/api/v1/feed/refresh', { method: 'POST' })
    expect(refreshRes.status).toBe(202)

    const feedRes = await app.request('/api/v1/feed')
    expect(feedRes.status).toBe(200)
    const feed = (await feedRes.json()) as { status: string; total: number; items: { tmdb_id: number; match: number }[] }
    expect(feed.status).toBe('ready')
    expect(feed.total).toBeGreaterThanOrEqual(2)
    // Seen title 100 should not be in unseen discovery feed
    expect(feed.items.some((i) => i.tmdb_id === 100)).toBe(false)

    // 4. Title detail, series, remakes, reviews, reception, why, clash + hypothesis answer
    const detailRes = await app.request('/api/v1/titles/100')
    expect(detailRes.status).toBe(200)
    const detail = (await detailRes.json()) as { trailer_url: string; collection: { id: number } }
    expect(detail.trailer_url).toBe('https://www.youtube.com/watch?v=abc123')
    expect(detail.collection.id).toBe(900)

    const seriesRes = await app.request('/api/v1/titles/100/series')
    expect(seriesRes.status).toBe(200)
    const series = (await seriesRes.json()) as { parts: { tmdb_id: number; is_current: boolean }[] }
    expect(series.parts.map((p) => p.tmdb_id)).toEqual([100, 101])
    expect(series.parts[0]!.is_current).toBe(true)

    const remakesRes = await app.request('/api/v1/titles/100/remakes')
    expect(remakesRes.status).toBe(200)
    const remakes = (await remakesRes.json()) as { remakes: { tmdb_id: number }[]; suggested_by_ai: boolean }
    expect(remakes.remakes.map((r) => r.tmdb_id)).toEqual([200])
    expect(remakes.suggested_by_ai).toBe(false)

    const receptionRes = await app.request('/api/v1/titles/100/reception', { method: 'POST' })
    expect(receptionRes.status).toBe(200)
    expect((await receptionRes.json()).audience_reception.consensus).toBe('acclaimed')

    const whyRes = await app.request('/api/v1/titles/101/why', { method: 'POST' })
    expect(whyRes.status).toBe(200)
    const whyBody = (await whyRes.json()) as { explanation: string; themes_note: string }
    expect(whyBody.explanation).toContain('Malayalam')
    expect(whyBody.themes_note).toContain('Values:')

    const clashRes = await app.request('/api/v1/titles/100/clash', { method: 'POST' })
    expect(clashRes.status).toBe(200)
    const clashBody = (await clashRes.json()) as { clash_hypotheses: { id: string }[] }
    expect(clashBody.clash_hypotheses).toHaveLength(2)

    const answerRes = await app.request('/api/v1/titles/100/clash/h1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer: true }),
    })
    expect(answerRes.status).toBe(200)
    expect((await answerRes.json()).effect).toContain('Added tag')

    // 5. Verify LLM call logging worked
    const callsRes = await app.request('/api/v1/settings/llm/calls')
    expect(callsRes.status).toBe(200)
    expect((await callsRes.json()).calls.length).toBeGreaterThanOrEqual(3)
  })

  it('supports IMDb CSV import, child profiles, people, Watch Together, and full export/restore', async () => {
    await app.request('/api/v1/settings/tmdb', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'fake-tmdb-key-123456' }),
    })

    // IMDb CSV import
    const imdbCsv = 'Const,Your Rating,Date Rated,Title,Title Type,Year\ntt3417422,9,2024-01-10,Drishyam,movie,2013\n'
    const form = new FormData()
    form.append('file', new File([imdbCsv], 'ratings.csv', { type: 'text/csv' }))
    const impRes = await app.request('/api/v1/imports', { method: 'POST', body: form })
    expect(impRes.status).toBe(201)
    const job = (await impRes.json()) as { id: number; status: string; counts: { matched: number } }
    expect(job.status).toBe('done')
    expect(job.counts.matched).toBe(1)

    // Ratings & Against-the-grain
    const ratingsRes = await app.request('/api/v1/ratings')
    expect(ratingsRes.status).toBe(200)
    expect((await ratingsRes.json()).total).toBe(1)

    // People detail & favorite
    const favRes = await app.request('/api/v1/people/501/favorite', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Mohanlal', role: 'Actor' }),
    })
    expect(favRes.status).toBe(200)

    const personRes = await app.request('/api/v1/people/501')
    expect(personRes.status).toBe(200)
    const person = (await personRes.json()) as { is_favorite: boolean; filmography: unknown[] }
    expect(person.is_favorite).toBe(true)
    expect(person.filmography).toHaveLength(2)

    // Child profile
    const childRes = await app.request('/api/v1/children', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Maya', birth_year: 2016 }),
    })
    expect(childRes.status).toBe(201)
    const child = (await childRes.json()) as { id: number; max_certificate: string }
    expect(child.max_certificate).toBe('U/A 7+')

    // Build feed & check Watch Together picks (child certificate filters out U/A 13+ Drishyam 2, keeps U Toy Story!)
    await app.request('/api/v1/feed/refresh', { method: 'POST' })
    const picksRes = await app.request(`/api/v1/together/picks?user_ids=${admin.id},${child.id}`)
    expect(picksRes.status).toBe(200)
    const picks = (await picksRes.json()) as { items: { tmdb_id: number }[] }
    expect(picks.items.map((i) => i.tmdb_id)).toEqual([300])

    // Taste card & share link
    const shareRes = await app.request('/api/v1/me/share', { method: 'POST' })
    expect(shareRes.status).toBe(200)
    const { token } = (await shareRes.json()) as { token: string }
    const sharedRes = await app.request(`/api/v1/shared/${token}`)
    expect(sharedRes.status).toBe(200)
    expect((await sharedRes.json()).format).toBe('iwanttowatch-taste')

    // Full JSON export & restore roundtrip
    const expRes = await app.request('/api/v1/me/export')
    expect(expRes.status).toBe(200)
    const exported = await expRes.json()
    expect(exported.format).toBe('iwanttowatch')
    expect(exported.entries).toHaveLength(1)
    expect(exported.favorite_people).toHaveLength(1)

    const restoreForm = new FormData()
    restoreForm.append(
      'file',
      new File([JSON.stringify(exported)], 'backup.json', { type: 'application/json' }),
    )
    const restRes = await app.request('/api/v1/me/import', { method: 'POST', body: restoreForm })
    expect(restRes.status).toBe(200)
    expect(await restRes.json()).toEqual({ entries: 1, feedback: 0, skipped: 0 })

    // Capabilities check
    const capRes = await app.request('/api/v1/me/capabilities')
    expect(capRes.status).toBe(200)
    expect((await capRes.json()).multi_user).toBe(false)
  })

  it('covers streaming, catalog search, feedback, batch actions, and LLM purpose toggles', async () => {
    await app.request('/api/v1/settings/tmdb', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'fake-tmdb-key-123456' }),
    })

    // Streaming regions, providers, update prefs, availability
    const regRes = await app.request('/api/v1/streaming/regions')
    expect(regRes.status).toBe(200)
    expect((await regRes.json()).map((r: { code: string }) => r.code)).toEqual(['IN', 'US'])

    const provRes = await app.request('/api/v1/streaming/providers?region=IN')
    expect(provRes.status).toBe(200)
    expect((await provRes.json())[0].name).toBe('Netflix')

    const prefRes = await app.request('/api/v1/me/streaming', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'IN', subscriptions: [8, 119], show_rent_buy: true }),
    })
    expect(prefRes.status).toBe(200)

    const availRes = await app.request('/api/v1/availability?tmdb_ids=100,101')
    expect(availRes.status).toBe(200)
    const avail = (await availRes.json()) as { tmdb_id: number; offers: { provider_id: number }[]; other_offers: { kind: string }[] }[]
    expect(avail).toHaveLength(2)
    expect(avail[0]!.offers[0]!.provider_id).toBe(8)
    expect(avail[0]!.other_offers[0]!.kind).toBe('rent')

    // Catalog search & search-all
    const searchRes = await app.request('/api/v1/catalog/search-all?q=Drishyam')
    expect(searchRes.status).toBe(200)
    const searchBody = (await searchRes.json()) as { movies: unknown[]; people: unknown[] }
    expect(searchBody.movies.length).toBeGreaterThanOrEqual(1)
    expect(searchBody.people.length).toBeGreaterThanOrEqual(1)

    // Feedback snooze & delete + batch shortlist & batch reaction
    const fbRes = await app.request('/api/v1/titles/101/feedback', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'snoozed' }),
    })
    expect(fbRes.status).toBe(200)
    expect((await fbRes.json()).until).toBeTruthy()
    expect((await app.request('/api/v1/titles/101/feedback', { method: 'DELETE' })).status).toBe(204)

    const bSl = await app.request('/api/v1/titles/batch/shortlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tmdb_ids: [100, 101], save: true }),
    })
    expect(await bSl.json()).toEqual({ updated_count: 2, failed_count: 0, errors: [] })

    const bRx = await app.request('/api/v1/titles/batch/reaction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tmdb_ids: [100, 101], reaction: 'liked' }),
    })
    expect(await bRx.json()).toEqual({ updated_count: 2, failed_count: 0, errors: [] })

    // LLM purposes toggle & auto-analyze
    const purpRes = await app.request('/api/v1/settings/llm/purposes', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        disabled_purposes: ['moods'],
        purpose_models: { why: { provider: 'ollama', model: 'gemma4:latest' } },
      }),
    })
    expect(purpRes.status).toBe(200)
    const purpBody = await purpRes.json()
    expect(purpBody.llm.disabled_purposes).toEqual(['moods'])
    expect(purpBody.llm.purpose_models).toEqual({
      why: { provider: 'ollama', model: 'gemma4:latest' },
    })

    const autoRes = await app.request('/api/v1/settings/llm/auto-analyze', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect((await autoRes.json()).ai_auto_analyze).toBe(true)
  })
})
