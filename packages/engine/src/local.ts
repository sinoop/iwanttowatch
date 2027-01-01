/**
 * Pure TypeScript in-process Hono host for Standalone Local Mode (mobile / offline).
 * Zero Node-only dependencies — runs identically on React Native (expo-sqlite) and in Vitest.
 */

import { OpenAPIHono, z } from '@hono/zod-openapi'
import { TmdbClient, cleanApiKey, type OnDeviceLlmBridge } from '@iwanttowatch/core'
import { and, asc, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { createEngineApp } from './app'
import { LOCAL_CAPABILITIES, createEngineRuntime, type EngineRuntime } from './context'
import {
  setSetting,
  users,
  utcnowIso,
  type EngineDb,
  type SecretCodec,
  type UserRow,
} from './db'
import {
  LanguageCodeSchema,
  RegionCodeSchema,
  requireParentUser,
  requireUser,
  userToMe,
} from './schemas'
import { TMDB_API_KEY_SETTING } from './services/catalog'
import { buildFeed, rescoreFeed } from './services/feed'
import { runImportJob } from './services/imports'

const LOCAL_ORIGIN = 'http://local.iwanttowatch'

const LocalSetupBodySchema = z.object({
  display_name: z.string().trim().min(1).max(128).optional().default('Me'),
  username: z.string().trim().min(1).max(64).optional().default('local'),
  password: z.string().max(256).optional(),
  region: RegionCodeSchema.default('IN'),
  languages: z.array(LanguageCodeSchema).max(20).default([]),
  tmdb_api_key: z.string().max(500).nullable().optional(),
})

export interface CreateLocalEngineOptions {
  db: EngineDb
  secrets?: SecretCodec
  version?: string
  tmdbBaseUrl?: string
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  /** Debounce delay in ms before running in-process feed rescore/build (default 400ms). */
  rescoreDebounceMs?: number
  /** Optional platform bridge for on-device LLM (Gemini Nano / Apple Foundation Models). */
  onDeviceLlm?: OnDeviceLlmBridge
}

export interface LocalEngineHost {
  app: OpenAPIHono
  runtime: EngineRuntime
  /** Drop-in `fetch` implementation for `@iwanttowatch/api-client`'s `createApiClient`. */
  fetch: typeof fetch
  /** Await any pending debounced feed builds or async import jobs (primarily for tests). */
  flushBackgroundTasks: () => Promise<void>
}

export function createLocalEngineApp(options: CreateLocalEngineOptions): LocalEngineHost {
  let activeChildId: number | null = null
  const debounceMs = options.rescoreDebounceMs ?? 400

  const getAdultUser = (): UserRow | null =>
    options.db
      .select()
      .from(users)
      .where(eq(users.is_child, false))
      .orderBy(asc(users.id))
      .get() ?? null

  const resolveUser = (): UserRow | null => {
    const adult = getAdultUser()
    if (!adult) return null
    if (activeChildId !== null) {
      const child = options.db
        .select()
        .from(users)
        .where(and(eq(users.id, activeChildId), eq(users.is_child, true)))
        .get()
      if (child) return child
      activeChildId = null
    }
    return adult
  }

  // Coalesced in-process task runner for feed refreshes and imports.
  const pendingModes = new Map<number, 'build' | 'rescore'>()
  const pendingTimers = new Map<number, ReturnType<typeof setTimeout>>()
  const inFlightUsers = new Set<number>()
  const activePromises = new Set<Promise<void>>()

  let runtime!: EngineRuntime

  const track = (p: Promise<void>) => {
    activePromises.add(p)
    void p.finally(() => activePromises.delete(p))
  }

  const runUserRefresh = async (userId: number) => {
    if (inFlightUsers.has(userId)) return
    const mode = pendingModes.get(userId)
    if (!mode) return
    pendingModes.delete(userId)
    inFlightUsers.add(userId)
    try {
      if (mode === 'build') {
        await buildFeed(runtime, userId)
      } else {
        rescoreFeed(runtime.db, userId)
      }
    } catch {
      // Feed errors are persisted on feed_builds by buildFeed; keep local app responsive.
    } finally {
      inFlightUsers.delete(userId)
      if (pendingModes.has(userId)) {
        track(runUserRefresh(userId))
      }
    }
  }

  const scheduleFeedRefresh = (userId: number, mode: 'build' | 'rescore') => {
    const existing = pendingModes.get(userId)
    pendingModes.set(userId, existing === 'build' || mode === 'build' ? 'build' : 'rescore')

    const oldTimer = pendingTimers.get(userId)
    if (oldTimer) clearTimeout(oldTimer)

    if (debounceMs <= 0) {
      pendingTimers.delete(userId)
      track(runUserRefresh(userId))
      return
    }

    const timer = setTimeout(() => {
      pendingTimers.delete(userId)
      track(runUserRefresh(userId))
    }, debounceMs)
    pendingTimers.set(userId, timer)
  }

  const scheduleImportJob = (jobId: number) => {
    const p = runImportJob(runtime, jobId).catch(() => {
      // Import errors are persisted on import_jobs by runImportJob.
    })
    track(p)
  }

  runtime = createEngineRuntime({
    db: options.db,
    secrets: options.secrets,
    version: options.version ?? '0.1.1',
    tmdbBaseUrl: options.tmdbBaseUrl,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    rateLimitPerSecond: options.rateLimitPerSecond,
    onDeviceLlm: options.onDeviceLlm,
    capabilities: LOCAL_CAPABILITIES,
    resolveUser: () => resolveUser(),
    resolveParentUser: () => getAdultUser(),
    onFeedRefreshRequested: scheduleFeedRefresh,
    onImportCreated: scheduleImportJob,
    onChildDeleted: (childId) => {
      if (activeChildId === childId) activeChildId = null
    },
    getServerSettingsExtras: () => ({
      update_check_enabled: false,
      latest_version: null,
      latest_release_url: null,
      update_available: false,
      update_checked_at: null,
    }),
  })

  const app = createEngineApp(runtime)

  app.get('/api/v1/setup', (c) => {
    return c.json({ complete: getAdultUser() !== null, jellyfin_login: false }, 200)
  })

  app.post('/api/v1/setup', async (c) => {
    if (getAdultUser() !== null) {
      throw new HTTPException(409, { message: 'Setup is already complete' })
    }
    const raw = await c.req.json().catch(() => ({}))
    const parsed = LocalSetupBodySchema.safeParse(raw)
    if (!parsed.success) {
      throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? 'Invalid setup payload' })
    }
    const body = parsed.data

    // Optional TMDb key validated & stored upfront during local onboarding.
    if (body.tmdb_api_key && body.tmdb_api_key.trim()) {
      const cleaned = cleanApiKey(body.tmdb_api_key)
      const client = new TmdbClient({
        apiKey: cleaned,
        baseUrl: runtime.tmdbBaseUrl,
        fetchFn: runtime.fetchFn,
        sleepFn: runtime.sleepFn,
        rateLimitPerSecond: runtime.rateLimitPerSecond,
      })
      await client.get('/configuration')
      setSetting(runtime.db, TMDB_API_KEY_SETTING, runtime.secrets.encrypt(cleaned))
    }

    const created = runtime.db
      .insert(users)
      .values({
        username: body.username || 'local',
        display_name: body.display_name || 'Me',
        password_hash: null,
        is_admin: true,
        region: body.region,
        languages: body.languages,
        subscriptions: [],
        default_content_type: 'movies',
        recently_added_days: 7,
        show_rent_buy: false,
        show_continue_watching: false,
        is_child: false,
        created_at: utcnowIso(),
      })
      .returning()
      .get()!

    return c.json(userToMe(created), 201)
  })

  app.get('/api/v1/me', (c) => {
    const user = requireUser(runtime, c)
    return c.json(userToMe(user), 200)
  })

  app.post('/api/v1/auth/logout', (c) => {
    activeChildId = null
    return c.json({ ok: true }, 200)
  })

  app.post('/api/v1/children/:child_id/switch', (c) => {
    requireParentUser(runtime, c)
    const childId = Number.parseInt(c.req.param('child_id'), 10)
    if (!Number.isInteger(childId)) {
      throw new HTTPException(400, { message: 'Invalid child profile ID' })
    }
    const child = runtime.db
      .select()
      .from(users)
      .where(and(eq(users.id, childId), eq(users.is_child, true)))
      .get()
    if (!child) {
      throw new HTTPException(404, { message: 'Child profile not found' })
    }
    activeChildId = child.id
    return c.json(userToMe(child), 200)
  })

  app.post('/api/v1/children/exit', (c) => {
    const adult = requireParentUser(runtime, c)
    activeChildId = null
    return c.json(userToMe(adult), 200)
  })

  // Graceful local-mode stubs for server-only endpoints that shared hooks may check.
  app.get('/api/v1/me/in-progress', (c) => {
    requireUser(runtime, c)
    return c.json([], 200)
  })

  app.get('/api/v1/me/rating-prompts', (c) => {
    requireUser(runtime, c)
    return c.json([], 200)
  })

  app.get('/api/v1/me/jellyfin', (c) => {
    requireUser(runtime, c)
    return c.json({ linked: false, jellyfin_username: null, synced_at: null }, 200)
  })

  app.get('/api/v1/together/vote', (c) => {
    requireUser(runtime, c)
    return c.json(null, 200)
  })

  app.get('/api/v1/library/declutter/marked', (c) => {
    requireUser(runtime, c)
    return c.json({ tmdb_ids: [] }, 200)
  })

  app.get('/api/v1/titles/:tmdb_id/radarr', (c) => {
    requireUser(runtime, c)
    return c.json(
      {
        configured: false,
        movie_id: null,
        title: null,
        has_file: false,
        monitored: false,
        is_available: false,
        status: null,
        radarr_url: null,
        error: null,
      },
      200,
    )
  })

  const localFetch: typeof fetch = async (input, init) => {
    if (input instanceof Request) {
      return await app.fetch(input)
    }
    const rawUrl = typeof input === 'string' ? input : input.toString()
    const normalized = rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
      ? rawUrl
      : rawUrl.startsWith('local://')
        ? `${LOCAL_ORIGIN}${rawUrl.slice('local://'.length).replace(/^\/?/, '/')}`
        : `${LOCAL_ORIGIN}${rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`}`
    const request = new Request(normalized, init)
    return await app.fetch(request)
  }

  const flushBackgroundTasks = async () => {
    const timers = Array.from(pendingTimers.entries())
    for (const [userId, timer] of timers) {
      clearTimeout(timer)
      pendingTimers.delete(userId)
      track(runUserRefresh(userId))
    }
    while (activePromises.size > 0) {
      await Promise.all(activePromises)
    }
  }

  return { app, runtime, fetch: localFetch, flushBackgroundTasks }
}
