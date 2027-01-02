import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_URL,
  LlmError,
  TOGGLEABLE_PURPOSES,
  TmdbAuthError,
  TmdbClient,
  TmdbError,
  WatchmodeAuthError,
  WatchmodeClient,
  WatchmodeError,
  cleanApiKey,
  cleanOpenAiBaseUrl,
  defaultOpenAiModelFor,
  inferOpenAiName,
  isOpenAiProvider,
  isValidProviderId,
  listAvailableModels,
  makeOpenAiEndpointId,
} from '@iwanttowatch/core'
import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import {
  getSetting,
  llmCalls,
  scopedFeedBuilds,
  scopedFeedItems,
  setSetting,
  users,
} from '../db'
import {
  BirthYearSchema,
  ErrorSchema,
  LanguageCodeSchema,
  LlmActivitySchema,
  MeSchema,
  PurposeModelSchema,
  ServerSettingsSchema,
  requireAdmin,
  requireUser,
  userToMe,
  type ServerSettingsOut,
} from '../schemas'
import { TMDB_API_KEY_SETTING } from '../services/catalog'
import { clearScopedFeed } from '../services/feed'
import { WATCHMODE_API_KEY_SETTING } from '../services/recentlyAdded'
import {
  AI_AUTO_ANALYZE_SETTING,
  CLAUDE_KEY_SETTING,
  CLAUDE_MODEL_SETTING,
  DISABLED_PURPOSES_SETTING,
  GEMINI_KEY_SETTING,
  GEMINI_MODEL_SETTING,
  OLLAMA_MODEL_SETTING,
  OLLAMA_SEARXNG_URL_SETTING,
  OLLAMA_URL_SETTING,
  OLLAMA_WEB_SEARCH_KEY_SETTING,
  ON_DEVICE_MODEL_SETTING,
  ORDER_SETTING,
  disabledPurposes,
  getOpenAiEndpoints,
  llmOrder,
  makeTestProvider,
  modelsFor,
  purposeModels,
  saveOpenAiEndpoints,
  setModelsFor,
  setPurposeModels,
} from '../services/llm'

const DEFAULT_COMPACT_DAYS = 90
const VALID_CONTENT_TYPES = new Set(['movies', 'standup', 'concerts', 'all'])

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
  default_content_type: z.string().nullable().optional(),
  show_continue_watching: z.boolean().nullable().optional(),
  recently_added_days: z.number().int().min(1).max(30).nullable().optional(),
  languages: z.array(LanguageCodeSchema).max(20).nullable().optional(),
})

const LlmSettingsUpdateSchema = z.object({
  provider: z.string().min(1).max(60),
  model: z.string().max(200).nullable().optional(),
  set_as_default: z.boolean().default(true),
  ollama_url: z.string().max(500).nullable().optional(),
  ollama_model: z.string().max(200).nullable().optional(),
  ollama_web_search_api_key: z.string().max(500).nullable().optional(),
  clear_ollama_web_search_api_key: z.boolean().default(false),
  ollama_searxng_url: z.string().max(500).nullable().optional(),
  gemini_api_key: z.string().max(500).nullable().optional(),
  gemini_model: z.string().max(200).nullable().optional(),
  openai_name: z.string().max(80).nullable().optional(),
  openai_base_url: z.string().max(500).nullable().optional(),
  openai_api_key: z.string().max(500).nullable().optional(),
  openai_model: z.string().max(200).nullable().optional(),
  create_new_openai: z.boolean().default(false),
  claude_api_key: z.string().max(500).nullable().optional(),
  claude_model: z.string().max(200).nullable().optional(),
})

export function buildServerSettings(runtime: EngineRuntime, isAdmin: boolean): ServerSettingsOut {
  const { db } = runtime
  const extras = runtime.getServerSettingsExtras?.(isAdmin) ?? {}
  const savedOpenAiEndpoints = getOpenAiEndpoints(runtime)
  const primaryOpenAi =
    savedOpenAiEndpoints.find((ep) => ep.id === 'openai') ?? savedOpenAiEndpoints[0] ?? null

  const aiAutoRaw = getSetting(db, AI_AUTO_ANALYZE_SETTING)
  const aiAutoAnalyze = aiAutoRaw === 'on' || aiAutoRaw === '1' || aiAutoRaw === 'true'

  return {
    version: runtime.version,
    update_check_enabled: extras.update_check_enabled ?? true,
    latest_version: extras.latest_version ?? null,
    latest_release_url: extras.latest_release_url ?? null,
    update_available: extras.update_available ?? false,
    update_checked_at: extras.update_checked_at ?? null,
    tmdb_configured: getSetting(db, TMDB_API_KEY_SETTING) !== null,
    watchmode_configured: getSetting(db, WATCHMODE_API_KEY_SETTING) !== null,
    mcp_enabled: extras.mcp_enabled ?? false,
    home_assistant_enabled: extras.home_assistant_enabled ?? false,
    profiling_enabled: extras.profiling_enabled ?? false,
    ai_auto_analyze: aiAutoAnalyze,
    db_compact_enabled: extras.db_compact_enabled ?? false,
    db_compact_days: extras.db_compact_days ?? DEFAULT_COMPACT_DAYS,
    db_compact_last_at: extras.db_compact_last_at ?? null,
    db_size_bytes: extras.db_size_bytes ?? 0,
    jellyfin: extras.jellyfin ?? {
      url: null,
      linked_users: 0,
      library_movies: 0,
      unmatched: [],
      unmatched_count: 0,
      synced_at: null,
      error: null,
      webhook_at: null,
      webhook_path: null,
    },
    imdb: extras.imdb ?? {
      enabled: false,
      updated_at: null,
      error: null,
      rated_films: 0,
    },
    radarr: extras.radarr ?? {
      configured: false,
      url: null,
      quality_profile_id: null,
      root_folder_path: null,
      minimum_availability: 'released',
      auto_sync_shortlist: false,
      profiles: [],
      root_folders: [],
      language_root_folders: {},
      error: null,
    },
    sonarr: extras.sonarr ?? {
      configured: false,
      url: null,
      quality_profile_id: null,
      root_folder_path: null,
      auto_sync_shortlist: false,
      profiles: [],
      root_folders: [],
      language_root_folders: {},
      error: null,
    },
    llm: {
      order: llmOrder(db),
      ollama_url: getSetting(db, OLLAMA_URL_SETTING),
      ollama_model: getSetting(db, OLLAMA_MODEL_SETTING),
      ollama_models: modelsFor(runtime, 'ollama'),
      ollama_web_search_configured: getSetting(db, OLLAMA_WEB_SEARCH_KEY_SETTING) !== null,
      ollama_searxng_url: getSetting(db, OLLAMA_SEARXNG_URL_SETTING),
      gemini_configured: getSetting(db, GEMINI_KEY_SETTING) !== null,
      gemini_model: getSetting(db, GEMINI_MODEL_SETTING),
      gemini_models: modelsFor(runtime, 'gemini'),
      default_gemini_model: DEFAULT_GEMINI_MODEL,
      openai_base_url: primaryOpenAi ? primaryOpenAi.base_url : null,
      openai_configured: Boolean(primaryOpenAi && primaryOpenAi.api_key),
      openai_model: primaryOpenAi ? primaryOpenAi.model || null : null,
      openai_models: primaryOpenAi ? [...primaryOpenAi.models] : [],
      openai_endpoints: savedOpenAiEndpoints.map((ep) => ({
        id: ep.id,
        name: ep.name,
        base_url: ep.base_url,
        configured: Boolean(ep.api_key),
        model: ep.model || null,
        models: [...ep.models],
      })),
      default_openai_url: DEFAULT_OPENAI_URL,
      default_openai_model: DEFAULT_OPENAI_MODEL,
      claude_configured: getSetting(db, CLAUDE_KEY_SETTING) !== null,
      claude_model: getSetting(db, CLAUDE_MODEL_SETTING),
      claude_models: modelsFor(runtime, 'claude'),
      default_claude_model: DEFAULT_CLAUDE_MODEL,
      disabled_purposes: [...disabledPurposes(db)],
      purpose_models: purposeModels(db),
    },
  }
}

function modelSettingKeyFor(provider: string): string | null {
  if (provider === 'ollama') return OLLAMA_MODEL_SETTING
  if (provider === 'gemini') return GEMINI_MODEL_SETTING
  if (provider === 'claude') return CLAUDE_MODEL_SETTING
  return null
}

function requireValidProvider(provider: string): void {
  if (!isValidProviderId(provider)) {
    throw new HTTPException(400, { message: `Unknown provider '${provider}'` })
  }
}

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
      method: 'put',
      path: '/api/v1/me/profile',
      request: { body: { content: { 'application/json': { schema: ProfileUpdateSchema } } } },
      responses: {
        200: {
          description: 'Updated profile preferences',
          content: { 'application/json': { schema: MeSchema } },
        },
        422: {
          description: 'Invalid profile field',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const body = c.req.valid('json')
      if (body.birth_year != null && body.birth_year > new Date().getUTCFullYear()) {
        throw new HTTPException(422, { message: "That year hasn't happened yet" })
      }
      const patch: Partial<typeof users.$inferInsert> = {}
      if (body.birth_year !== undefined) patch.birth_year = body.birth_year
      if (body.default_content_type != null) {
        if (!VALID_CONTENT_TYPES.has(body.default_content_type)) {
          throw new HTTPException(422, {
            message: `Content type must be one of ${JSON.stringify([...VALID_CONTENT_TYPES].sort())}`,
          })
        }
        patch.default_content_type = body.default_content_type
      }
      if (body.show_continue_watching != null) {
        patch.show_continue_watching = body.show_continue_watching
      }
      let recentlyAddedDaysChanged = false
      if (body.recently_added_days != null) {
        if (body.recently_added_days !== user.recently_added_days) {
          recentlyAddedDaysChanged = true
        }
        patch.recently_added_days = body.recently_added_days
      }
      let languagesChanged = false
      if (body.languages != null) {
        const deduped = [...new Set(body.languages.map((code) => code.toLowerCase()))]
        const prev = user.languages ?? []
        if (deduped.length !== prev.length || deduped.some((v, i) => v !== prev[i])) {
          patch.languages = deduped
          languagesChanged = true
        }
      }
      if (Object.keys(patch).length > 0) {
        runtime.db.update(users).set(patch).where(eq(users.id, user.id)).run()
      }
      if (recentlyAddedDaysChanged) {
        clearScopedFeed(runtime.db, 'recently_added', user.id)
      }
      if (languagesChanged) {
        runtime.db.delete(scopedFeedItems).where(eq(scopedFeedItems.user_id, user.id)).run()
        runtime.db.delete(scopedFeedBuilds).where(eq(scopedFeedBuilds.user_id, user.id)).run()
        runtime.onFeedRefreshRequested?.(user.id, 'build')
      } else {
        runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      }
      const refreshed = runtime.db.select().from(users).where(eq(users.id, user.id)).get()!
      return c.json(userToMe(refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/settings',
      responses: {
        200: {
          description: 'Current server and AI settings (without secrets)',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      return c.json(buildServerSettings(runtime, user.is_admin), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/tmdb',
      request: {
        body: {
          content: { 'application/json': { schema: z.object({ api_key: z.string().min(16).max(1024) }) } },
        },
      },
      responses: {
        200: {
          description: 'Saved TMDb key',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Invalid TMDb key',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        502: {
          description: 'Could not reach TMDb',
          content: { 'application/json': { schema: ErrorSchema } },
        },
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
        if (err instanceof TmdbAuthError) {
          throw new HTTPException(400, { message: 'TMDb rejected this key' })
        }
        if (err instanceof TmdbError) {
          throw new HTTPException(502, {
            message: "Couldn't reach TMDb to check the key; try again",
          })
        }
        throw new HTTPException(400, { message: 'TMDb rejected this key' })
      }
      setSetting(runtime.db, TMDB_API_KEY_SETTING, runtime.secrets.encrypt(apiKey))
      runtime.onFeedRefreshRequested?.(admin.id, 'build')
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/watchmode',
      request: {
        body: {
          content: { 'application/json': { schema: z.object({ api_key: z.string().min(8).max(512) }) } },
        },
      },
      responses: {
        200: {
          description: 'Saved Watchmode API key',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Invalid Watchmode API key',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        502: {
          description: 'Could not reach Watchmode',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const apiKey = cleanApiKey(c.req.valid('json').api_key)
      const client = new WatchmodeClient({
        apiKey,
        baseUrl: runtime.watchmodeBaseUrl,
        fetchFn: runtime.fetchFn,
        sleepFn: runtime.sleepFn,
      })
      try {
        await client.getStatus()
      } catch (err) {
        if (err instanceof WatchmodeAuthError) {
          throw new HTTPException(400, { message: 'Watchmode rejected this key' })
        }
        if (err instanceof WatchmodeError) {
          throw new HTTPException(502, {
            message: "Couldn't reach Watchmode to check the key; try again",
          })
        }
        throw new HTTPException(400, { message: 'Watchmode rejected this key' })
      }
      setSetting(runtime.db, WATCHMODE_API_KEY_SETTING, runtime.secrets.encrypt(apiKey))
      clearScopedFeed(runtime.db, 'recently_added')
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/watchmode',
      responses: {
        200: {
          description: 'Removed Watchmode API key',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      setSetting(runtime.db, WATCHMODE_API_KEY_SETTING, null)
      clearScopedFeed(runtime.db, 'recently_added')
      return c.json(buildServerSettings(runtime, true), 200)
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
                provider: z.string().min(1).max(60),
                ollama_url: z.string().max(500).nullable().optional(),
                gemini_api_key: z.string().max(500).nullable().optional(),
                openai_base_url: z.string().max(500).nullable().optional(),
                openai_api_key: z.string().max(500).nullable().optional(),
                create_new_openai: z.boolean().default(false),
                claude_api_key: z.string().max(500).nullable().optional(),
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
                models: z.array(z.string()),
                details: z.array(
                  z.object({ id: z.string(), tier: z.enum(['Light', 'Medium', 'Heavy']) }),
                ),
              }),
            },
          },
        },
        400: {
          description: 'Failed to fetch models',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      requireValidProvider(body.provider)
      const { db } = runtime
      const isOpenAi = isOpenAiProvider(body.provider)
      const existingEp =
        isOpenAi && !body.create_new_openai
          ? getOpenAiEndpoints(runtime).find((e) => e.id === body.provider)
          : undefined
      const rawGemini = getSetting(db, GEMINI_KEY_SETTING)
      const rawClaude = getSetting(db, CLAUDE_KEY_SETTING)
      const storedOpenAiUrl = existingEp
        ? cleanOpenAiBaseUrl(existingEp.base_url) || DEFAULT_OPENAI_URL
        : DEFAULT_OPENAI_URL
      const openAiUrl = cleanOpenAiBaseUrl(body.openai_base_url) || storedOpenAiUrl
      const providedOpenAiKey = cleanApiKey(body.openai_api_key)
      const openAiKey =
        providedOpenAiKey || (existingEp && openAiUrl === storedOpenAiUrl ? existingEp.api_key : '')
      try {
        const items = await listAvailableModels(body.provider, {
          ollamaUrl: (body.ollama_url ?? '').trim() || getSetting(db, OLLAMA_URL_SETTING),
          geminiApiKey:
            cleanApiKey(body.gemini_api_key) ||
            (rawGemini ? cleanApiKey(runtime.secrets.decrypt(rawGemini)) : ''),
          openaiUrl: openAiUrl,
          openaiApiKey: openAiKey,
          claudeApiKey:
            cleanApiKey(body.claude_api_key) ||
            (rawClaude ? cleanApiKey(runtime.secrets.decrypt(rawClaude)) : ''),
          fetchFn: runtime.fetchFn,
        })
        return c.json(
          {
            models: items.map(([id]) => id),
            details: items.map(([id, tier]) => ({ id, tier })),
          },
          200,
        )
      } catch (err) {
        throw new HTTPException(400, {
          message: err instanceof LlmError ? err.message : String(err),
        })
      }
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
        200: {
          description: 'Updated provider order',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Invalid provider order',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const next = c.req.valid('json').order
      const cur = llmOrder(runtime.db)
      const sortedNext = [...next].sort()
      const sortedCur = [...cur].sort()
      if (
        sortedNext.length !== sortedCur.length ||
        sortedNext.some((v, i) => v !== sortedCur[i])
      ) {
        throw new HTTPException(400, { message: 'List each provider in use once' })
      }
      setSetting(runtime.db, ORDER_SETTING, next.length > 0 ? next.join(',') : null)
      return c.json(buildServerSettings(runtime, true), 200)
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
        200: {
          description: 'Updated auto-analyze toggle',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { enabled } = c.req.valid('json')
      setSetting(runtime.db, AI_AUTO_ANALYZE_SETTING, enabled ? 'on' : null)
      return c.json(buildServerSettings(runtime, true), 200)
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
                disabled_purposes: z.array(z.string()).nullable().optional(),
                purpose_models: z
                  .record(z.string(), PurposeModelSchema.nullable())
                  .nullable()
                  .optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated AI feature routing',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Invalid purpose model choice',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const validSet = new Set<string>(TOGGLEABLE_PURPOSES)
      if (body.disabled_purposes != null) {
        const disabledSet = new Set(body.disabled_purposes)
        const ordered = TOGGLEABLE_PURPOSES.filter((p) => disabledSet.has(p))
        setSetting(
          runtime.db,
          DISABLED_PURPOSES_SETTING,
          ordered.length > 0 ? ordered.join(',') : null,
        )
      }
      if (body.purpose_models != null) {
        const cleaned: Record<string, { provider: string; model: string }> = {}
        for (const [purpose, choice] of Object.entries(body.purpose_models)) {
          if (!validSet.has(purpose) || choice == null) continue
          requireValidProvider(choice.provider)
          const model = choice.model.trim()
          if (!model) continue
          const saved = modelsFor(runtime, choice.provider)
          if (saved.length > 0 && !saved.includes(model)) {
            throw new HTTPException(400, {
              message: `Model '${model}' is not saved for ${choice.provider}`,
            })
          }
          cleaned[purpose] = { provider: choice.provider, model }
        }
        setPurposeModels(runtime.db, cleaned)
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/settings/llm/calls',
      request: {
        query: z.object({
          page: z.coerce.number().int().min(1).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(10),
        }),
      },
      responses: {
        200: {
          description: 'Recent LLM call log (last 24 hours)',
          content: { 'application/json': { schema: LlmActivitySchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { page: rawPage, limit } = c.req.valid('query')
      const nowMs = Date.now()
      const sinceDay = new Date(nowMs - 24 * 3600 * 1000).toISOString()
      const sinceHour = new Date(nowMs - 3600 * 1000).toISOString()

      const countSince = (sinceIso: string, failed = false): number => {
        const cond = failed
          ? and(gte(llmCalls.created_at, sinceIso), isNotNull(llmCalls.error))
          : gte(llmCalls.created_at, sinceIso)
        const row = runtime.db
          .select({ c: sql<number>`count(*)` })
          .from(llmCalls)
          .where(cond)
          .get()
        return Number(row?.c ?? 0)
      }

      const total = countSince(sinceDay)
      const totalPages = Math.max(1, Math.ceil(total / limit))
      const page = total > 0 ? Math.min(rawPage, totalPages) : 1
      const offset = (page - 1) * limit

      const rows = runtime.db
        .select({
          call: llmCalls,
          display_name: users.display_name,
        })
        .from(llmCalls)
        .leftJoin(users, eq(users.id, llmCalls.user_id))
        .where(gte(llmCalls.created_at, sinceDay))
        .orderBy(desc(llmCalls.id))
        .offset(offset)
        .limit(limit)
        .all()

      return c.json(
        {
          total,
          page,
          total_pages: totalPages,
          last_hour: countSince(sinceHour),
          last_day: total,
          failed_last_day: countSince(sinceDay, true),
          calls: rows.map(({ call, display_name }) => ({
            id: call.id,
            created_at: call.created_at,
            purpose: call.purpose,
            provider: call.provider,
            model: call.model,
            user: display_name ?? null,
            system: call.system,
            prompt: call.prompt,
            reply: call.reply,
            error: call.error,
            duration_ms: call.duration_ms,
          })),
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/llm/{provider}/default-model',
      request: {
        params: z.object({ provider: z.string() }),
        body: { content: { 'application/json': { schema: z.object({ model: z.string().min(1).max(200) }) } } },
      },
      responses: {
        200: {
          description: 'Updated default model for provider',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Unknown provider or unsaved model',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { provider } = c.req.valid('param')
      requireValidProvider(provider)
      const model = c.req.valid('json').model.trim()
      const saved = modelsFor(runtime, provider)
      if (!saved.includes(model)) {
        throw new HTTPException(400, { message: `Model '${model}' is not saved for ${provider}` })
      }
      if (isOpenAiProvider(provider)) {
        const eps = getOpenAiEndpoints(runtime).map((ep) =>
          ep.id === provider ? { ...ep, model } : ep,
        )
        saveOpenAiEndpoints(runtime, eps)
      } else {
        const key = modelSettingKeyFor(provider)
        if (key) setSetting(runtime.db, key, model)
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/llm/{provider}/models',
      request: {
        params: z.object({ provider: z.string() }),
        query: z.object({ model: z.string().min(1).max(200) }),
      },
      responses: {
        200: {
          description: 'Removed saved model',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Cannot remove last active model',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        404: {
          description: 'Model not saved',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { provider } = c.req.valid('param')
      requireValidProvider(provider)
      const target = c.req.valid('query').model.trim()
      const saved = modelsFor(runtime, provider)
      if (!saved.includes(target)) {
        throw new HTTPException(404, { message: `Model '${target}' is not saved for ${provider}` })
      }
      if (saved.length <= 1 && llmOrder(runtime.db).includes(provider)) {
        throw new HTTPException(400, {
          message:
            'Cannot remove the last model while this provider is in use; turn the provider off instead',
        })
      }
      const remaining = saved.filter((m) => m !== target)
      if (isOpenAiProvider(provider)) {
        const eps = getOpenAiEndpoints(runtime).map((ep) =>
          ep.id === provider
            ? {
                ...ep,
                models: remaining,
                model: ep.model === target ? (remaining[0] ?? '') : ep.model,
              }
            : ep,
        )
        saveOpenAiEndpoints(runtime, eps)
      } else {
        setModelsFor(runtime.db, provider, remaining)
        const key = modelSettingKeyFor(provider)
        if (key && getSetting(runtime.db, key) === target) {
          setSetting(runtime.db, key, remaining[0] ?? null)
        }
      }
      const currentOverrides = purposeModels(runtime.db)
      const cleaned: Record<string, { provider: string; model: string }> = {}
      let changed = false
      for (const [purpose, entry] of Object.entries(currentOverrides)) {
        if (entry.provider === provider && entry.model === target) {
          changed = true
        } else {
          cleaned[purpose] = entry
        }
      }
      if (changed) setPurposeModels(runtime.db, cleaned)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/llm/openai-endpoints/{endpoint_id}',
      request: { params: z.object({ endpoint_id: z.string() }) },
      responses: {
        200: {
          description: 'Deleted OpenAI-compatible endpoint',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Invalid endpoint ID',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        404: {
          description: 'Endpoint not found',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { endpoint_id } = c.req.valid('param')
      if (!isOpenAiProvider(endpoint_id)) {
        throw new HTTPException(400, { message: `Invalid endpoint '${endpoint_id}'` })
      }
      const eps = getOpenAiEndpoints(runtime)
      const remaining = eps.filter((ep) => ep.id !== endpoint_id)
      if (remaining.length === eps.length) {
        throw new HTTPException(404, { message: `Endpoint '${endpoint_id}' not found` })
      }
      saveOpenAiEndpoints(runtime, remaining)
      const order = llmOrder(runtime.db).filter((id) => id !== endpoint_id)
      setSetting(runtime.db, ORDER_SETTING, order.length > 0 ? order.join(',') : null)
      const currentOverrides = purposeModels(runtime.db)
      const cleaned: Record<string, { provider: string; model: string }> = {}
      let changed = false
      for (const [purpose, entry] of Object.entries(currentOverrides)) {
        if (entry.provider === endpoint_id) changed = true
        else cleaned[purpose] = entry
      }
      if (changed) setPurposeModels(runtime.db, cleaned)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/llm/{provider}',
      request: { params: z.object({ provider: z.string() }) },
      responses: {
        200: {
          description: 'Stopped using LLM provider (settings retained)',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Unknown provider',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { provider } = c.req.valid('param')
      requireValidProvider(provider)
      const order = llmOrder(runtime.db).filter((id) => id !== provider)
      setSetting(runtime.db, ORDER_SETTING, order.length > 0 ? order.join(',') : null)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/settings/llm/on-device/status',
      responses: {
        200: {
          description: 'Availability of optional on-device AI runtime (Gemini Nano / Apple Foundation Models)',
          content: {
            'application/json': {
              schema: z.object({
                available: z.boolean(),
                engine: z.string(),
                model: z.string().nullable(),
                reason: z.string().nullable(),
              }),
            },
          },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      if (!runtime.onDeviceLlm) {
        return c.json(
          {
            available: false,
            engine: 'On-device AI',
            model: null,
            reason: 'On-device AI is only supported on compatible mobile devices in Local mode.',
          },
          200,
        )
      }
      try {
        const status = await runtime.onDeviceLlm.isAvailable()
        return c.json(
          {
            available: Boolean(status.available),
            engine: status.engine || 'On-device AI',
            model: status.model ?? null,
            reason: status.reason ?? null,
          },
          200,
        )
      } catch (err) {
        return c.json(
          {
            available: false,
            engine: 'On-device AI',
            model: null,
            reason: err instanceof Error ? err.message : String(err),
          },
          200,
        )
      }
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
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: {
          description: 'Invalid provider settings or test prompt failed',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const { db } = runtime
      requireValidProvider(body.provider)

      if (body.provider === 'on_device') {
        if (!runtime.onDeviceLlm) {
          throw new HTTPException(400, {
            message: 'On-device AI is not available on this device.',
          })
        }
        const status = await runtime.onDeviceLlm.isAvailable()
        if (!status.available) {
          throw new HTTPException(400, {
            message: status.reason || `${status.engine} is not available on this device.`,
          })
        }
        const model = (body.model ?? '').trim() || status.model || 'on-device-default'
        try {
          const testProvider = makeTestProvider(runtime, 'on_device', model, {})
          const reply = await testProvider.generate('Answer with one word.', 'Say OK.')
          if (!reply.trim()) {
            throw new LlmError('The on-device model returned an empty answer')
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          throw new HTTPException(400, { message: `Test failed: ${message}` })
        }
        setSetting(db, ON_DEVICE_MODEL_SETTING, model)
        const order = llmOrder(db)
        if (!order.includes('on_device')) {
          order.push('on_device')
          setSetting(db, ORDER_SETTING, order.join(','))
        }
        return c.json(buildServerSettings(runtime, true), 200)
      }

      const isOpenAi = isOpenAiProvider(body.provider)
      const eps = isOpenAi ? getOpenAiEndpoints(runtime) : []
      const existingEp =
        isOpenAi && !body.create_new_openai
          ? eps.find((ep) => ep.id === body.provider)
          : undefined

      const rawGemini = getSetting(db, GEMINI_KEY_SETTING)
      const rawClaude = getSetting(db, CLAUDE_KEY_SETTING)
      const geminiKey =
        cleanApiKey(body.gemini_api_key) ||
        (rawGemini ? cleanApiKey(runtime.secrets.decrypt(rawGemini)) : '')
      const storedOpenAiUrl = existingEp
        ? cleanOpenAiBaseUrl(existingEp.base_url) || DEFAULT_OPENAI_URL
        : DEFAULT_OPENAI_URL
      const openAiUrl = cleanOpenAiBaseUrl(body.openai_base_url) || storedOpenAiUrl
      const providedOpenAiKey = cleanApiKey(body.openai_api_key)
      const openAiKey =
        providedOpenAiKey || (existingEp && openAiUrl === storedOpenAiUrl ? existingEp.api_key : '')
      const claudeKey =
        cleanApiKey(body.claude_api_key) ||
        (rawClaude ? cleanApiKey(runtime.secrets.decrypt(rawClaude)) : '')
      const ollamaUrl = (body.ollama_url ?? '').trim().replace(/\/+$/, '') || getSetting(db, OLLAMA_URL_SETTING)

      const defaultModel = isOpenAi
        ? defaultOpenAiModelFor(openAiUrl)
        : body.provider === 'gemini'
          ? DEFAULT_GEMINI_MODEL
          : body.provider === 'claude'
            ? DEFAULT_CLAUDE_MODEL
            : ''
      const requestedModel =
        body.model ??
        (body.provider === 'ollama'
          ? body.ollama_model
          : body.provider === 'gemini'
            ? body.gemini_model
            : body.provider === 'claude'
              ? body.claude_model
              : body.openai_model)
      const model = (requestedModel ?? '').trim() || defaultModel

      if (body.provider === 'ollama' && !(ollamaUrl && model)) {
        throw new HTTPException(400, { message: 'Enter the Ollama URL and a model name' })
      }
      if (body.provider === 'gemini' && !geminiKey) {
        throw new HTTPException(400, { message: 'Enter a Gemini API key' })
      }
      if (isOpenAi) {
        const lowerUrl = openAiUrl.toLowerCase()
        if (lowerUrl.includes('openrouter.ai')) {
          if (!openAiKey) {
            throw new HTTPException(400, {
              message: 'Enter an OpenRouter API key (from openrouter.ai/settings/keys)',
            })
          }
          if (!openAiKey.startsWith('sk-or-')) {
            throw new HTTPException(400, {
              message:
                "OpenRouter API keys start with 'sk-or-' (create one at openrouter.ai/settings/keys)",
            })
          }
        } else if (
          lowerUrl.includes('api.openai.com') ||
          lowerUrl.includes('api.groq.com') ||
          lowerUrl.includes('api.mistral.ai')
        ) {
          if (!openAiKey) throw new HTTPException(400, { message: 'Enter an API key' })
        } else if (!(openAiKey || body.openai_base_url)) {
          throw new HTTPException(400, { message: 'Enter an API key or custom base URL' })
        }
      }
      if (body.provider === 'claude' && !claudeKey) {
        throw new HTTPException(400, { message: 'Enter an Anthropic API key' })
      }

      let targetProvider = body.provider
      if (isOpenAi && (body.create_new_openai || !existingEp)) {
        const existingIds = new Set(eps.map((e) => e.id))
        if (body.create_new_openai || existingIds.has(targetProvider)) {
          targetProvider = makeOpenAiEndpointId(body.openai_name ?? '', openAiUrl, existingIds)
        }
      }

      try {
        const testProvider = makeTestProvider(runtime, targetProvider, model, {
          ollamaUrl,
          geminiApiKey: geminiKey,
          openaiUrl: openAiUrl,
          openaiApiKey: openAiKey,
          claudeApiKey: claudeKey,
        })
        const reply = await testProvider.generate('Answer with one word.', 'Say OK.')
        if (!reply.trim()) {
          throw new LlmError('The model returned an empty answer')
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        throw new HTTPException(400, { message: `Test failed: ${message}` })
      }

      if (isOpenAi) {
        const urlChanged = Boolean(existingEp && openAiUrl !== storedOpenAiUrl)
        const epName =
          (body.openai_name ?? '').trim() ||
          (existingEp && !urlChanged ? existingEp.name : inferOpenAiName(openAiUrl))
        if (!existingEp) {
          eps.push({
            id: targetProvider,
            name: epName,
            base_url: openAiUrl,
            api_key: openAiKey,
            model,
            models: [model],
          })
        } else {
          const existingModels = urlChanged ? [] : [...existingEp.models]
          if (!existingModels.includes(model)) existingModels.push(model)
          const newDefault =
            body.set_as_default || urlChanged || !existingEp.model ? model : existingEp.model
          for (let i = 0; i < eps.length; i++) {
            if (eps[i]!.id === existingEp.id) {
              eps[i] = {
                ...eps[i]!,
                name: epName,
                base_url: openAiUrl,
                api_key: openAiKey ? openAiKey : urlChanged ? '' : eps[i]!.api_key,
                model: newDefault,
                models: existingModels,
              }
              break
            }
          }
          if (urlChanged) {
            const curOverrides = purposeModels(db)
            const cleaned: Record<string, { provider: string; model: string }> = {}
            let changed = false
            for (const [purpose, entry] of Object.entries(curOverrides)) {
              if (entry.provider === existingEp.id && !existingModels.includes(entry.model)) {
                changed = true
              } else {
                cleaned[purpose] = entry
              }
            }
            if (changed) setPurposeModels(db, cleaned)
          }
        }
        saveOpenAiEndpoints(runtime, eps)
      } else {
        if (body.provider === 'ollama') {
          setSetting(db, OLLAMA_URL_SETTING, ollamaUrl)
          if (body.clear_ollama_web_search_api_key) {
            setSetting(db, OLLAMA_WEB_SEARCH_KEY_SETTING, null)
          } else if (body.ollama_web_search_api_key?.trim()) {
            setSetting(
              db,
              OLLAMA_WEB_SEARCH_KEY_SETTING,
              runtime.secrets.encrypt(body.ollama_web_search_api_key.trim()),
            )
          }
          if (body.ollama_searxng_url !== undefined) {
            const clean = (body.ollama_searxng_url ?? '').trim().replace(/\/+$/, '')
            setSetting(db, OLLAMA_SEARXNG_URL_SETTING, clean || null)
          }
        } else if (body.provider === 'gemini') {
          setSetting(db, GEMINI_KEY_SETTING, runtime.secrets.encrypt(geminiKey))
        } else {
          setSetting(db, CLAUDE_KEY_SETTING, runtime.secrets.encrypt(claudeKey))
        }

        const existingModels = modelsFor(runtime, body.provider)
        if (!existingModels.includes(model)) existingModels.push(model)
        setModelsFor(db, body.provider, existingModels)
        const modelKey = modelSettingKeyFor(body.provider)
        if (modelKey && (body.set_as_default || !getSetting(db, modelKey))) {
          setSetting(db, modelKey, model)
        }
      }

      const order = llmOrder(db)
      if (!order.includes(targetProvider)) {
        order.push(targetProvider)
        setSetting(db, ORDER_SETTING, order.join(','))
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  return app
}
