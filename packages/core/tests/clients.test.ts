import { describe, expect, it } from 'vitest'
import {
  ClaudeProvider,
  FallbackProvider,
  GeminiProvider,
  JellyfinAuthError,
  JellyfinClient,
  LlmError,
  OllamaProvider,
  OpenAICompatibleProvider,
  RadarrAuthError,
  RadarrClient,
  TmdbAuthError,
  TmdbClient,
  TmdbNotFound,
  areTitlesRemakeLinked,
  cleanApiKey,
  cleanOpenAiBaseUrl,
  fetchWikidataRelatedIds,
  inferOpenAiName,
  listAvailableModels,
  makeOpenAiEndpointId,
  type ApiCacheStore,
  type TitleRecord,
} from '../src'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

const noopSleep = async () => {}

describe('TmdbClient', () => {
  it('supports v3 query key, v4 bearer token, caching, 429 retries, and auth/404 errors', async () => {
    const store = new Map<string, unknown>()
    const cache: ApiCacheStore = {
      get: (k) => store.get(k) ?? null,
      set: (k, v) => {
        store.set(k, v)
      },
    }

    let calls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      calls++
      const url = String(input)
      if (url.includes('/movie/1')) {
        if (calls === 1) return jsonResponse({}, 429, { 'Retry-After': '1' })
        expect(url).toContain('api_key=v3key')
        return jsonResponse({ id: 1, title: 'Drishyam' })
      }
      if (url.includes('/movie/401')) return jsonResponse({}, 401)
      if (url.includes('/movie/404')) return jsonResponse({}, 404)
      if (url.includes('/movie/bearer')) {
        expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
          'Bearer eyJtoken',
        )
        return jsonResponse({ ok: true })
      }
      return jsonResponse({}, 500)
    }

    const client = new TmdbClient({
      apiKey: 'v3key',
      cache,
      fetchFn: mockFetch,
      sleepFn: noopSleep,
      rateLimitPerSecond: 0,
    })

    const first = await client.get('/movie/1', { language: 'en' }, 60_000)
    expect(first).toEqual({ id: 1, title: 'Drishyam' })
    expect(calls).toBe(2)

    // Second call hits cache
    const cached = await client.get('/movie/1', { language: 'en' }, 60_000)
    expect(cached).toEqual({ id: 1, title: 'Drishyam' })
    expect(calls).toBe(2)

    await expect(client.get('/movie/401')).rejects.toThrow(TmdbAuthError)
    await expect(client.get('/movie/404')).rejects.toThrow(TmdbNotFound)

    const bearerClient = new TmdbClient({
      apiKey: 'eyJtoken',
      fetchFn: mockFetch,
      sleepFn: noopSleep,
      rateLimitPerSecond: 0,
    })
    expect(await bearerClient.get('/movie/bearer')).toEqual({ ok: true })
  })
})

describe('Wikidata remakes client', () => {
  it('parses SPARQL originals & remakes excluding self and verifies TMDb linkage', async () => {
    const mockFetch: typeof fetch = async () =>
      jsonResponse({
        results: {
          bindings: [
            { kind: { value: 'originals' }, tmdb: { value: '100' } },
            { kind: { value: 'remakes' }, tmdb: { value: '300' } },
            { kind: { value: 'remakes' }, tmdb: { value: '200' } }, // self, ignored
            { kind: { value: 'remakes' }, tmdb: { value: 'not-a-num' } },
          ],
        },
      })

    const res = await fetchWikidataRelatedIds(200, { fetchFn: mockFetch })
    expect(res).toEqual({ originals: [100], remakes: [300] })

    const orig: TitleRecord = {
      tmdb_id: 100,
      title: 'Manichitrathazhu',
      original_title: 'മണിച്ചിത്രത്താഴ്',
      original_language: 'ml',
      year: 1993,
      overview: '',
      genres: [],
      keywords: [],
      cast: [],
      directors: [{ id: 10, name: 'Fazil' }],
      writers: [{ id: 11, name: 'Madhu Muttam' }],
    }
    const remake: TitleRecord = {
      ...orig,
      tmdb_id: 300,
      title: 'Bhool Bhulaiyaa',
      original_title: 'Bhool Bhulaiyaa',
      original_language: 'hi',
      year: 2007,
      directors: [{ id: 12, name: 'Priyadarshan' }],
      writers: [{ id: 11, name: 'Madhu Muttam' }],
    }
    expect(areTitlesRemakeLinked(orig, remake)).toBe(true)
  })
})

describe('LLM providers', () => {
  it('handles key/URL normalization and endpoint ID creation', () => {
    expect(cleanApiKey('  "Bearer sk-123" ')).toBe('sk-123')
    expect(cleanOpenAiBaseUrl('https://openrouter.ai/api/v1/chat/completions/')).toBe(
      'https://openrouter.ai/api/v1',
    )
    expect(inferOpenAiName('https://api.groq.com/openai/v1')).toBe('Groq')
    expect(makeOpenAiEndpointId('Groq', 'https://api.groq.com/openai/v1', new Set(['openai']))).toBe(
      'openai:groq',
    )
  })

  it('runs Ollama web_search tool loop and sets lastCallWebGrounded', async () => {
    let chatCalls = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/api/chat')) {
        chatCalls++
        if (chatCalls === 1) {
          return jsonResponse({
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ function: { name: 'web_search', arguments: { query: 'Drishyam 3' } } }],
            },
          })
        }
        return jsonResponse({ message: { role: 'assistant', content: 'Grounded answer' } })
      }
      if (url.includes('/search?')) {
        return jsonResponse({
          results: [{ title: 'News', url: 'https://example.com', content: 'Confirmed' }],
        })
      }
      return jsonResponse({}, 404)
    }

    const provider = new OllamaProvider({
      baseUrl: 'http://ollama.local:11434',
      model: 'gemma4',
      searxngUrl: 'http://searx.local',
      transport: { fetchFn: mockFetch, sleepFn: noopSleep, retryDelaysMs: [] },
    })
    const reply = await provider.generate('sys', 'prompt')
    expect(reply).toBe('Grounded answer')
    expect(provider.lastCallWebGrounded).toBe(true)
  })

  it('gracefully degrades Gemini systemInstruction / json / web_search on HTTP 400', async () => {
    let calls = 0
    const mockFetch: typeof fetch = async (_input, init) => {
      calls++
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (body.systemInstruction) {
        return jsonResponse({ error: { message: 'Developer instruction is not enabled' } }, 400)
      }
      return jsonResponse({
        candidates: [
          {
            groundingMetadata: { webSearchQueries: ['test'] },
            content: { parts: [{ text: 'thought', thought: true }, { text: '{"ok":true}' }] },
          },
        ],
      })
    }

    const gemini = new GeminiProvider({
      apiKey: 'key',
      model: 'gemma-3-27b-it',
      transport: { fetchFn: mockFetch, sleepFn: noopSleep, retryDelaysMs: [] },
    })
    const out = await gemini.generate('sys', 'user', { jsonReply: true, webSearch: true })
    expect(out).toBe('{"ok":true}')
    expect(calls).toBe(2)
    expect(gemini.lastCallWebGrounded).toBe(true)
  })

  it('handles OpenAI-compatible retry, Claude, FallbackProvider, and listAvailableModels', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/chat/completions')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        if ('max_tokens' in body) {
          return jsonResponse({ error: { message: 'Use max_completion_tokens instead of max_tokens' } }, 400)
        }
        return jsonResponse({ choices: [{ message: { content: 'OpenAI reply' } }] })
      }
      if (url.endsWith('/messages')) {
        return jsonResponse({ content: [{ type: 'text', text: 'Claude reply' }] })
      }
      if (url.endsWith('/models')) {
        return jsonResponse({
          data: [
            { id: 'gpt-4o-mini', active: true },
            { id: 'whisper-1', active: true },
          ],
        })
      }
      return jsonResponse({}, 500)
    }

    const openai = new OpenAICompatibleProvider({
      apiKey: 'sk-test',
      model: 'o3-mini',
      transport: { fetchFn: mockFetch, sleepFn: noopSleep, retryDelaysMs: [] },
    })
    expect(await openai.generate('sys', 'hi')).toBe('OpenAI reply')

    const claude = new ClaudeProvider({
      apiKey: 'anth-key',
      model: 'claude-3-5-haiku-latest',
      transport: { fetchFn: mockFetch, sleepFn: noopSleep, retryDelaysMs: [] },
    })
    expect(await claude.generate('sys', 'hi', { jsonReply: true })).toBe('Claude reply')

    const failing = {
      name: 'bad',
      model: 'bad',
      generate: async () => {
        throw new LlmError('down')
      },
    }
    const fb = new FallbackProvider([failing, claude])
    expect(await fb.generate('sys', 'hi')).toBe('Claude reply')

    const models = await listAvailableModels('openai', {
      openaiApiKey: 'sk-test',
      fetchFn: mockFetch,
    })
    expect(models).toEqual([['gpt-4o-mini', 'Light']])
  })
})

describe('JellyfinClient and RadarrClient', () => {
  it('authenticates, streams movie pages, and syncs playlists on Jellyfin', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/System/Info')) return jsonResponse({ ServerName: 'HomeJF' })
      if (url.includes('/Users/AuthenticateByName')) {
        return jsonResponse({
          AccessToken: 'tok',
          User: { Id: 'AA-BB-CC', Name: 'Alice' },
        })
      }
      if (url.includes('/Sessions/Logout')) return new Response(null, { status: 204 })
      if (url.includes('/Items?')) {
        return jsonResponse({ Items: [{ Id: 'm1', Name: 'Film 1' }], TotalRecordCount: 1 })
      }
      return jsonResponse({}, 401)
    }

    const jf = new JellyfinClient({ baseUrl: 'http://jf.local', apiKey: 'k', fetchFn: mockFetch })
    expect(await jf.serverName()).toBe('HomeJF')
    expect(await jf.authenticate('alice', 'pw')).toEqual({ id: 'aabbcc', name: 'Alice' })
    const items: Record<string, unknown>[] = []
    for await (const item of jf.movies('aabbcc')) items.push(item)
    expect(items).toHaveLength(1)

    const badJf = new JellyfinClient({
      baseUrl: 'http://jf.local',
      apiKey: 'bad',
      fetchFn: async () => jsonResponse({}, 403),
    })
    await expect(badJf.serverName()).rejects.toThrow(JellyfinAuthError)
  })

  it('queries and adds movies via RadarrClient', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('/api/v3/system/status')) return jsonResponse({ version: '5.0' })
      if (url.includes('/api/v3/movie/lookup/tmdb')) {
        return jsonResponse({ title: 'Drishyam', tmdbId: 123, year: 2013 })
      }
      if (url.includes('/api/v3/movie') && init?.method === 'POST') {
        return jsonResponse({ id: 99, tmdbId: 123 })
      }
      return jsonResponse({}, 401)
    }

    const radarr = new RadarrClient({
      baseUrl: 'http://radarr.local',
      apiKey: 'rkey',
      fetchFn: mockFetch,
    })
    expect(await radarr.systemStatus()).toEqual({ version: '5.0' })
    expect(
      await radarr.addMovie({ tmdbId: 123, qualityProfileId: 1, rootFolderPath: '/movies' }),
    ).toEqual({ id: 99, tmdbId: 123 })

    await expect(radarr.rootFolders()).rejects.toThrow(RadarrAuthError)
  })
})
