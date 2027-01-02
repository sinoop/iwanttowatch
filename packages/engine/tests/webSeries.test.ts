import {
  allowedCertificates,
  allowedFor,
  classifyItemType,
  extractTvTitleFields,
  isScriptedWebSeries,
  normalizeTvGenres,
  parseExport,
  titleContextLines,
} from '@iwanttowatch/core'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_CAPABILITIES,
  buildScopedFeed,
  createEngineApp,
  createEngineRuntime,
  createImportJob,
  explainTitle,
  libraryItems,
  runImportJob,
  setSetting,
  titles,
  userTitles,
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

const SHARED_ID = 500

const FAKE_MOVIE = {
  id: SHARED_ID,
  imdb_id: 'tt0000500',
  title: 'Reservoir Movie',
  original_title: 'Reservoir Movie',
  original_language: 'en',
  spoken_languages: [{ iso_639_1: 'en' }],
  origin_country: ['US'],
  release_date: '1992-09-02',
  status: 'Released',
  runtime: 99,
  overview: 'A classic crime film.',
  tagline: '',
  genres: [{ id: 80, name: 'Crime' }, { id: 53, name: 'Thriller' }],
  keywords: { keywords: [] },
  credits: {
    cast: [{ id: 901, name: 'Lead Actor', profile_path: null }],
    crew: [{ id: 902, name: 'Film Director', job: 'Director', department: 'Directing' }],
  },
  alternative_titles: { titles: [] },
  translations: { translations: [] },
  release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ type: 3, certification: 'R' }] }] },
  vote_average: 8.1,
  vote_count: 1200,
  popularity: 30,
  poster_path: '/movie500.jpg',
  backdrop_path: '/movie500_bg.jpg',
  videos: { results: [] },
}

const FAKE_TV_SERIES: Record<number, Record<string, unknown>> = {
  [SHARED_ID]: {
    id: SHARED_ID,
    name: 'Kerala Crime Files',
    original_name: 'കേരള ക്രൈം ഫയൽസ്',
    original_language: 'ml',
    spoken_languages: [{ iso_639_1: 'ml' }],
    origin_country: ['IN'],
    first_air_date: '2023-06-23',
    last_air_date: '2025-06-20',
    in_production: true,
    status: 'Returning Series',
    type: 'Scripted',
    episode_run_time: [35],
    number_of_seasons: 2,
    number_of_episodes: 12,
    networks: [{ id: 1, name: 'JioHotstar' }],
    created_by: [{ id: 701, name: 'Ahammed Khabeer', profile_path: '/ak.jpg' }],
    overview: 'A police investigation into a murder at a suburban lodge in Kochi.',
    tagline: 'Every clue counts',
    genres: [{ id: 80, name: 'Crime' }, { id: 18, name: 'Drama' }],
    keywords: { results: [{ id: 10, name: 'police investigation' }] },
    external_ids: { imdb_id: 'tt27912345', tvdb_id: 435001 },
    content_ratings: { results: [{ iso_3166_1: 'IN', rating: '16+' }, { iso_3166_1: 'US', rating: 'TV-MA' }] },
    aggregate_credits: {
      cast: [{ id: 801, name: 'Aju Varghese', profile_path: '/aju.jpg', total_episode_count: 12 }],
      crew: [{ id: 701, name: 'Ahammed Khabeer', department: 'Directing', jobs: [{ job: 'Director' }] }],
    },
    alternative_titles: { results: [] },
    translations: { translations: [] },
    vote_average: 7.9,
    vote_count: 180,
    popularity: 42,
    poster_path: '/kcf.jpg',
    backdrop_path: '/kcf_bg.jpg',
    videos: { results: [] },
  },
  501: {
    id: 501,
    name: 'Daily Reality Show',
    original_name: 'Daily Reality Show',
    original_language: 'en',
    origin_country: ['US'],
    first_air_date: '2022-01-10',
    status: 'Returning Series',
    type: 'Reality',
    episode_run_time: [45],
    number_of_seasons: 4,
    number_of_episodes: 80,
    networks: [{ id: 2, name: 'Network' }],
    created_by: [],
    overview: 'Unscripted reality competition.',
    tagline: '',
    genres: [{ id: 10764, name: 'Reality' }],
    keywords: { results: [] },
    external_ids: {},
    content_ratings: { results: [] },
    aggregate_credits: { cast: [], crew: [] },
    alternative_titles: { results: [] },
    translations: { translations: [] },
    vote_average: 5.5,
    vote_count: 200,
    popularity: 50,
    poster_path: '/reality.jpg',
    backdrop_path: null,
    videos: { results: [] },
  },
  502: {
    id: 502,
    name: 'Planet Earth Mini',
    original_name: 'Planet Earth Mini',
    original_language: 'en',
    origin_country: ['GB'],
    first_air_date: '2024-03-01',
    status: 'Ended',
    type: 'Documentary',
    episode_run_time: [50],
    number_of_seasons: 1,
    number_of_episodes: 6,
    networks: [{ id: 3, name: 'BBC' }],
    created_by: [],
    overview: 'A nature docuseries.',
    tagline: '',
    genres: [{ id: 99, name: 'Documentary' }],
    keywords: { results: [] },
    external_ids: { tvdb_id: 435002 },
    content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-G' }] },
    aggregate_credits: { cast: [], crew: [] },
    alternative_titles: { results: [] },
    translations: { translations: [] },
    vote_average: 8.6,
    vote_count: 350,
    popularity: 35,
    poster_path: '/doc.jpg',
    backdrop_path: null,
    videos: { results: [] },
  },
}

function makeFakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const path = url.pathname

    if (path === '/3/discover/tv') {
      const withGenres = url.searchParams.get('with_genres')
      if (withGenres === '99') {
        return jsonResp({ results: [FAKE_TV_SERIES[502]] })
      }
      return jsonResp({ results: [FAKE_TV_SERIES[SHARED_ID], FAKE_TV_SERIES[501]] })
    }
    if (path === '/3/discover/movie') {
      return jsonResp({ results: [] })
    }
    if (path === `/3/movie/${SHARED_ID}`) {
      return jsonResp(FAKE_MOVIE)
    }
    if (path === `/3/movie/${SHARED_ID}/watch/providers`) {
      return jsonResp({ results: { IN: { flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' }] } } })
    }
    const tvMatch = /^\/3\/tv\/(\d+)$/.exec(path)
    if (tvMatch) {
      const show = FAKE_TV_SERIES[Number(tvMatch[1])]
      return show ? jsonResp(show) : jsonResp({ status_message: 'Not found' }, 404)
    }
    const tvProvMatch = /^\/3\/tv\/(\d+)\/watch\/providers$/.exec(path)
    if (tvProvMatch) {
      return jsonResp({
        results: {
          IN: {
            flatrate: [{ provider_id: 122, provider_name: 'Hotstar', logo_path: '/hs.png' }],
          },
        },
      })
    }
    if (path === '/3/find/tt27912345') {
      return jsonResp({ movie_results: [], tv_results: [{ id: SHARED_ID }] })
    }
    if (path === '/3/search/movie') {
      return jsonResp({ results: [FAKE_MOVIE] })
    }
    if (path === '/3/search/tv') {
      return jsonResp({ results: [FAKE_TV_SERIES[SHARED_ID]] })
    }
    if (path === '/3/person/801') {
      return jsonResp({
        id: 801,
        name: 'Aju Varghese',
        known_for_department: 'Acting',
        biography: 'Indian actor.',
        profile_path: '/aju.jpg',
        combined_credits: {
          cast: [
            {
              id: SHARED_ID,
              media_type: 'tv',
              name: 'Kerala Crime Files',
              first_air_date: '2023-06-23',
              genre_ids: [80, 18],
              poster_path: '/kcf.jpg',
              vote_count: 180,
              vote_average: 7.9,
              character: 'SI Manoj',
            },
            {
              id: 999,
              media_type: 'tv',
              name: 'Late Night Talk Show',
              first_air_date: '2024-01-01',
              genre_ids: [10767],
              poster_path: null,
              vote_count: 50,
              vote_average: 6.0,
              character: 'Self',
            },
            {
              id: SHARED_ID,
              media_type: 'movie',
              title: 'Reservoir Movie',
              release_date: '1992-09-02',
              genre_ids: [80, 53],
              poster_path: '/movie500.jpg',
              vote_count: 1200,
              vote_average: 8.1,
              character: 'Lead',
            },
          ],
          crew: [],
        },
      })
    }
    return jsonResp({ results: [] })
  }) as typeof fetch
}

describe('Phase 2 Web Series core helpers', () => {
  it('maps TMDb TV genres to canonical film genres and filters non-scripted shows', () => {
    expect(normalizeTvGenres(['Action & Adventure', 'Sci-Fi & Fantasy', 'Kids', 'Drama'])).toEqual([
      'Action',
      'Adventure',
      'Science Fiction',
      'Fantasy',
      'Family',
      'Drama',
    ])
    expect(isScriptedWebSeries({ tv_type: 'Scripted', genres: ['Crime', 'Drama'] })).toBe(true)
    expect(isScriptedWebSeries({ tv_type: 'Miniseries', genres: ['Thriller'] })).toBe(true)
    expect(isScriptedWebSeries({ tv_type: 'Reality', genres: ['Reality'] })).toBe(false)
    expect(isScriptedWebSeries({ tv_type: 'Talk Show', genres: ['Talk'] })).toBe(false)
    expect(isScriptedWebSeries({ tv_type: 'Scripted', genres: ['Soap', 'Drama'] })).toBe(false)
  })

  it('classifies item badge types for movies, web series, documentaries, docuseries, stand-up, and concerts', () => {
    expect(classifyItemType({ media_type: 'movie', genres: ['Drama'], keywords: [] })).toBe('movie')
    expect(classifyItemType({ media_type: 'tv', genres: ['Crime', 'Drama'], keywords: [] })).toBe('web_series')
    expect(classifyItemType({ media_type: 'movie', genres: ['Documentary'], keywords: [] })).toBe('documentary')
    expect(classifyItemType({ media_type: 'tv', genres: ['Documentary'], keywords: [] })).toBe('docuseries')
    expect(classifyItemType({ media_type: 'movie', genres: ['Comedy'], keywords: ['stand-up comedy'] })).toBe('standup')
    expect(classifyItemType({ media_type: 'movie', genres: ['Music'], keywords: ['concert film'] })).toBe('concert')
  })

  it('extracts TV title fields and formats series-aware AI context lines', () => {
    const fields = extractTvTitleFields(FAKE_TV_SERIES[SHARED_ID]!)
    expect(fields.title).toBe('Kerala Crime Files')
    expect(fields.tvdb_id).toBe(435001)
    expect(fields.number_of_seasons).toBe(2)
    expect(fields.number_of_episodes).toBe(12)
    expect(fields.networks).toEqual(['JioHotstar'])
    expect(fields.creators).toEqual([{ id: 701, name: 'Ahammed Khabeer', profile_path: '/ak.jpg' }])
    expect(fields.certifications).toEqual({ IN: '16+', US: 'TV-MA' })

    const lines = titleContextLines({
      media_type: 'tv',
      tmdb_id: SHARED_ID,
      title: fields.title,
      original_title: fields.original_title,
      original_language: fields.original_language,
      year: fields.year,
      genres: fields.genres,
      keywords: fields.keywords,
      directors: fields.directors,
      writers: fields.writers,
      cast: fields.cast,
      certifications: fields.certifications,
      tagline: fields.tagline,
      overview: fields.overview,
      number_of_seasons: fields.number_of_seasons,
      number_of_episodes: fields.number_of_episodes,
      networks: fields.networks,
      creators: fields.creators,
    })
    expect(lines.some((l) => l.includes('Type: Web Series, 2 seasons, 12 episodes'))).toBe(true)
    expect(lines.some((l) => l.includes('Network: JioHotstar'))).toBe(true)
    expect(lines.some((l) => l.includes('Created by: Ahammed Khabeer'))).toBe(true)
  })

  it('evaluates TV certificates against child age limits', () => {
    expect(allowedFor({ certifications: { US: 'TV-G' } }, 'US', allowedCertificates('US', 'PG'))).toBe(true)
    expect(allowedFor({ certifications: { US: 'TV-MA' } }, 'US', allowedCertificates('US', 'PG-13'))).toBe(false)
    expect(allowedFor({ certifications: { IN: '7+' } }, 'IN', allowedCertificates('IN', 'U/A 13+'))).toBe(true)
    expect(allowedFor({ certifications: { IN: '18+' } }, 'IN', allowedCertificates('IN', 'U/A 13+'))).toBe(false)
  })
})

describe('Phase 2 Web Series engine routes', () => {
  let handle: NodeDatabaseHandle
  let runtime: EngineRuntime
  let app: ReturnType<typeof createEngineApp>
  let user: UserRow

  beforeEach(() => {
    handle = openNodeDatabase(':memory:')
    const now = utcnowIso()
    user = handle.db
      .insert(users)
      .values({
        username: 'sinoop',
        display_name: 'Sinoop',
        region: 'IN',
        languages: ['ml', 'en'],
        subscriptions: [8, 122],
        is_admin: true,
        created_at: now,
      })
      .returning()
      .get()
    setSetting(handle.db, 'tmdb_api_key', 'test-key')
    runtime = createEngineRuntime({
      db: handle.db,
      fetchFn: makeFakeFetch(),
      capabilities: LOCAL_CAPABILITIES,
      resolveUser: () => user,
    })
    app = createEngineApp(runtime)
  })

  afterEach(() => {
    handle.close()
  })

  it('builds a scripted series feed excluding reality shows and keeps movie/tv state separate for the same tmdb_id', async () => {
    await buildScopedFeed(runtime, user, 'series')

    const feedRes = await app.request('/api/v1/feed?content_type=series&available_only=false')
    expect(feedRes.status).toBe(200)
    const feedJson = (await feedRes.json()) as {
      items: Array<{ tmdb_id: number; media_type: string; item_type: string; number_of_seasons: number | null; title: string }>
    }
    expect(feedJson.items).toHaveLength(1)
    expect(feedJson.items[0]).toMatchObject({
      tmdb_id: SHARED_ID,
      media_type: 'tv',
      item_type: 'web_series',
      number_of_seasons: 2,
      title: 'Kerala Crime Files',
    })

    // Movie and TV detail with the same tmdb_id coexist cleanly
    const tvDetailRes = await app.request(`/api/v1/titles/${SHARED_ID}?media_type=tv`)
    expect(tvDetailRes.status).toBe(200)
    const tvDetail = (await tvDetailRes.json()) as {
      media_type: string
      item_type: string
      title: string
      tvdb_id: number
      networks: string[]
      creators: Array<{ name: string }>
    }
    expect(tvDetail.media_type).toBe('tv')
    expect(tvDetail.item_type).toBe('web_series')
    expect(tvDetail.title).toBe('Kerala Crime Files')
    expect(tvDetail.tvdb_id).toBe(435001)
    expect(tvDetail.networks).toEqual(['JioHotstar'])
    expect(tvDetail.creators[0]?.name).toBe('Ahammed Khabeer')

    const movieDetailRes = await app.request(`/api/v1/titles/${SHARED_ID}?media_type=movie`)
    expect(movieDetailRes.status).toBe(200)
    const movieDetail = (await movieDetailRes.json()) as { media_type: string; item_type: string; title: string }
    expect(movieDetail.media_type).toBe('movie')
    expect(movieDetail.item_type).toBe('movie')
    expect(movieDetail.title).toBe('Reservoir Movie')

    // Rating and shortlisting the TV series does not affect the movie with the same tmdb_id
    const rateTv = await app.request(`/api/v1/titles/${SHARED_ID}/reaction?media_type=tv`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reaction: 'loved', watched: true, tags: [], note: 'Great thriller' }),
    })
    expect(rateTv.status).toBe(200)

    const movieReact = await app.request(`/api/v1/titles/${SHARED_ID}/reaction?media_type=movie`)
    expect(((await movieReact.json()) as { reaction: string | null }).reaction).toBeNull()

    const tvReact = await app.request(`/api/v1/titles/${SHARED_ID}/reaction?media_type=tv`)
    expect(((await tvReact.json()) as { reaction: string | null }).reaction).toBe('loved')

    const shortlistTv = await app.request(`/api/v1/titles/${SHARED_ID}/shortlist?media_type=tv`, { method: 'PUT' })
    expect(shortlistTv.status).toBe(204)
    const movieAfterShortlist = (await (await app.request(`/api/v1/titles/${SHARED_ID}?media_type=movie`)).json()) as {
      shortlisted: boolean
    }
    const tvAfterShortlist = (await (await app.request(`/api/v1/titles/${SHARED_ID}?media_type=tv`)).json()) as {
      shortlisted: boolean
    }
    expect(movieAfterShortlist.shortlisted).toBe(false)
    expect(tvAfterShortlist.shortlisted).toBe(true)

    // Person filmography includes both movie and scripted TV credits, excluding talk shows
    const personRes = await app.request('/api/v1/people/801')
    expect(personRes.status).toBe(200)
    const person = (await personRes.json()) as {
      filmography: Array<{ tmdb_id: number; media_type: string; item_type: string; title: string }>
    }
    expect(person.filmography.map((c) => `${c.media_type}:${c.tmdb_id}`).sort()).toEqual([
      `movie:${SHARED_ID}`,
      `tv:${SHARED_ID}`,
    ])

    // Multi-select content_type merges selected scopes cleanly
    const multiRes = await app.request('/api/v1/feed?content_type=series,documentaries&available_only=false')
    expect(multiRes.status).toBe(200)
    const multiJson = (await multiRes.json()) as {
      items: Array<{ tmdb_id: number; item_type: string }>
    }
    expect(multiJson.items.map((i) => `${i.item_type}:${i.tmdb_id}`).sort()).toEqual([
      'docuseries:502',
      `web_series:${SHARED_ID}`,
    ])
  })

  it('imports IMDb tvSeries and aggregated Netflix series rows as media_type=tv while skipping tvEpisode', async () => {
    const imdbCsv = [
      'Const,Your Rating,Date Rated,Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors',
      'tt27912345,9,2025-07-01,Kerala Crime Files,https://imdb.com/title/tt27912345/,tvSeries,7.9,35,2023,Crime,180,2023-06-23,',
      'tt99999999,8,2025-07-01,Episode 1,https://imdb.com/title/tt99999999/,tvEpisode,8.0,35,2023,Crime,10,2023-06-23,',
    ].join('\n')

    const parsedImdb = parseExport('ratings.csv', new TextEncoder().encode(imdbCsv))
    const imdbJob = createImportJob(handle.db, user.id, parsedImdb.source, 'ratings.csv', parsedImdb.rows)
    await runImportJob(runtime, imdbJob.id)

    const tvRating = handle.db
      .select()
      .from(userTitles)
      .where(and(eq(userTitles.user_id, user.id), eq(userTitles.media_type, 'tv'), eq(userTitles.tmdb_id, SHARED_ID)))
      .get()
    expect(tvRating).toMatchObject({ source: 'imdb', rating: 9, watched: true })

    // Netflix viewing history collapses multiple episodes into one whole-series entry
    const netflixCsv = [
      'Title,Date',
      '"Kerala Crime Files: Season 1: Episode 1","07/01/2025"',
      '"Kerala Crime Files: Season 1: Episode 2","07/02/2025"',
    ].join('\n')
    const parsedNetflix = parseExport('NetflixViewingHistory.csv', new TextEncoder().encode(netflixCsv))
    expect(parsedNetflix.rows).toHaveLength(1)
    expect(parsedNetflix.rows[0]?.title).toBe('Kerala Crime Files')
    const nfJob = createImportJob(handle.db, user.id, parsedNetflix.source, 'NetflixViewingHistory.csv', parsedNetflix.rows)
    await runImportJob(runtime, nfJob.id)

    const nfRow = handle.db
      .select()
      .from(userTitles)
      .where(
        and(
          eq(userTitles.user_id, user.id),
          eq(userTitles.media_type, 'tv'),
          eq(userTitles.tmdb_id, SHARED_ID),
          eq(userTitles.source, 'netflix'),
        ),
      )
      .get()
    expect(nfRow).toMatchObject({ watched: true, watched_at: '2025-07-02' })
  })

  it('stores AI explanations for a TV-only title without failing the composite foreign key constraint', async () => {
    // 502 only exists as media_type='tv' (no movie 502 row), so inserting media_type='movie' into explanations would fail FK
    const res = await app.request('/api/v1/titles/502?media_type=tv')
    expect(res.status).toBe(200)
    const tvRow = handle.db
      .select()
      .from(titles)
      .where(and(eq(titles.media_type, 'tv'), eq(titles.tmdb_id, 502)))
      .get()!
    expect(tvRow).toBeDefined()

    const fakeLlm = {
      name: 'fake',
      model: 'fake',
      generate: async () =>
        JSON.stringify({
          fit: 'Great nature docuseries that matches your documentary taste.',
        }),
    }
    const text = await explainTitle(handle.db, user.id, tvRow, fakeLlm)
    expect(text).toContain('Great nature docuseries')

    const detail = (await (await app.request('/api/v1/titles/502?media_type=tv')).json()) as {
      explanation: string | null
    }
    expect(detail.explanation).toContain('Great nature docuseries')
  })

  it('falls back to lower vote thresholds and general discovery for regional web series, includes Jellyfin TV items, and refreshes series scope', async () => {
    const discoverCalls: URLSearchParams[] = []
    const fallbackFetch: typeof fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname.endsWith('/discover/tv')) {
        discoverCalls.push(url.searchParams)
        const lang = url.searchParams.get('with_original_language')
        const minVotes = Number(url.searchParams.get('vote_count.gte') ?? '0')
        const hasProviders = url.searchParams.has('with_watch_providers')
        // Simulate regional Malayalam web series having <20 TMDb votes and no US provider tag
        if (lang === 'ml' && minVotes <= 1 && !hasProviders) {
          return jsonResp({ results: [{ id: SHARED_ID }], total_pages: 1 })
        }
        return jsonResp({ results: [], total_pages: 1 })
      }
      if (url.pathname.endsWith(`/tv/${SHARED_ID}`)) {
        return jsonResp(FAKE_TV_SERIES[SHARED_ID])
      }
      if (url.pathname.endsWith('/tv/777')) {
        return jsonResp({
          ...FAKE_TV_SERIES[SHARED_ID],
          id: 777,
          name: 'Poacher',
          original_name: 'Poacher',
        })
      }
      if (url.pathname.includes('/watch/providers')) {
        return jsonResp({ results: {} })
      }
      return jsonResp({ results: [] })
    }

    const refreshScopes: Array<string | undefined> = []
    const customRuntime = createEngineRuntime({
      db: handle.db,
      fetchFn: fallbackFetch,
      capabilities: LOCAL_CAPABILITIES,
      resolveUser: () => user,
      onFeedRefreshRequested: (_userId, _mode, scope) => {
        refreshScopes.push(scope)
      },
    })
    const customApp = createEngineApp(customRuntime)

    // Add an unwatched Jellyfin TV series that TMDb discover doesn't return
    handle.db
      .insert(libraryItems)
      .values({
        user_id: user.id,
        item_id: 'jf-tv-777',
        media_type: 'tv',
        tmdb_id: 777,
        name: 'Poacher',
        year: 2024,
      })
      .run()

    await buildScopedFeed(customRuntime, user, 'series')

    const mlFeedRes = await customApp.request('/api/v1/feed?content_type=series&language=ml')
    expect(mlFeedRes.status).toBe(200)
    const mlFeed = (await mlFeedRes.json()) as { items: Array<{ tmdb_id: number; title: string }> }
    expect(mlFeed.items.map((i) => i.tmdb_id).sort((a, b) => a - b)).toEqual([SHARED_ID, 777])

    // Verify relaxed fallback was invoked for Malayalam
    expect(
      discoverCalls.some(
        (p) => p.get('with_original_language') === 'ml' && p.get('vote_count.gte') === '1',
      ),
    ).toBe(true)

    // Verify POST /api/v1/feed/refresh?content_type=series targets the 'series' scope
    const refreshRes = await customApp.request('/api/v1/feed/refresh?content_type=series', {
      method: 'POST',
    })
    expect(refreshRes.status).toBe(202)
    expect(refreshScopes).toEqual(['series'])
  })
})
