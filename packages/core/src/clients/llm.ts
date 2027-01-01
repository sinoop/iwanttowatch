/**
 * Portable fetch-based LLM providers (Ollama + web search tool loop, Google Gemini,
 * Anthropic Claude, OpenAI-compatible endpoints) and model tier classification.
 */

import { LlmError, type LlmGenerateOptions, type LlmProvider } from '../types'

export const OLLAMA_WEB_SEARCH_URL = 'https://ollama.com/api/web_search'
export const SEARCH_TIMEOUT_MS = 15_000
export const MAX_TOOL_ROUNDS = 3
export const MAX_SEARCH_RESULTS = 5

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest'
export const DEFAULT_OPENAI_URL = 'https://api.openai.com/v1'
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini'
export const DEFAULT_OPENROUTER_MODEL = 'openrouter/free'
export const DEFAULT_OPENAI_MAX_TOKENS = 4096
export const CLAUDE_BASE_URL = 'https://api.anthropic.com/v1'
export const DEFAULT_CLAUDE_MODEL = 'claude-3-5-haiku-latest'
export const LLM_TIMEOUT_MS = 180_000
export const LLM_RETRY_STATUSES = new Set([429, 500, 502, 503, 504])
export const LLM_RETRY_DELAYS_MS = [2000, 5000] as const

export type LlmPurpose =
  | 'suggestions'
  | 'persona'
  | 'themes'
  | 'watchability'
  | 'reception'
  | 'moods'
  | 'why'
  | 'ask'
  | 'check'
  | 'test'
  | 'clash'
  | 'remakes'

export const TOGGLEABLE_PURPOSES = [
  'why',
  'watchability',
  'reception',
  'themes',
  'remakes',
  'clash',
  'ask',
  'suggestions',
  'persona',
  'moods',
] as const

export type ToggleablePurpose = (typeof TOGGLEABLE_PURPOSES)[number]
export const PROVIDERS = ['ollama', 'gemini', 'openai', 'claude', 'on_device'] as const
export type ProviderName = (typeof PROVIDERS)[number]
export type ModelTier = 'Light' | 'Medium' | 'Heavy'

const OPENAI_SUB_ID_RE = /^openai:[a-z0-9_-]{1,40}$/

export const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for current information about films, releases, cast, crew, ' +
      'reviews, or facts not present in the prompt.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query string.',
        },
      },
      required: ['query'],
    },
  },
} as const

export interface WebSearchResult {
  title: string
  url: string
  content: string
}

export interface ClientTransportOptions {
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  retryDelaysMs?: readonly number[]
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export function isOpenAiProvider(provider: string): boolean {
  return provider === 'openai' || OPENAI_SUB_ID_RE.test(provider)
}

export function isValidProviderId(provider: string): boolean {
  return (PROVIDERS as readonly string[]).includes(provider) || isOpenAiProvider(provider)
}

export function cleanApiKey(apiKey: string | null | undefined): string {
  let key = (apiKey ?? '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
  while (key.toLowerCase().startsWith('bearer ')) {
    key = key
      .slice(7)
      .trim()
      .replace(/^["']+|["']+$/g, '')
      .trim()
  }
  return key
}

export function cleanOpenAiBaseUrl(baseUrl: string | null | undefined): string {
  let url = (baseUrl ?? '').trim().replace(/\/+$/, '')
  if (url.toLowerCase().endsWith('/chat/completions')) {
    url = url.slice(0, -'/chat/completions'.length).replace(/\/+$/, '')
  }
  return url
}

export function defaultOpenAiModelFor(baseUrl: string | null | undefined): string {
  return (baseUrl ?? '').toLowerCase().includes('openrouter.ai')
    ? DEFAULT_OPENROUTER_MODEL
    : DEFAULT_OPENAI_MODEL
}

export function inferOpenAiName(baseUrl: string | null | undefined): string {
  const url = cleanOpenAiBaseUrl(baseUrl) || DEFAULT_OPENAI_URL
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (host.includes('openrouter.ai')) return 'OpenRouter'
    if (host.includes('groq.com')) return 'Groq'
    if (host.includes('mistral.ai')) return 'Mistral'
    if (host === 'api.openai.com') return 'OpenAI'
    if (host.includes('together.xyz')) return 'Together'
    if (host.includes('deepseek.com')) return 'DeepSeek'
    if (host.includes('fireworks.ai')) return 'Fireworks'
    if (host.includes('perplexity.ai')) return 'Perplexity'
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return parsed.port ? `Local (${parsed.port})` : 'Local OpenAI'
    }
    if (host) return host
  } catch {
    // fall through
  }
  return 'OpenAI-compatible'
}

export function makeOpenAiEndpointId(
  name: string,
  baseUrl: string,
  existingIds: ReadonlySet<string>,
): string {
  if (!existingIds.has('openai')) return 'openai'
  const raw = name.trim() || inferOpenAiName(baseUrl)
  const slug =
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'endpoint'
  const candidate = `openai:${slug}`
  if (!existingIds.has(candidate)) return candidate
  let suffix = 2
  while (existingIds.has(`openai:${slug.slice(0, 28)}-${suffix}`)) suffix++
  return `openai:${slug.slice(0, 28)}-${suffix}`
}

const NON_CHAT_MODEL_TOKENS = [
  'whisper',
  'tts-',
  '-tts',
  'dall-e',
  'text-embedding',
  'embedding',
  'moderation',
  'prompt-guard',
  'safeguard',
  'orpheus',
  'babbage',
  'davinci',
  'realtime',
  'transcribe',
  'lyria',
  'imagen',
  'veo-',
  'nano-banana',
  '-image',
  'image-generation',
  '-audio',
  'native-audio',
  'computer-use',
  'robotics',
  'deep-research',
] as const

const PARAM_SIZE_RE = /(?:^|[^a-z0-9])e?(\d+(?:\.\d+)?)b(?:[^a-z0-9]|$)/
const LIGHT_TOKEN_RE =
  /(?:^|[-/:_.])(flash-lite|lite|nano|mini|haiku|instant|tiny|micro|small)(?:$|[-/:_.])/
const HEAVY_TOKEN_RE =
  /(?:^|[-/:_.])(opus|sonnet|ultra|compound|gpt-5|gpt-4\.5|deepseek-r1|max|large|pro|o1|o3|o4)(?:$|[-/:_.])/

export function classifyModelTier(modelId: string, parameterSize?: string | null): ModelTier {
  const lowered = modelId.toLowerCase()
  if (lowered.includes('compound-mini')) return 'Medium'
  if (LIGHT_TOKEN_RE.test(lowered)) return 'Light'
  if (HEAVY_TOKEN_RE.test(lowered)) return 'Heavy'
  const sizeSource = (parameterSize ?? '').toLowerCase().trim() || lowered
  const match = PARAM_SIZE_RE.exec(sizeSource)
  if (match && match[1]) {
    const billions = Number.parseFloat(match[1])
    if (billions <= 20) return 'Light'
    if (billions >= 70) return 'Heavy'
    return 'Medium'
  }
  return 'Medium'
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchFn(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
  name: string,
  headers: Record<string, string>,
  transport: ClientTransportOptions,
): Promise<Record<string, unknown>> {
  const fetchFn = transport.fetchFn ?? fetch
  const sleepFn = transport.sleepFn ?? defaultSleep
  const delays = [...(transport.retryDelaysMs ?? LLM_RETRY_DELAYS_MS), null]

  let response!: Response
  for (const delay of delays) {
    try {
      response = await fetchWithTimeout(
        fetchFn,
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        },
        LLM_TIMEOUT_MS,
      )
    } catch (error) {
      throw new LlmError(`Couldn't reach ${name}: ${String(error)}`)
    }
    if (!LLM_RETRY_STATUSES.has(response.status) || delay === null) break
    await sleepFn(delay)
  }

  if (response.status >= 400) {
    const rawText = await response.text()
    let detail: string | null = null
    try {
      const parsed = JSON.parse(rawText) as { error?: { message?: unknown } | string }
      if (parsed.error && typeof parsed.error === 'object' && 'message' in parsed.error) {
        detail = String(parsed.error.message)
      } else if (typeof parsed.error === 'string') {
        detail = parsed.error
      }
    } catch {
      // ignore
    }
    throw new LlmError(`${name} returned HTTP ${response.status}: ${detail || rawText.slice(0, 200)}`)
  }
  return (await response.json()) as Record<string, unknown>
}

async function getJson(
  url: string,
  name: string,
  headers: Record<string, string> = {},
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetchWithTimeout(
      fetchFn,
      url,
      { method: 'GET', headers },
      SEARCH_TIMEOUT_MS,
    )
  } catch (error) {
    throw new LlmError(`Couldn't reach ${name}: ${String(error)}`)
  }
  if (response.status >= 400) {
    const rawText = await response.text()
    let detail: string | null = null
    try {
      const parsed = JSON.parse(rawText) as { error?: { message?: unknown } | string }
      if (parsed.error && typeof parsed.error === 'object' && 'message' in parsed.error) {
        detail = String(parsed.error.message)
      } else if (typeof parsed.error === 'string') {
        detail = parsed.error
      }
    } catch {
      // ignore
    }
    throw new LlmError(`${name} returned HTTP ${response.status}: ${detail || rawText.slice(0, 200)}`)
  }
  let parsed: unknown
  try {
    parsed = await response.json()
  } catch {
    throw new LlmError(`${name} returned invalid JSON`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LlmError(`${name} returned an unexpected response`)
  }
  return parsed as Record<string, unknown>
}

export async function searchWebResults(
  query: string,
  options: {
    searxngUrl?: string | null
    webSearchApiKey?: string | null
    maxResults?: number
    fetchFn?: typeof fetch
  } = {},
): Promise<WebSearchResult[]> {
  const cleanQuery = query.trim()
  if (!cleanQuery) return []
  const fetchFn = options.fetchFn ?? fetch
  const maxResults = options.maxResults ?? MAX_SEARCH_RESULTS
  const searxng = (options.searxngUrl ?? '').trim().replace(/\/+$/, '') || null
  const apiKey = (options.webSearchApiKey ?? '').trim() || null

  const normalize = (raw: unknown): WebSearchResult[] =>
    Array.isArray(raw)
      ? raw
          .slice(0, maxResults)
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            title: String(item.title ?? ''),
            url: String(item.url ?? ''),
            content: String(item.content ?? ''),
          }))
      : []

  if (searxng) {
    try {
      const url = `${searxng}/search?${new URLSearchParams({ q: cleanQuery, format: 'json' }).toString()}`
      const res = await fetchWithTimeout(fetchFn, url, { method: 'GET' }, SEARCH_TIMEOUT_MS)
      if (res.ok) {
        const data = (await res.json()) as { results?: unknown }
        return normalize(data.results)
      }
    } catch {
      // fall through to Ollama web search if configured
    }
  }

  if (apiKey) {
    try {
      const res = await fetchWithTimeout(
        fetchFn,
        OLLAMA_WEB_SEARCH_URL,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ query: cleanQuery, max_results: maxResults }),
        },
        SEARCH_TIMEOUT_MS,
      )
      if (res.ok) {
        const data = (await res.json()) as { results?: unknown }
        return normalize(data.results)
      }
    } catch {
      // ignore
    }
  }
  return []
}

export class OllamaProvider implements LlmProvider {
  readonly name = 'ollama'
  readonly model: string
  private readonly baseUrl: string
  private readonly webSearchApiKey: string | null
  private readonly searxngUrl: string | null
  private readonly transport: ClientTransportOptions
  lastCallWebGrounded = false

  constructor(options: {
    baseUrl: string
    model: string
    webSearchApiKey?: string | null
    searxngUrl?: string | null
    transport?: ClientTransportOptions
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.model = options.model
    this.webSearchApiKey = (options.webSearchApiKey ?? '').trim() || null
    this.searxngUrl = (options.searxngUrl ?? '').trim().replace(/\/+$/, '') || null
    this.transport = options.transport ?? {}
  }

  private get hasWebSearch(): boolean {
    return Boolean(this.webSearchApiKey || this.searxngUrl)
  }

  private async runWebSearch(query: string): Promise<string> {
    const results = await searchWebResults(query, {
      searxngUrl: this.searxngUrl,
      webSearchApiKey: this.webSearchApiKey,
      fetchFn: this.transport.fetchFn,
    })
    if (results.length > 0) this.lastCallWebGrounded = true
    return JSON.stringify({ results })
  }

  private chat(
    messages: Record<string, unknown>[],
    options: { jsonReply?: boolean; withTools?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {
      model: this.model,
      stream: false,
      messages,
    }
    if (options.withTools) body.tools = [WEB_SEARCH_TOOL]
    else if (options.jsonReply) body.format = 'json'
    return postJson(`${this.baseUrl}/api/chat`, body, 'Ollama', {}, this.transport)
  }

  async generate(
    system: string,
    prompt: string,
    options: LlmGenerateOptions = {},
  ): Promise<string> {
    this.lastCallWebGrounded = false
    const messages: Record<string, unknown>[] = [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ]
    if (this.hasWebSearch) {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        let data: Record<string, unknown>
        try {
          data = await this.chat(messages, { withTools: true })
        } catch (err) {
          if (err instanceof LlmError && err.message.toLowerCase().includes('does not support tools')) {
            break
          }
          throw err
        }
        const message = (data.message && typeof data.message === 'object' ? data.message : {}) as Record<
          string,
          unknown
        >
        const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
        if (toolCalls.length === 0) {
          const content = String(message.content ?? '').trim()
          if (!options.jsonReply) return content
          if (content) {
            try {
              JSON.parse(content)
              return content
            } catch {
              // re-ask with format: json below
            }
          }
          break
        }
        messages.push(message)
        for (const call of toolCalls) {
          const fn =
            call && typeof call === 'object' && call.function && typeof call.function === 'object'
              ? (call.function as Record<string, unknown>)
              : {}
          const fnName = fn.name
          let args: Record<string, unknown> = {}
          if (typeof fn.arguments === 'string') {
            try {
              const parsed = JSON.parse(fn.arguments)
              if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>
            } catch {
              // ignore
            }
          } else if (fn.arguments && typeof fn.arguments === 'object') {
            args = fn.arguments as Record<string, unknown>
          }
          let output: string
          if (fnName === 'web_search') {
            const q = String(args.query ?? '').trim()
            output = q ? await this.runWebSearch(q) : JSON.stringify({ results: [] })
          } else {
            output = JSON.stringify({ error: `Unknown tool: ${String(fnName)}` })
          }
          messages.push({ role: 'tool', content: output })
        }
      }
    }
    const data = await this.chat(messages, { jsonReply: options.jsonReply, withTools: false })
    const message = (data.message && typeof data.message === 'object' ? data.message : {}) as Record<
      string,
      unknown
    >
    return String(message.content ?? '').trim()
  }
}

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly transport: ClientTransportOptions
  lastCallWebGrounded = false

  constructor(options: {
    apiKey: string
    model: string
    baseUrl?: string
    transport?: ClientTransportOptions
  }) {
    this.apiKey = options.apiKey
    this.model = options.model
    this.baseUrl = (options.baseUrl ?? GEMINI_BASE_URL).replace(/\/+$/, '')
    this.transport = options.transport ?? {}
  }

  async generate(
    system: string,
    prompt: string,
    options: LlmGenerateOptions = {},
  ): Promise<string> {
    this.lastCallWebGrounded = false
    let useSystemInstruction = true
    let useJsonMime = Boolean(options.jsonReply)
    let useWebSearch = Boolean(options.webSearch)
    let droppedJsonForSearch = false
    const url = `${this.baseUrl}/models/${this.model}:generateContent`

    let data: Record<string, unknown>
    while (true) {
      const body: Record<string, unknown> = useSystemInstruction
        ? {
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
          }
        : {
            contents: [
              {
                role: 'user',
                parts: [{ text: system.trim() ? `${system}\n\n${prompt}` : prompt }],
              },
            ],
          }
      if (useJsonMime) body.generationConfig = { responseMimeType: 'application/json' }
      if (useWebSearch) body.tools = [{ google_search: {} }]

      try {
        data = await postJson(url, body, 'Gemini', { 'x-goog-api-key': this.apiKey }, this.transport)
        break
      } catch (err) {
        if (!(err instanceof LlmError) || !err.message.includes('HTTP 400')) throw err
        const lowered = err.message.toLowerCase()
        if (
          useSystemInstruction &&
          (lowered.includes('developer instruction') ||
            lowered.includes('system instruction') ||
            lowered.includes('systeminstruction'))
        ) {
          useSystemInstruction = false
          continue
        }
        if (
          useJsonMime &&
          (lowered.includes('mime') || lowered.includes('response_mime_type') || lowered.includes('json'))
        ) {
          useJsonMime = false
          droppedJsonForSearch = useWebSearch
          continue
        }
        if (useWebSearch) {
          useWebSearch = false
          if (droppedJsonForSearch) {
            useJsonMime = true
            droppedJsonForSearch = false
          }
          continue
        }
        throw err
      }
    }

    const candidates = Array.isArray(data.candidates) ? data.candidates : []
    const first = (candidates[0] && typeof candidates[0] === 'object' ? candidates[0] : {}) as Record<
      string,
      unknown
    >
    const grounding = first.groundingMetadata
    if (grounding && typeof grounding === 'object') {
      const g = grounding as Record<string, unknown>
      if (
        (Array.isArray(g.webSearchQueries) && g.webSearchQueries.length > 0) ||
        (Array.isArray(g.groundingChunks) && g.groundingChunks.length > 0)
      ) {
        this.lastCallWebGrounded = true
      }
    }
    const content = (first.content && typeof first.content === 'object' ? first.content : {}) as Record<
      string,
      unknown
    >
    const parts = Array.isArray(content.parts) ? content.parts : []
    return parts
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object' && !p.thought))
      .map((p) => String(p.text ?? ''))
      .join('')
      .trim()
  }
}

export class OpenAICompatibleProvider implements LlmProvider {
  readonly name = 'openai'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly transport: ClientTransportOptions

  constructor(options: {
    apiKey: string
    model: string
    baseUrl?: string
    transport?: ClientTransportOptions
  }) {
    this.apiKey = cleanApiKey(options.apiKey)
    this.baseUrl = cleanOpenAiBaseUrl(options.baseUrl) || DEFAULT_OPENAI_URL
    this.model = options.model
    this.transport = options.transport ?? {}
  }

  async generate(
    system: string,
    prompt: string,
    options: LlmGenerateOptions = {},
  ): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: DEFAULT_OPENAI_MAX_TOKENS,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }
    if (options.jsonReply) body.response_format = { type: 'json_object' }
    const headers: Record<string, string> = this.apiKey
      ? { Authorization: `Bearer ${this.apiKey}` }
      : {}
    const url = `${this.baseUrl}/chat/completions`

    let data: Record<string, unknown>
    try {
      data = await postJson(url, body, 'OpenAI-compatible', headers, this.transport)
    } catch (err) {
      if (!(err instanceof LlmError)) throw err
      const lowered = err.message.toLowerCase()
      const retryBody: Record<string, unknown> = { ...body }
      let changed = false
      if (options.jsonReply && lowered.includes('response_format')) {
        delete retryBody.response_format
        changed = true
      }
      if (lowered.includes('max_tokens')) {
        delete retryBody.max_tokens
        if (lowered.includes('max_completion_tokens')) {
          retryBody.max_completion_tokens = DEFAULT_OPENAI_MAX_TOKENS
        }
        changed = true
      }
      if (lowered.includes('developer instruction') || lowered.includes('system instruction')) {
        retryBody.messages = [
          { role: 'user', content: system.trim() ? `${system}\n\n${prompt}` : prompt },
        ]
        changed = true
      }
      if (!changed) throw err
      data = await postJson(url, retryBody, 'OpenAI-compatible', headers, this.transport)
    }

    const choices = Array.isArray(data.choices) ? data.choices : []
    if (choices.length === 0) throw new LlmError('OpenAI-compatible returned no choices')
    const first = choices[0] as Record<string, unknown>
    const message = (first.message && typeof first.message === 'object' ? first.message : {}) as Record<
      string,
      unknown
    >
    const content = String(message.content ?? '').trim()
    if (!content) {
      if (message.reasoning_content || message.reasoning) {
        throw new LlmError('OpenAI-compatible returned reasoning without a final answer')
      }
      throw new LlmError('OpenAI-compatible returned an empty answer')
    }
    return content
  }
}

export class ClaudeProvider implements LlmProvider {
  readonly name = 'claude'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly transport: ClientTransportOptions

  constructor(options: {
    apiKey: string
    model: string
    baseUrl?: string
    transport?: ClientTransportOptions
  }) {
    this.apiKey = options.apiKey
    this.model = options.model
    this.baseUrl = (options.baseUrl ?? CLAUDE_BASE_URL).replace(/\/+$/, '')
    this.transport = options.transport ?? {}
  }

  async generate(
    system: string,
    prompt: string,
    options: LlmGenerateOptions = {},
  ): Promise<string> {
    const sysPrompt = options.jsonReply ? `${system}\nReturn only valid JSON.` : system
    const body = {
      model: this.model,
      max_tokens: 2048,
      system: sysPrompt,
      messages: [{ role: 'user', content: prompt }],
    }
    const data = await postJson(
      `${this.baseUrl}/messages`,
      body,
      'Claude',
      { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      this.transport,
    )
    const parts = Array.isArray(data.content) ? data.content : []
    return parts
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object' && p.type === 'text'))
      .map((p) => String(p.text ?? ''))
      .join('')
      .trim()
  }
}

export class FallbackProvider implements LlmProvider {
  readonly name = 'fallback'
  readonly model = 'fallback'
  private readonly providers: readonly LlmProvider[]

  constructor(providers: readonly LlmProvider[]) {
    this.providers = providers
  }

  async generate(
    system: string,
    prompt: string,
    options: LlmGenerateOptions = {},
  ): Promise<string> {
    let lastError: unknown = new LlmError('No LLM providers configured')
    for (const provider of this.providers) {
      try {
        return await provider.generate(system, prompt, options)
      } catch (err) {
        lastError = err
      }
    }
    throw lastError instanceof LlmError ? lastError : new LlmError(String(lastError))
  }
}

export async function listAvailableModels(
  provider: string,
  options: {
    ollamaUrl?: string | null
    geminiApiKey?: string | null
    openaiUrl?: string | null
    openaiApiKey?: string | null
    claudeApiKey?: string | null
    fetchFn?: typeof fetch
  } = {},
): Promise<[string, ModelTier][]> {
  const fetchFn = options.fetchFn ?? fetch

  if (provider === 'ollama') {
    const base = (options.ollamaUrl ?? '').trim().replace(/\/+$/, '')
    if (!base) throw new LlmError('Enter an Ollama URL first')
    const data = await getJson(`${base}/api/tags`, 'Ollama', {}, fetchFn)
    const raw = Array.isArray(data.models) ? data.models : []
    const byId = new Map<string, ModelTier>()
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const name = String(rec.name ?? '').trim()
      if (!name) continue
      const details = rec.details && typeof rec.details === 'object' ? (rec.details as Record<string, unknown>) : null
      const paramSize = details ? String(details.parameter_size ?? '').trim() || null : null
      byId.set(name, classifyModelTier(name, paramSize))
    }
    return [...byId.entries()].sort(([a], [b]) => a.localeCompare(b))
  }

  if (provider === 'gemini') {
    const key = cleanApiKey(options.geminiApiKey)
    if (!key) throw new LlmError('Enter a Gemini API key first')
    const data = await getJson(
      `${GEMINI_BASE_URL}/models?pageSize=100`,
      'Gemini',
      { 'x-goog-api-key': key },
      fetchFn,
    )
    const raw = Array.isArray(data.models) ? data.models : []
    const byId = new Map<string, ModelTier>()
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const methods = rec.supportedGenerationMethods
      if (Array.isArray(methods) && !methods.includes('generateContent')) continue
      let name = String(rec.name ?? '').trim()
      if (name.startsWith('models/')) name = name.slice('models/'.length)
      if (!name) continue
      const lowered = name.toLowerCase()
      if (NON_CHAT_MODEL_TOKENS.some((tok) => lowered.includes(tok))) continue
      byId.set(name, classifyModelTier(name))
    }
    return [...byId.entries()].sort(([a], [b]) => a.localeCompare(b))
  }

  if (isOpenAiProvider(provider)) {
    const base = cleanOpenAiBaseUrl(options.openaiUrl) || DEFAULT_OPENAI_URL
    const key = cleanApiKey(options.openaiApiKey)
    const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {}
    const data = await getJson(`${base}/models`, 'OpenAI-compatible', headers, fetchFn)
    const raw = Array.isArray(data.data) ? data.data : []
    const byId = new Map<string, ModelTier>()
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (rec.active === false) continue
      if (Array.isArray(rec.output_modalities) && rec.output_modalities.length > 0 && !rec.output_modalities.includes('text')) {
        continue
      }
      const modelId = String(rec.id ?? '').trim()
      if (!modelId) continue
      const lowered = modelId.toLowerCase()
      if (NON_CHAT_MODEL_TOKENS.some((tok) => lowered.includes(tok))) continue
      byId.set(modelId, classifyModelTier(modelId))
    }
    return [...byId.entries()].sort(([a], [b]) => a.localeCompare(b))
  }

  if (provider === 'claude') {
    const key = cleanApiKey(options.claudeApiKey)
    if (!key) throw new LlmError('Enter an Anthropic API key first')
    const data = await getJson(
      `${CLAUDE_BASE_URL}/models?limit=100`,
      'Claude',
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      fetchFn,
    )
    const raw = Array.isArray(data.data) ? data.data : []
    const byId = new Map<string, ModelTier>()
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const modelId = String((item as Record<string, unknown>).id ?? '').trim()
      if (modelId) byId.set(modelId, classifyModelTier(modelId))
    }
    return [...byId.entries()].sort(([a], [b]) => a.localeCompare(b))
  }

  if (provider === 'on_device') {
    return [['on-device-default', 'Light']]
  }

  throw new LlmError(`Unknown provider '${provider}'`)
}

export interface OnDeviceLlmStatus {
  available: boolean
  engine: string
  model?: string
  reason?: string
}

export interface OnDeviceLlmBridge {
  isAvailable(): Promise<OnDeviceLlmStatus>
  generate(system: string, user: string, options?: LlmGenerateOptions): Promise<string>
}

/**
 * Provider delegating structured text generation to a platform-supplied on-device LLM
 * bridge (e.g. Android AICore / Gemini Nano or iOS Apple Foundation Models).
 */
export class OnDeviceProvider implements LlmProvider {
  readonly name = 'on_device'
  readonly model: string
  private readonly bridge: OnDeviceLlmBridge

  constructor(bridge: OnDeviceLlmBridge, model = 'on-device-default') {
    this.bridge = bridge
    this.model = model
  }

  async generate(
    system: string,
    user: string,
    options?: LlmGenerateOptions,
  ): Promise<string> {
    const status = await this.bridge.isAvailable()
    if (!status.available) {
      throw new LlmError(status.reason || `${status.engine} is not available on this device.`)
    }
    try {
      const text = await this.bridge.generate(system, user, options)
      if (!text || !text.trim()) {
        throw new LlmError(`${status.engine} returned an empty response.`)
      }
      return text
    } catch (error) {
      if (error instanceof LlmError) throw error
      throw new LlmError(`${status.engine} error: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
