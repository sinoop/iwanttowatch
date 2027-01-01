/**
 * Database-backed LLM provider resolution, purpose toggles, per-purpose model routing,
 * and call logging to llm_calls (keeping last 200 calls within 24h).
 */

import {
  CLAUDE_BASE_URL,
  ClaudeProvider,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_URL,
  FallbackProvider,
  GEMINI_BASE_URL,
  GeminiProvider,
  LlmError,
  OllamaProvider,
  OnDeviceProvider,
  OpenAICompatibleProvider,
  TOGGLEABLE_PURPOSES,
  cleanApiKey,
  cleanOpenAiBaseUrl,
  defaultOpenAiModelFor,
  inferOpenAiName,
  isOpenAiProvider,
  isValidProviderId,
  searchWebResults,
  type LlmGenerateOptions,
  type LlmProvider,
  type LlmPurpose,
  type ToggleablePurpose,
  type WebSearchResult,
} from '@iwanttowatch/core'
import { desc, lte } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import { getSetting, llmCalls, setSetting, utcnowIso, type EngineDb } from '../db'

export const ORDER_SETTING = 'llm_order'
export const DISABLED_PURPOSES_SETTING = 'llm_disabled_purposes'
export const PURPOSE_MODELS_SETTING = 'llm_purpose_models'
export const OLLAMA_URL_SETTING = 'ollama_url'
export const OLLAMA_MODEL_SETTING = 'ollama_model'
export const OLLAMA_MODELS_SETTING = 'ollama_models'
export const OLLAMA_WEB_SEARCH_KEY_SETTING = 'ollama_web_search_api_key'
export const OLLAMA_SEARXNG_URL_SETTING = 'ollama_searxng_url'
export const GEMINI_KEY_SETTING = 'gemini_api_key'
export const GEMINI_MODEL_SETTING = 'gemini_model'
export const GEMINI_MODELS_SETTING = 'gemini_models'
export const OPENAI_URL_SETTING = 'openai_base_url'
export const OPENAI_KEY_SETTING = 'openai_api_key'
export const OPENAI_MODEL_SETTING = 'openai_model'
export const OPENAI_MODELS_SETTING = 'openai_models'
export const OPENAI_ENDPOINTS_SETTING = 'openai_endpoints'
export const CLAUDE_KEY_SETTING = 'claude_api_key'
export const CLAUDE_MODEL_SETTING = 'claude_model'
export const CLAUDE_MODELS_SETTING = 'claude_models'
export const ON_DEVICE_MODEL_SETTING = 'on_device_model'
export const AI_AUTO_ANALYZE_SETTING = 'ai_auto_analyze'

const KEEP_CALLS = 200
const KEEP_CALLS_AGE_MS = 24 * 3600 * 1000

export interface OpenAIEndpointConfig {
  id: string
  name: string
  base_url: string
  api_key: string
  model: string
  models: string[]
}

export interface PurposeModelRoute {
  provider: string
  model: string
}

export function getOpenAiEndpoints(runtime: EngineRuntime): OpenAIEndpointConfig[] {
  const raw = getSetting(runtime.db, OPENAI_ENDPOINTS_SETTING)
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => {
            const baseUrl = cleanOpenAiBaseUrl(String(item.base_url ?? '')) || DEFAULT_OPENAI_URL
            return {
              id: String(item.id ?? 'openai'),
              name: String(item.name ?? '') || inferOpenAiName(baseUrl),
              base_url: baseUrl,
              api_key: item.api_key ? runtime.secrets.decrypt(String(item.api_key)) : '',
              model: String(item.model ?? '') || defaultOpenAiModelFor(baseUrl),
              models: Array.isArray(item.models) ? item.models.map(String) : [],
            }
          })
      }
    } catch {
      // fall through to legacy single openai_* settings
    }
  }
  const legacyUrl = getSetting(runtime.db, OPENAI_URL_SETTING)
  const legacyKey = getSetting(runtime.db, OPENAI_KEY_SETTING)
  if (!legacyUrl && !legacyKey) return []
  const baseUrl = cleanOpenAiBaseUrl(legacyUrl) || DEFAULT_OPENAI_URL
  let models: string[] = []
  const rawModels = getSetting(runtime.db, OPENAI_MODELS_SETTING)
  if (rawModels) {
    try {
      const parsed = JSON.parse(rawModels)
      if (Array.isArray(parsed)) models = parsed.map(String)
    } catch {
      // ignore
    }
  }
  return [
    {
      id: 'openai',
      name: inferOpenAiName(baseUrl),
      base_url: baseUrl,
      api_key: legacyKey ? runtime.secrets.decrypt(legacyKey) : '',
      model: getSetting(runtime.db, OPENAI_MODEL_SETTING) || defaultOpenAiModelFor(baseUrl),
      models,
    },
  ]
}

export function saveOpenAiEndpoints(
  runtime: EngineRuntime,
  endpoints: readonly OpenAIEndpointConfig[],
): void {
  const serialized = endpoints.map((ep) => ({
    id: ep.id,
    name: ep.name,
    base_url: ep.base_url,
    api_key: ep.api_key ? runtime.secrets.encrypt(ep.api_key) : '',
    model: ep.model,
    models: ep.models,
  }))
  setSetting(
    runtime.db,
    OPENAI_ENDPOINTS_SETTING,
    serialized.length > 0 ? JSON.stringify(serialized) : null,
  )
}

export function llmOrder(db: EngineDb): string[] {
  const raw = getSetting(db, ORDER_SETTING)
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((id) => Boolean(id) && isValidProviderId(id))
}

export function disabledPurposes(db: EngineDb): Set<ToggleablePurpose> {
  const raw = getSetting(db, DISABLED_PURPOSES_SETTING)
  if (!raw) return new Set()
  const valid = new Set<string>(TOGGLEABLE_PURPOSES)
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((p): p is ToggleablePurpose => valid.has(p)),
  )
}

export function isPurposeEnabled(db: EngineDb, purpose: LlmPurpose): boolean {
  return !disabledPurposes(db).has(purpose as ToggleablePurpose)
}

export function purposeModels(db: EngineDb): Record<string, PurposeModelRoute> {
  const raw = getSetting(db, PURPOSE_MODELS_SETTING)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, PurposeModelRoute> = {}
    for (const [purpose, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>
        const provider = String(rec.provider ?? '').trim()
        const model = String(rec.model ?? '').trim()
        if (provider && model && isValidProviderId(provider)) {
          out[purpose] = { provider, model }
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function setPurposeModels(
  db: EngineDb,
  routes: Record<string, PurposeModelRoute>,
): void {
  setSetting(
    db,
    PURPOSE_MODELS_SETTING,
    Object.keys(routes).length > 0 ? JSON.stringify(routes) : null,
  )
}

export function modelsFor(runtime: EngineRuntime, providerId: string): string[] {
  if (providerId === 'on_device') {
    const stored = getSetting(runtime.db, ON_DEVICE_MODEL_SETTING)
    return [stored || 'on-device-default']
  }
  if (isOpenAiProvider(providerId)) {
    const ep = getOpenAiEndpoints(runtime).find((e) => e.id === providerId)
    if (!ep) return []
    const list = [...ep.models]
    if (ep.model && !list.includes(ep.model)) list.unshift(ep.model)
    return list
  }
  const modelsKey =
    providerId === 'ollama'
      ? OLLAMA_MODELS_SETTING
      : providerId === 'gemini'
        ? GEMINI_MODELS_SETTING
        : providerId === 'claude'
          ? CLAUDE_MODELS_SETTING
          : null
  const modelKey =
    providerId === 'ollama'
      ? OLLAMA_MODEL_SETTING
      : providerId === 'gemini'
        ? GEMINI_MODEL_SETTING
        : providerId === 'claude'
          ? CLAUDE_MODEL_SETTING
          : null
  if (!modelsKey || !modelKey) return []
  let list: string[] = []
  const raw = getSetting(runtime.db, modelsKey)
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) list = parsed.map(String).filter(Boolean)
    } catch {
      // ignore malformed
    }
  }
  const current = getSetting(runtime.db, modelKey)
  if (current && !list.includes(current)) list.unshift(current)
  return list
}

export function setModelsFor(db: EngineDb, providerId: string, models: readonly string[]): void {
  const key =
    providerId === 'ollama'
      ? OLLAMA_MODELS_SETTING
      : providerId === 'gemini'
        ? GEMINI_MODELS_SETTING
        : providerId === 'claude'
          ? CLAUDE_MODELS_SETTING
          : null
  if (!key) return
  setSetting(db, key, models.length > 0 ? JSON.stringify([...models]) : null)
}

export function makeTestProvider(
  runtime: EngineRuntime,
  providerId: string,
  model: string,
  opts: {
    ollamaUrl?: string | null
    geminiApiKey?: string | null
    openaiUrl?: string | null
    openaiApiKey?: string | null
    claudeApiKey?: string | null
  },
): LlmProvider {
  const transport = { fetchFn: runtime.fetchFn, sleepFn: runtime.sleepFn }
  let inner: LlmProvider
  if (providerId === 'ollama') {
    if (!opts.ollamaUrl) throw new LlmError('Enter the Ollama URL and a model name')
    inner = new OllamaProvider({ baseUrl: opts.ollamaUrl, model, transport })
  } else if (providerId === 'gemini') {
    if (!opts.geminiApiKey) throw new LlmError('Enter a Gemini API key')
    inner = new GeminiProvider({
      apiKey: opts.geminiApiKey,
      model,
      baseUrl: GEMINI_BASE_URL,
      transport,
    })
  } else if (providerId === 'claude') {
    if (!opts.claudeApiKey) throw new LlmError('Enter an Anthropic API key')
    inner = new ClaudeProvider({
      apiKey: opts.claudeApiKey,
      model,
      baseUrl: CLAUDE_BASE_URL,
      transport,
    })
  } else if (isOpenAiProvider(providerId)) {
    inner = new OpenAICompatibleProvider({
      apiKey: opts.openaiApiKey ?? '',
      model,
      baseUrl: opts.openaiUrl || DEFAULT_OPENAI_URL,
      transport,
    })
  } else if (providerId === 'on_device') {
    if (!runtime.onDeviceLlm) {
      throw new LlmError('On-device AI is not available on this device.')
    }
    inner = new OnDeviceProvider(runtime.onDeviceLlm, model || 'on-device-default')
  } else {
    throw new LlmError(`Unknown provider '${providerId}'`)
  }
  return new LoggedProvider(inner, runtime.db, 'test', providerId, model, null)
}

export async function searchWebFromSettings(
  runtime: EngineRuntime,
  query: string,
  maxResults = 5,
): Promise<WebSearchResult[]> {
  const searxngUrl = getSetting(runtime.db, OLLAMA_SEARXNG_URL_SETTING)
  const rawKey = getSetting(runtime.db, OLLAMA_WEB_SEARCH_KEY_SETTING)
  const webSearchApiKey = rawKey ? runtime.secrets.decrypt(rawKey) : null
  if (!(searxngUrl?.trim() || webSearchApiKey?.trim())) return []
  return searchWebResults(query, {
    searxngUrl,
    webSearchApiKey,
    maxResults,
    fetchFn: runtime.fetchFn,
  })
}

export class LoggedProvider implements LlmProvider {
  readonly name: string
  readonly model: string
  lastCallWebGrounded = false

  constructor(
    private readonly inner: LlmProvider,
    private readonly db: EngineDb,
    private readonly purpose: LlmPurpose,
    private readonly providerId: string,
    model: string,
    private readonly userId: number | null,
  ) {
    this.name = providerId
    this.model = model
  }

  async generate(
    system: string,
    prompt: string,
    options?: LlmGenerateOptions,
  ): Promise<string> {
    const start = Date.now()
    let reply: string | null = null
    let errorMsg: string | null = null
    this.lastCallWebGrounded = false
    try {
      reply = await this.inner.generate(system, prompt, options)
      if ('lastCallWebGrounded' in this.inner) {
        this.lastCallWebGrounded = Boolean(
          (this.inner as { lastCallWebGrounded?: boolean }).lastCallWebGrounded,
        )
      }
      return reply
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      const durationMs = Math.max(0, Date.now() - start)
      try {
        const now = utcnowIso()
        this.db
          .insert(llmCalls)
          .values({
            created_at: now,
            purpose: this.purpose,
            provider: this.providerId,
            model: this.model,
            user_id: this.userId,
            system,
            prompt,
            reply,
            error: errorMsg,
            duration_ms: durationMs,
          })
          .run()

        // Trim older than 24h and beyond KEEP_CALLS
        const cutoff = new Date(Date.now() - KEEP_CALLS_AGE_MS).toISOString()
        this.db.delete(llmCalls).where(lte(llmCalls.created_at, cutoff)).run()
        const excess = this.db
          .select({ id: llmCalls.id })
          .from(llmCalls)
          .orderBy(desc(llmCalls.id))
          .offset(KEEP_CALLS)
          .all()
        if (excess.length > 0) {
          const maxExcessId = excess[0]!.id
          this.db.delete(llmCalls).where(lte(llmCalls.id, maxExcessId)).run()
        }
      } catch {
        // never break LLM reply on log failure
      }
    }
  }
}

function buildSingleProvider(
  runtime: EngineRuntime,
  providerId: string,
  modelOverride?: string,
): { provider: LlmProvider; model: string } | null {
  const transport = { fetchFn: runtime.fetchFn, sleepFn: runtime.sleepFn }

  if (providerId === 'ollama') {
    const baseUrl = getSetting(runtime.db, OLLAMA_URL_SETTING)
    if (!baseUrl) return null
    const model = modelOverride || getSetting(runtime.db, OLLAMA_MODEL_SETTING)
    if (!model) return null
    const rawKey = getSetting(runtime.db, OLLAMA_WEB_SEARCH_KEY_SETTING)
    const webSearchApiKey = rawKey ? runtime.secrets.decrypt(rawKey) : null
    const searxngUrl = getSetting(runtime.db, OLLAMA_SEARXNG_URL_SETTING)
    return {
      model,
      provider: new OllamaProvider({
        baseUrl,
        model,
        webSearchApiKey,
        searxngUrl,
        transport,
      }),
    }
  }

  if (providerId === 'gemini') {
    const rawKey = getSetting(runtime.db, GEMINI_KEY_SETTING)
    if (!rawKey) return null
    const apiKey = cleanApiKey(runtime.secrets.decrypt(rawKey))
    if (!apiKey) return null
    const model = modelOverride || getSetting(runtime.db, GEMINI_MODEL_SETTING) || DEFAULT_GEMINI_MODEL
    return {
      model,
      provider: new GeminiProvider({ apiKey, model, baseUrl: GEMINI_BASE_URL, transport }),
    }
  }

  if (providerId === 'claude') {
    const rawKey = getSetting(runtime.db, CLAUDE_KEY_SETTING)
    if (!rawKey) return null
    const apiKey = cleanApiKey(runtime.secrets.decrypt(rawKey))
    if (!apiKey) return null
    const model = modelOverride || getSetting(runtime.db, CLAUDE_MODEL_SETTING) || DEFAULT_CLAUDE_MODEL
    return {
      model,
      provider: new ClaudeProvider({ apiKey, model, baseUrl: CLAUDE_BASE_URL, transport }),
    }
  }

  if (isOpenAiProvider(providerId)) {
    const ep = getOpenAiEndpoints(runtime).find((e) => e.id === providerId)
    if (!ep) return null
    const model = modelOverride || ep.model || defaultOpenAiModelFor(ep.base_url)
    return {
      model,
      provider: new OpenAICompatibleProvider({
        apiKey: ep.api_key,
        model,
        baseUrl: ep.base_url,
        transport,
      }),
    }
  }

  if (providerId === 'on_device') {
    if (!runtime.onDeviceLlm) return null
    const model = modelOverride || getSetting(runtime.db, ON_DEVICE_MODEL_SETTING) || 'on-device-default'
    return {
      model,
      provider: new OnDeviceProvider(runtime.onDeviceLlm, model),
    }
  }

  return null
}

export function providerFromSettings(
  runtime: EngineRuntime,
  purpose: LlmPurpose,
  userId: number | null = null,
): LlmProvider | null {
  if (!isPurposeEnabled(runtime.db, purpose)) return null

  const order = llmOrder(runtime.db)
  if (order.length === 0) return null

  const routes = purposeModels(runtime.db)
  const route = routes[purpose]
  const ordered: { providerId: string; modelOverride?: string }[] = []

  if (route && order.includes(route.provider)) {
    ordered.push({ providerId: route.provider, modelOverride: route.model })
  }
  for (const id of order) {
    if (!route || id !== route.provider) {
      ordered.push({ providerId: id })
    }
  }

  const built: LlmProvider[] = []
  for (const entry of ordered) {
    const res = buildSingleProvider(runtime, entry.providerId, entry.modelOverride)
    if (res) {
      built.push(
        new LoggedProvider(res.provider, runtime.db, purpose, entry.providerId, res.model, userId),
      )
    }
  }
  if (built.length === 0) return null
  if (built.length === 1) return built[0]!
  return new FallbackProvider(built)
}

export function requireProvider(
  runtime: EngineRuntime,
  purpose: LlmPurpose,
  userId: number | null = null,
): LlmProvider {
  const p = providerFromSettings(runtime, purpose, userId)
  if (!p) throw new LlmError('Configure an AI provider in Settings first')
  return p
}
