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

export const LanguageCodeSchema = z.string().regex(/^[a-z]{2,3}$/)
export const RegionCodeSchema = z.string().regex(/^[A-Z]{2}$/)
export const BirthYearSchema = z.number().int().min(1900).max(2100)
export const ReactionSchema = z.enum(['disliked', 'okay', 'liked', 'loved'])
export const FeedbackKindSchema = z.enum(['up', 'down', 'dismissed', 'snoozed'])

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

export const TitleAvailabilitySchema = z.object({
  tmdb_id: z.number().int(),
  on_jellyfin: z.boolean(),
  offers: z.array(OfferSchema),
  other_offers: z.array(OfferSchema),
  link: z.string().nullable(),
  checked_at: z.string().nullable(),
  stale: z.boolean(),
  in_theaters: z.boolean(),
})

export const ContentAdvisoryItemSchema = z.object({
  level: z.enum(['none', 'mild', 'moderate', 'severe', 'unknown']),
  note: z.string().default(''),
})

export const FamilyWatchabilitySchema = z.object({
  score: z.number().int().min(1).max(10),
  recommended_age: z.string().nullable(),
  summary: z.string(),
  sex_nudity: ContentAdvisoryItemSchema,
  violence_gore: ContentAdvisoryItemSchema,
  profanity: ContentAdvisoryItemSchema,
  substances: ContentAdvisoryItemSchema,
  frightening: ContentAdvisoryItemSchema,
})

export const AudienceReceptionSchema = z.object({
  consensus: z.enum(['acclaimed', 'positive', 'mixed', 'divisive', 'negative', 'insufficient']),
  summary: z.string(),
  praised: z.array(z.string()),
  criticisms: z.array(z.string()),
  best_for: z.string(),
  review_count: z.number().int(),
  web_grounded: z.boolean(),
})

export const ClashHypothesisSchema = z.object({
  id: z.string(),
  question: z.string(),
  kind: z.string(),
  tag_id: z.string().nullable().default(null),
  feature_key: z.string().nullable().default(null),
  answer: z.boolean().nullable().default(null),
  effect: z.string().nullable().default(null),
})

export const TmdbReviewSchema = z.object({
  id: z.string(),
  author: z.string(),
  rating: z.number().nullable(),
  content: z.string(),
  created_at: z.string().nullable(),
  url: z.string().nullable(),
})

export const TitleCollectionSchema = z.object({
  id: z.number().int(),
  name: z.string(),
})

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

export function requireUser(runtime: EngineRuntime, c: Context): UserRow {
  const user = runtime.resolveUser(c)
  if (!user) {
    throw new HTTPException(401, { message: 'Sign in required' })
  }
  return user
}

export function requireAdult(runtime: EngineRuntime, c: Context): UserRow {
  const user = requireUser(runtime, c)
  if (user.is_child) {
    throw new HTTPException(403, { message: 'Only adult profiles can do this' })
  }
  return user
}

export function requireAdmin(runtime: EngineRuntime, c: Context): UserRow {
  const user = requireAdult(runtime, c)
  if (!user.is_admin) {
    throw new HTTPException(403, { message: 'Admin access required' })
  }
  return user
}

export function requireTmdb(runtime: EngineRuntime): TmdbClient {
  const tmdb = getTmdbClient(runtime)
  if (!tmdb) {
    throw new HTTPException(503, { message: 'Add a TMDb API key in Settings first' })
  }
  return tmdb
}
