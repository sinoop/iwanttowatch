import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_URL,
  LlmError,
  TOGGLEABLE_PURPOSES,
  TmdbClient,
  TmdbError,
  cleanApiKey,
  cleanOpenAiBaseUrl,
  defaultOpenAiModelFor,
  inferOpenAiName,
  isOpenAiProvider,
  isValidProviderId,
  listAvailableModels,
  makeOpenAiEndpointId,
} from '@iwanttowatch/core'
import { desc, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import { getSetting, llmCalls, setSetting, users } from '../db'
import {
  BirthYearSchema,
  ErrorSchema,
  LanguageCodeSchema,
  requireAdmin,
  requireAdult,
  requireUser,
} from '../schemas'
import { TMDB_API_KEY_SETTING } from '../services/catalog'
import {
  AI_AUTO_ANALYZE_SETTING,
  CLAUDE_KEY_SETTING,
  CLAUDE_MODELS_SETTING,
  CLAUDE_MODEL_SETTING,
  DISABLED_PURPOSES_SETTING,
  GEMINI_KEY_SETTING,
  GEMINI_MODELS_SETTING,
  GEMINI_MODEL_SETTING,
  OLLAMA_MODELS_SETTING,
  OLLAMA_MODEL_SETTING,
  OLLAMA_SEARXNG_URL_SETTING,
  OLLAMA_URL_SETTING,
  OLLAMA_WEB_SEARCH_KEY_SETTING,
  ORDER_SETTING,
  PURPOSE_MODELS_SETTING,
  disabledPurposes,
  getOpenAiEndpoints,
  llmOrder,
  purposeModels,
  saveOpenAiEndpoints,
} from '../services/llm'

const CapabilitiesSchema = z.object({
  multi_user: z.boolean(),
  jellyfin: z.boolean(),
  radarr: z.boolean(),
  declutter: z.boolean(),
  guest_vote_links: z.boolean(),
  server_backups: z.boolean(),
  home_assistant: z.boolean(),
  mcp: z.boolean(),
  imdb_dataset: z.boolean(),
})

const ProfileUpdateSchema = z.object({
  birth_year: BirthYearSchema.nullable().optional(),
  default_content_type: z.enum(['movies', 'standup', 'concerts', 'all']).optional(),
  show_continue_watching: z.boolean().optional(),
  recently_added_days: z.number().int().min(1).max(30).optional(),
  languages: z.array(LanguageCodeSchema).max(20).optional(),
})

const LlmSettingsUpdateSchema = z.object({
  provider: z.string(),
  ollama_url: z.string().nullable().optional(),
  ollama_model: z.string().nullable().optional(),
  ollama_web_search_api_key: z.string().nullable().optional(),
  ollama_searxng_url: z.string().nullable().optional(),
  gemini_api_key: z.string().nullable().optional(),
  gemini_model: z.string().nullable().optional(),
  claude_api_key: z.string().nullable().optional(),
  claude_model: z.string().nullable().optional(),
  openai_base_url: z.string().nullable().optional(),
  openai_api_key: z.string().nullable().optional(),
  openai_model: z.string().nullable().optional(),
  openai_name: z.string().nullable().optional(),
  openai_endpoint_id: z.string().nullable().optional(),
})

export function createEngineSettingsRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/capabilities',
      responses: {
        200: {
          description: 'Runtime capabilities (server vs standalone local mode)',
          content: { 'application/json': { schema: CapabilitiesSchema } },
        },
      },
    }),
    (c) => {
      requireUser(runtime, c)
      return c.json(runtime.capabilities, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/api/v1/me',
      request: { body: { content: { 'application/json': { schema: ProfileUpdateSchema } } } },
      responses: {
        200: {
          description: 'Updated profile preferences',
          content: {
            'application/json': {
              schema: z.object({
                birth_year: z.number().int().nullable(),
                default_content_type: z.string(),
                show_continue_watching: z.boolean(),
                recently_added_days: z.number().int(),
                languages: z.array(z.string()),
              }),
            },
          },
        },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const body = c.req.valid('json')
      const patch: Partial<typeof users.$inferInsert> = {}
      if (body.birth_year !== undefined) patch.birth_year = body.birth_year
      if (body.default_content_type !== undefined) patch.default_content_type = body.default_content_type
      if (body.show_continue_watching !== undefined) {
        patch.show_continue_watching = body.show_continue_watching
      }
      if (body.recently_added_days !== undefined) patch.recently_added_days = body.recently_added_days
      if (body.languages !== undefined) patch.languages = body.languages
      if (Object.keys(patch).length > 0) {
        runtime.db.update(users).set(patch).where(eq(users.id, user.id)).run()
        if (body.languages !== undefined || body.birth_year !== undefined) {
          runtime.onFeedRefreshRequested?.(user.id, 'build')
        }
      }
      const refreshed = runtime.db.select().from(users).where(eq(users.id, user.id)).get()!
      return c.json(
        {
          birth_year: refreshed.birth_year,
          default_content_type: refreshed.default_content_type,
          show_continue_watching: refreshed.show_continue_watching,
          recently_added_days: refreshed.recently_added_days,
          languages: refreshed.languages,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/tmdb',
      request: {
        body: { content: { 'application/json': { schema: z.object({ api_key: z.string().min(1) }) } } },
      },
      responses: {
        200: { description: 'Saved TMDb key', content: { 'application/json': { schema: z.object({ configured: z.boolean() }) } } },
        400: { description: 'Invalid TMDb key', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const admin = requireAdmin(runtime, c)
      const apiKey = cleanApiKey(c.req.valid('json').api_key)
      const client = new TmdbClient({
        apiKey,
        baseUrl: runtime.tmdbBaseUrl,
        fetchFn: runtime.fetchFn,
        sleepFn: runtime.sleepFn,
        rateLimitPerSecond: runtime.rateLimitPerSecond,
      })
      try {
        await client.get('/configuration')
      } catch (err) {
        throw new HTTPException(400, {
          message: err instanceof TmdbError ? err.message : 'TMDb rejected the API key',
        })
      }
      setSetting(runtime.db, TMDB_API_KEY_SETTING, runtime.secrets.encrypt(apiKey))
      runtime.onFeedRefreshRequested?.(admin.id, 'build')
      return c.json({ configured: true }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/llm',
      request: { body: { content: { 'application/json': { schema: LlmSettingsUpdateSchema } } } },
      responses: {
        200: {
          description: 'Updated LLM provider settings',
          content: { 'application/json': { schema: z.object({ order: z.array(z.string()) }) } },
        },
        400: { description: 'Invalid provider settings', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const { db } = runtime
      let providerId = body.provider.trim()
      if (!isValidProviderId(providerId)) {
        throw new HTTPException(400, { message: `Unknown provider '${providerId}'` })
      }

      if (providerId === 'ollama') {
        if (body.ollama_url) setSetting(db, OLLAMA_URL_SETTING, body.ollama_url.trim().replace(/\/+$/, ''))
        if (body.ollama_model) setSetting(db, OLLAMA_MODEL_SETTING, body.ollama_model.trim())
        if (body.ollama_web_search_api_key !== undefined) {
          const clean = cleanApiKey(body.ollama_web_search_api_key)
          setSetting(db, OLLAMA_WEB_SEARCH_KEY_SETTING, clean ? runtime.secrets.encrypt(clean) : null)
        }
        if (body.ollama_searxng_url !== undefined) {
          const clean = (body.ollama_searxng_url ?? '').trim().replace(/\/+$/, '')
          setSetting(db, OLLAMA_SEARXNG_URL_SETTING, clean || null)
        }
      } else if (providerId === 'gemini') {
        if (body.gemini_api_key) {
          setSetting(db, GEMINI_KEY_SETTING, runtime.secrets.encrypt(cleanApiKey(body.gemini_api_key)))
        }
        setSetting(db, GEMINI_MODEL_SETTING, body.gemini_model?.trim() || DEFAULT_GEMINI_MODEL)
      } else if (providerId === 'claude') {
        if (body.claude_api_key) {
          setSetting(db, CLAUDE_KEY_SETTING, runtime.secrets.encrypt(cleanApiKey(body.claude_api_key)))
        }
        setSetting(db, CLAUDE_MODEL_SETTING, body.claude_model?.trim() || DEFAULT_CLAUDE_MODEL)
      } else if (isOpenAiProvider(providerId)) {
        const endpoints = getOpenAiEndpoints(runtime)
        const baseUrl = cleanOpenAiBaseUrl(body.openai_base_url) || DEFAULT_OPENAI_URL
        const existingId = body.openai_endpoint_id?.trim() || providerId
        const idx = endpoints.findIndex((e) => e.id === existingId)
        if (idx >= 0) {
          const cur = endpoints[idx]!
          endpoints[idx] = {
            ...cur,
            name: body.openai_name?.trim() || cur.name,
            base_url: body.openai_base_url ? baseUrl : cur.base_url,
            api_key: body.openai_api_key ? cleanApiKey(body.openai_api_key) : cur.api_key,
            model: body.openai_model?.trim() || cur.model,
          }
          providerId = cur.id
        } else {
          const newId = makeOpenAiEndpointId(
            body.openai_name ?? '',
            baseUrl,
            new Set(endpoints.map((e) => e.id)),
          )
          endpoints.push({
            id: newId,
            name: body.openai_name?.trim() || inferOpenAiName(baseUrl),
            base_url: baseUrl,
            api_key: cleanApiKey(body.openai_api_key),
            model: body.openai_model?.trim() || defaultOpenAiModelFor(baseUrl),
            models: [],
          })
          providerId = newId
        }
        saveOpenAiEndpoints(runtime, endpoints)
      }

      const order = llmOrder(db)
      if (!order.includes(providerId)) {
        order.push(providerId)
        setSetting(db, ORDER_SETTING, order.join(','))
      }
      return c.json({ order }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/llm/order',
      request: {
        body: { content: { 'application/json': { schema: z.object({ order: z.array(z.string()) }) } } },
      },
      responses: {
        200: { description: 'Updated provider order', content: { 'application/json': { schema: z.object({ order: z.array(z.string()) }) } } },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const order = c.req.valid('json').order.filter(isValidProviderId)
      setSetting(runtime.db, ORDER_SETTING, order.length > 0 ? order.join(',') : null)
      return c.json({ order }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/llm/purposes',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                disabled_purposes: z.array(z.string()).optional(),
                purpose_models: z
                  .record(z.string(), z.object({ provider: z.string(), model: z.string() }))
                  .optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated AI feature routing',
          content: {
            'application/json': {
              schema: z.object({
                disabled_purposes: z.array(z.string()),
                purpose_models: z.record(z.string(), z.object({ provider: z.string(), model: z.string() })),
              }),
            },
          },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const validSet = new Set<string>(TOGGLEABLE_PURPOSES)
      if (body.disabled_purposes !== undefined) {
        const clean = body.disabled_purposes.filter((p) => validSet.has(p))
        setSetting(runtime.db, DISABLED_PURPOSES_SETTING, clean.length > 0 ? clean.join(',') : null)
      }
      if (body.purpose_models !== undefined) {
        const clean: Record<string, { provider: string; model: string }> = {}
        for (const [k, v] of Object.entries(body.purpose_models)) {
          if (validSet.has(k) && isValidProviderId(v.provider) && v.model.trim()) {
            clean[k] = { provider: v.provider, model: v.model.trim() }
          }
        }
        setSetting(
          runtime.db,
          PURPOSE_MODELS_SETTING,
          Object.keys(clean).length > 0 ? JSON.stringify(clean) : null,
        )
      }
      return c.json(
        {
          disabled_purposes: [...disabledPurposes(runtime.db)],
          purpose_models: purposeModels(runtime.db),
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/llm/auto-analyze',
      request: {
        body: { content: { 'application/json': { schema: z.object({ enabled: z.boolean() }) } } },
      },
      responses: {
        200: { description: 'Updated auto-analyze toggle', content: { 'application/json': { schema: z.object({ ai_auto_analyze: z.boolean() }) } } },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { enabled } = c.req.valid('json')
      setSetting(runtime.db, AI_AUTO_ANALYZE_SETTING, enabled ? '1' : '0')
      return c.json({ ai_auto_analyze: enabled }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/settings/llm/models/fetch',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                provider: z.string(),
                ollama_url: z.string().nullable().optional(),
                gemini_api_key: z.string().nullable().optional(),
                openai_base_url: z.string().nullable().optional(),
                openai_api_key: z.string().nullable().optional(),
                claude_api_key: z.string().nullable().optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Fetched available models',
          content: {
            'application/json': {
              schema: z.object({
                models: z.array(z.object({ id: z.string(), tier: z.enum(['Light', 'Medium', 'Heavy']) })),
              }),
            },
          },
        },
        400: { description: 'Failed to fetch models', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const { db } = runtime
      const rawGemini = getSetting(db, GEMINI_KEY_SETTING)
      const rawClaude = getSetting(db, CLAUDE_KEY_SETTING)
      const ep = isOpenAiProvider(body.provider)
        ? getOpenAiEndpoints(runtime).find((e) => e.id === body.provider)
        : undefined
      try {
        const list = await listAvailableModels(body.provider, {
          ollamaUrl: body.ollama_url ?? getSetting(db, OLLAMA_URL_SETTING),
          geminiApiKey:
            body.gemini_api_key ?? (rawGemini ? runtime.secrets.decrypt(rawGemini) : null),
          openaiUrl: body.openai_base_url ?? ep?.base_url,
          openaiApiKey: body.openai_api_key ?? ep?.api_key,
          claudeApiKey:
            body.claude_api_key ?? (rawClaude ? runtime.secrets.decrypt(rawClaude) : null),
          fetchFn: runtime.fetchFn,
        })
        return c.json({ models: list.map(([id, tier]) => ({ id, tier })) }, 200)
      } catch (err) {
        throw new HTTPException(400, {
          message: err instanceof LlmError ? err.message : String(err),
        })
      }
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/llm/{provider}',
      request: { params: z.object({ provider: z.string() }) },
      responses: {
        200: { description: 'Disconnected LLM provider', content: { 'application/json': { schema: z.object({ order: z.array(z.string()) }) } } },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { provider } = c.req.valid('param')
      const { db } = runtime
      if (provider === 'ollama') {
        setSetting(db, OLLAMA_URL_SETTING, null)
        setSetting(db, OLLAMA_MODEL_SETTING, null)
        setSetting(db, OLLAMA_MODELS_SETTING, null)
      } else if (provider === 'gemini') {
        setSetting(db, GEMINI_KEY_SETTING, null)
        setSetting(db, GEMINI_MODEL_SETTING, null)
        setSetting(db, GEMINI_MODELS_SETTING, null)
      } else if (provider === 'claude') {
        setSetting(db, CLAUDE_KEY_SETTING, null)
        setSetting(db, CLAUDE_MODEL_SETTING, null)
        setSetting(db, CLAUDE_MODELS_SETTING, null)
      } else if (isOpenAiProvider(provider)) {
        const remaining = getOpenAiEndpoints(runtime).filter((e) => e.id !== provider)
        saveOpenAiEndpoints(runtime, remaining)
      }
      const order = llmOrder(db).filter((id) => id !== provider)
      setSetting(db, ORDER_SETTING, order.length > 0 ? order.join(',') : null)
      return c.json({ order }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/settings/llm/calls',
      request: {
        query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
      },
      responses: {
        200: {
          description: 'Recent LLM call log',
          content: {
            'application/json': {
              schema: z.object({
                calls: z.array(
                  z.object({
                    id: z.number().int(),
                    created_at: z.string(),
                    purpose: z.string(),
                    provider: z.string(),
                    model: z.string(),
                    duration_ms: z.number().int(),
                    error: z.string().nullable(),
                  }),
                ),
              }),
            },
          },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { limit } = c.req.valid('query')
      const rows = runtime.db
        .select()
        .from(llmCalls)
        .orderBy(desc(llmCalls.id))
        .limit(limit)
        .all()
      return c.json(
        {
          calls: rows.map((r) => ({
            id: r.id,
            created_at: r.created_at,
            purpose: r.purpose,
            provider: r.provider,
            model: r.model,
            duration_ms: r.duration_ms,
            error: r.error,
          })),
        },
        200,
      )
    },
  )

  return app
}
