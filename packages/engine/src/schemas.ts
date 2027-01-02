import { z } from '@hono/zod-openapi'
import {
  normalizeFamilyWatchability,
  type TmdbClient,
} from '@iwanttowatch/core'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from './context'
import { getTmdbClient } from './context'
import type { TitleRow, UserRow } from './db'
import { normalizeAudienceReception } from './services/reception'

export const ErrorSchema = z.object({
  detail: z.string(),
})

/** Nullable wrapper for a named `.openapi('Name')` schema that emits OpenAPI 3.1 `{ anyOf: [$ref, { type: 'null' }] }` without mutating the registered component. */
export function nullableRef<T extends z.ZodTypeAny>(schema: T) {
  return z.union([schema, z.null()])
}

export const LanguageCodeSchema = z.string().regex(/^[a-z]{2,3}$/)
export const RegionCodeSchema = z.string().regex(/^[A-Z]{2}$/)
export const BirthYearSchema = z.number().int().min(1900).max(2100)
export const MediaTypeSchema = z.enum(['movie', 'tv'])
export const ItemBadgeTypeSchema = z.enum([
  'movie',
  'web_series',
  'documentary',
  'docuseries',
  'standup',
  'concert',
])
export const ContentTypeSchema = z.enum([
  'movies',
  'series',
  'documentaries',
  'standup',
  'concerts',
  'all',
])
export const ReactionSchema = z.enum(['disliked', 'okay', 'liked', 'loved'])
export const FeedbackKindSchema = z.enum(['up', 'down', 'dismissed', 'snoozed', 'seen'])

export const PersonRefSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  profile_path: z.string().nullable().optional(),
})

export const ImdbScoreSchema = z.object({
  id: z.string(),
  rating: z.number(),
  votes: z.number().int(),
})

export const OfferSchema = z.object({
  provider_id: z.number().int(),
  name: z.string(),
  logo_path: z.string().nullable(),
  kind: z.enum(['flatrate', 'free', 'ads', 'rent', 'buy']),
})

export const TitleAvailabilitySchema = z
  .object({
    tmdb_id: z.number().int(),
    on_jellyfin: z.boolean(),
    offers: z.array(OfferSchema),
    other_offers: z.array(OfferSchema),
    link: z.string().nullable(),
    checked_at: z.string().nullable(),
    stale: z.boolean(),
    in_theaters: z.boolean(),
  })
  .openapi('TitleAvailability')

export const ContentAdvisoryItemSchema = z
  .object({
    level: z.enum(['none', 'mild', 'moderate', 'severe', 'unknown']),
    note: z.string().default(''),
  })
  .openapi('ContentAdvisoryItem')

export const FamilyWatchabilitySchema = z
  .object({
    score: z.number().int().min(1).max(10),
    recommended_age: z.string().nullable(),
    summary: z.string(),
    sex_nudity: ContentAdvisoryItemSchema,
    violence_gore: ContentAdvisoryItemSchema,
    profanity: ContentAdvisoryItemSchema,
    substances: ContentAdvisoryItemSchema,
    frightening: ContentAdvisoryItemSchema,
  })
  .openapi('FamilyWatchability')

export const AudienceReceptionSchema = z
  .object({
    consensus: z.enum(['acclaimed', 'positive', 'mixed', 'divisive', 'negative', 'insufficient']),
    summary: z.string(),
    praised: z.array(z.string()),
    criticisms: z.array(z.string()),
    best_for: z.string(),
    review_count: z.number().int(),
    web_grounded: z.boolean(),
  })
  .openapi('AudienceReception')

export const ClashHypothesisSchema = z
  .object({
    id: z.string(),
    question: z.string(),
    kind: z.string(),
    tag_id: z.string().nullable().default(null),
    feature_key: z.string().nullable().default(null),
    answer: z.boolean().nullable().default(null),
    effect: z.string().nullable().default(null),
  })
  .openapi('ClashHypothesis')

export const TmdbReviewSchema = z.object({
  id: z.string(),
  author: z.string(),
  rating: z.number().nullable(),
  content: z.string(),
  created_at: z.string().nullable(),
  url: z.string().nullable(),
})

export const TitleCollectionSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
  })
  .openapi('TitleCollection')

export const LanguageCountSchema = z
  .object({
    language: z.string(),
    count: z.number().int(),
  })
  .openapi('LanguageCount')

export const PlatformCountSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    logo_path: z.string().nullable(),
    count: z.number().int(),
    free: z.boolean().default(false),
  })
  .openapi('PlatformCount')

export const CandidateSchema = z
  .object({
    media_type: MediaTypeSchema.optional(),
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    votes: z.number().int().optional(),
    why: z.string().nullable().optional(),
  })
  .openapi('Candidate')

export const RadarrMovieStatusSchema = z
  .object({
    configured: z.boolean(),
    movie_id: z.number().int().nullable(),
    title: z.string().nullable(),
    has_file: z.boolean().default(false),
    monitored: z.boolean().default(false),
    is_available: z.boolean().default(false),
    status: z.string().nullable(),
    radarr_url: z.string().nullable(),
    error: z.string().nullable(),
  })
  .openapi('RadarrMovieStatus')

export function imdbScoreOf(
  title: Pick<TitleRow, 'imdb_id' | 'imdb_rating' | 'imdb_votes'>,
): { id: string; rating: number; votes: number } | null {
  if (!title.imdb_id || title.imdb_rating == null || !title.imdb_votes) return null
  return { id: title.imdb_id, rating: title.imdb_rating, votes: title.imdb_votes }
}

export function familyWatchabilityOut(raw: unknown) {
  return normalizeFamilyWatchability(raw)
}

export function audienceReceptionOut(raw: unknown) {
  return normalizeAudienceReception(raw)
}

export const MeSchema = z
  .object({
    id: z.number().int(),
    username: z.string(),
    display_name: z.string(),
    is_admin: z.boolean(),
    region: z.string(),
    languages: z.array(z.string()),
    subscriptions: z.array(z.number().int()),
    show_rent_buy: z.boolean(),
    show_continue_watching: z.boolean(),
    birth_year: z.number().int().nullable(),
    is_child: z.boolean(),
    max_certificate: z.string().nullable(),
    default_content_type: z.string(),
    recently_added_days: z.number().int(),
  })
  .openapi('Me')

export type MeOut = z.infer<typeof MeSchema>

export function userToMe(user: UserRow): MeOut {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    is_admin: user.is_admin,
    region: user.region,
    languages: user.languages ?? [],
    subscriptions: user.subscriptions ?? [],
    show_rent_buy: user.show_rent_buy,
    show_continue_watching: user.show_continue_watching,
    birth_year: user.birth_year ?? null,
    is_child: user.is_child,
    max_certificate: user.max_certificate ?? null,
    default_content_type: user.default_content_type,
    recently_added_days: user.recently_added_days,
  }
}

export const PurposeModelSchema = z.object({
  provider: z.string().min(1).max(60),
  model: z.string().min(1).max(200),
})

export const OpenAIEndpointOutSchema = z.object({
  id: z.string(),
  name: z.string(),
  base_url: z.string(),
  configured: z.boolean(),
  model: z.string().nullable(),
  models: z.array(z.string()),
})

export const LlmSettingsSchema = z.object({
  order: z.array(z.string()),
  ollama_url: z.string().nullable(),
  ollama_model: z.string().nullable(),
  ollama_models: z.array(z.string()),
  ollama_web_search_configured: z.boolean(),
  ollama_searxng_url: z.string().nullable(),
  gemini_configured: z.boolean(),
  gemini_model: z.string().nullable(),
  gemini_models: z.array(z.string()),
  default_gemini_model: z.string(),
  openai_base_url: z.string().nullable(),
  openai_configured: z.boolean(),
  openai_model: z.string().nullable(),
  openai_models: z.array(z.string()),
  openai_endpoints: z.array(OpenAIEndpointOutSchema),
  default_openai_url: z.string(),
  default_openai_model: z.string(),
  claude_configured: z.boolean(),
  claude_model: z.string().nullable(),
  claude_models: z.array(z.string()),
  default_claude_model: z.string(),
  disabled_purposes: z.array(z.string()),
  purpose_models: z.record(z.string(), PurposeModelSchema),
})

export const JellyfinSettingsSchema = z.object({
  url: z.string().nullable(),
  linked_users: z.number().int(),
  library_movies: z.number().int(),
  unmatched: z.array(z.string()),
  unmatched_count: z.number().int(),
  synced_at: z.string().nullable(),
  error: z.string().nullable(),
  webhook_at: z.string().nullable(),
  webhook_path: z.string().nullable(),
})

export const ImdbSettingsSchema = z.object({
  enabled: z.boolean(),
  updated_at: z.string().nullable(),
  error: z.string().nullable(),
  rated_films: z.number().int(),
})

export const RadarrProfileSchema = z.object({
  id: z.number().int(),
  name: z.string(),
})

export const RadarrRootFolderSchema = z.object({
  id: z.number().int(),
  path: z.string(),
  free_space: z.number().nullable(),
})

export const RadarrSettingsSchema = z.object({
  configured: z.boolean(),
  url: z.string().nullable(),
  quality_profile_id: z.number().int().nullable(),
  root_folder_path: z.string().nullable(),
  minimum_availability: z.string(),
  auto_sync_shortlist: z.boolean(),
  profiles: z.array(RadarrProfileSchema),
  root_folders: z.array(RadarrRootFolderSchema),
  language_root_folders: z.record(z.string(), z.string()),
  error: z.string().nullable(),
})

export const SonarrSettingsSchema = z
  .object({
    configured: z.boolean(),
    url: z.string().nullable(),
    quality_profile_id: z.number().int().nullable(),
    root_folder_path: z.string().nullable(),
    auto_sync_shortlist: z.boolean(),
    profiles: z.array(RadarrProfileSchema),
    root_folders: z.array(RadarrRootFolderSchema),
    language_root_folders: z.record(z.string(), z.string()),
    error: z.string().nullable(),
  })
  .openapi('SonarrSettings')

export const SonarrSeriesStatusSchema = z
  .object({
    configured: z.boolean(),
    in_sonarr: z.boolean(),
    monitored: z.boolean(),
    has_file: z.boolean(),
    sonarr_id: z.number().int().nullable(),
    tvdb_id: z.number().int().nullable(),
    episode_file_count: z.number().int(),
    episode_count: z.number().int(),
    sonarr_url: z.string().nullable(),
    error: z.string().nullable(),
  })
  .openapi('SonarrSeriesStatus')

export const ServerSettingsSchema = z
  .object({
    version: z.string(),
    update_check_enabled: z.boolean(),
    latest_version: z.string().nullable(),
    latest_release_url: z.string().nullable(),
    update_available: z.boolean(),
    update_checked_at: z.string().nullable(),
    tmdb_configured: z.boolean(),
    watchmode_configured: z.boolean(),
    mcp_enabled: z.boolean(),
    home_assistant_enabled: z.boolean(),
    profiling_enabled: z.boolean(),
    ai_auto_analyze: z.boolean(),
    db_compact_enabled: z.boolean(),
    db_compact_days: z.number().int(),
    db_compact_last_at: z.string().nullable(),
    db_size_bytes: z.number().int(),
    llm: LlmSettingsSchema,
    jellyfin: JellyfinSettingsSchema,
    imdb: ImdbSettingsSchema,
    radarr: RadarrSettingsSchema,
    sonarr: SonarrSettingsSchema.optional(),
  })
  .openapi('ServerSettings')

export type ServerSettingsOut = z.infer<typeof ServerSettingsSchema>

export const LlmCallOutSchema = z
  .object({
    id: z.number().int(),
    created_at: z.string(),
    purpose: z.string(),
    provider: z.string(),
    model: z.string(),
    user: z.string().nullable(),
    system: z.string(),
    prompt: z.string(),
    reply: z.string().nullable(),
    error: z.string().nullable(),
    duration_ms: z.number().int(),
  })
  .openapi('LlmCallOut')

export const LlmActivitySchema = z.object({
  total: z.number().int(),
  page: z.number().int(),
  total_pages: z.number().int(),
  last_hour: z.number().int(),
  last_day: z.number().int(),
  failed_last_day: z.number().int(),
  calls: z.array(LlmCallOutSchema),
})

export function requireParentUser(runtime: EngineRuntime, c: Context): UserRow {
  const user = (runtime.resolveParentUser ?? runtime.resolveUser)(c)
  if (!user) {
    throw new HTTPException(401, { message: 'Not signed in' })
  }
  return user
}

export function requireUser(runtime: EngineRuntime, c: Context): UserRow {
  const user = runtime.resolveUser(c)
  if (!user) {
    throw new HTTPException(401, { message: 'Not signed in' })
  }
  return user
}

export function requireAdult(runtime: EngineRuntime, c: Context): UserRow {
  const user = requireUser(runtime, c)
  if (user.is_child) {
    throw new HTTPException(403, { message: 'Not allowed on a child profile' })
  }
  return user
}

export function requireAdmin(runtime: EngineRuntime, c: Context): UserRow {
  const user = requireAdult(runtime, c)
  if (!user.is_admin) {
    throw new HTTPException(403, { message: 'Only an admin can do this' })
  }
  return user
}

export function requireTmdb(runtime: EngineRuntime): TmdbClient {
  const tmdb = getTmdbClient(runtime)
  if (!tmdb) {
    throw new HTTPException(409, { message: 'Add a TMDb API key in Settings first' })
  }
  return tmdb
}

export interface UploadedFile {
  name: string
  size: number
  bytes: () => Promise<Uint8Array>
  text: () => Promise<string>
}

interface BlobLike {
  name?: unknown
  size?: unknown
  arrayBuffer?: () => Promise<ArrayBuffer>
  text?: () => Promise<string>
}

/**
 * Extract an uploaded file from FormData without relying on `instanceof File`,
 * which can fail in React Native / Hermes or polyfilled runtimes.
 */
export function readUploadedFile(form: FormData, field = 'file'): UploadedFile | null {
  const raw = form.get(field) as unknown
  if (!raw || typeof raw !== 'object') return null
  const blob = raw as BlobLike
  if (typeof blob.arrayBuffer !== 'function' && typeof blob.text !== 'function') return null
  const name = typeof blob.name === 'string' && blob.name ? blob.name : 'upload'
  const size = typeof blob.size === 'number' && Number.isFinite(blob.size) ? blob.size : 0
  return {
    name,
    size,
    bytes: async () => {
      if (typeof blob.arrayBuffer === 'function') {
        return new Uint8Array(await blob.arrayBuffer())
      }
      return new TextEncoder().encode(await blob.text!())
    },
    text: async () => {
      if (typeof blob.text === 'function') {
        return await blob.text()
      }
      return new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer!()))
    },
  }
}

export interface ParsedMultipart {
  fields: Record<string, string>
  files: Record<string, UploadedFile>
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function parseRawMultipart(body: Uint8Array, contentType: string): ParsedMultipart {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
  if (!boundary) return { fields: {}, files: {} }

  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const delimiter = encoder.encode(`--${boundary}`)
  const headerSep = encoder.encode('\r\n\r\n')

  const fields: Record<string, string> = {}
  const files: Record<string, UploadedFile> = {}

  let pos = indexOfBytes(body, delimiter, 0)
  while (pos !== -1) {
    pos += delimiter.length
    if (body[pos] === 45 && body[pos + 1] === 45) break // "--" end marker
    if (body[pos] === 13 && body[pos + 1] === 10) pos += 2 // CRLF

    const next = indexOfBytes(body, delimiter, pos)
    if (next === -1) break

    const part = body.subarray(pos, next >= 2 && body[next - 2] === 13 && body[next - 1] === 10 ? next - 2 : next)
    const sepIdx = indexOfBytes(part, headerSep, 0)
    if (sepIdx !== -1) {
      const headersText = decoder.decode(part.subarray(0, sepIdx))
      const payload = part.slice(sepIdx + 4)
      const disp = headersText
        .split('\r\n')
        .find((line) => line.toLowerCase().startsWith('content-disposition:'))
      const nameMatch = disp?.match(/\bname="([^"]+)"/)
      const fileMatch = disp?.match(/\bfilename="([^"]*)"/)
      const fieldName = nameMatch?.[1]
      if (fieldName) {
        if (fileMatch) {
          const fileName = fileMatch[1] || 'upload'
          files[fieldName] = {
            name: fileName,
            size: payload.byteLength,
            bytes: async () => payload,
            text: async () => decoder.decode(payload),
          }
        } else {
          fields[fieldName] = decoder.decode(payload)
        }
      }
    }
    pos = next
  }

  return { fields, files }
}

/**
 * Parse a `multipart/form-data` request safely across Node, web browsers, and React Native Hermes.
 * Uses native `c.req.formData()` when available and falls back to a pure-TS RFC 2046 parser.
 */
export async function readMultipartForm(c: Context): Promise<ParsedMultipart> {
  const contentType = c.req.header('content-type') ?? ''
  if (typeof c.req.raw?.formData === 'function') {
    try {
      const form = await c.req.formData()
      const fields: Record<string, string> = {}
      const files: Record<string, UploadedFile> = {}
      form.forEach((val, key) => {
        if (typeof val === 'string') {
          fields[key] = val
        } else {
          const uploaded = readUploadedFile(form, key)
          if (uploaded) files[key] = uploaded
        }
      })
      if (Object.keys(fields).length > 0 || Object.keys(files).length > 0) {
        return { fields, files }
      }
    } catch {
      // Fall through to raw RFC 2046 parser (e.g. Hermes whatwg-fetch polyfill)
    }
  }
  const buf = new Uint8Array(await c.req.arrayBuffer())
  return parseRawMultipart(buf, contentType)
}

