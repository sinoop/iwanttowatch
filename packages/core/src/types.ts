export interface PersonRef {
  id: number
  name: string
  profile_path?: string | null
}

export interface WatchabilityCategory {
  level: 'none' | 'mild' | 'moderate' | 'severe' | 'unknown'
  note: string
}

export interface FamilyWatchability {
  score: number
  recommended_age: string | null
  summary: string
  sex_nudity: WatchabilityCategory
  violence_gore: WatchabilityCategory
  profanity: WatchabilityCategory
  substances: WatchabilityCategory
  frightening: WatchabilityCategory
}

export type MediaType = 'movie' | 'tv'
export const MOVIE: MediaType = 'movie'
export const TV: MediaType = 'tv'

export type ContentType = 'movies' | 'series' | 'documentaries' | 'standup' | 'concerts' | 'all'
export type ItemBadgeType =
  | 'movie'
  | 'web_series'
  | 'documentary'
  | 'docuseries'
  | 'standup'
  | 'concert'

export function titleKey(mediaType: MediaType | undefined, tmdbId: number): string {
  return `${mediaType ?? 'movie'}:${tmdbId}`
}

export function parseTitleKey(key: string): [MediaType, number] {
  const idx = key.indexOf(':')
  if (idx === -1) return ['movie', Number(key)]
  const mt = key.slice(0, idx) === 'tv' ? 'tv' : 'movie'
  return [mt, Number(key.slice(idx + 1))]
}

const STANDUP_KW = new Set([
  'stand-up comedy',
  'stand-up special',
  'stand-up',
  'stand up comedy',
  'comedy special',
  'stand up special',
])
const CONCERT_KW = new Set([
  'concert film',
  'concert',
  'live concert',
  'music tour',
  'stage performance',
  'live performance',
  'theatre recording',
  'stage production',
  'opera',
  'broadway',
])

export function classifyItemType(t: {
  media_type?: MediaType | null
  genres?: readonly string[] | null
  keywords?: readonly string[] | null
}): ItemBadgeType {
  const genres = t.genres ?? []
  const keywords = t.keywords ?? []
  const isDoc = genres.some((g) => g.trim().toLowerCase() === 'documentary')
  if (t.media_type === 'tv') {
    return isDoc ? 'docuseries' : 'web_series'
  }
  if (keywords.some((k) => STANDUP_KW.has(k.trim().toLowerCase()))) return 'standup'
  if (keywords.some((k) => CONCERT_KW.has(k.trim().toLowerCase()))) return 'concert'
  if (isDoc) return 'documentary'
  return 'movie'
}

export function matchesContentType(
  itemType: ItemBadgeType,
  contentType: string | null | undefined,
): boolean {
  switch (contentType) {
    case 'all':
      return true
    case 'series':
    case 'web_series':
      return itemType === 'web_series'
    case 'documentaries':
      return itemType === 'documentary' || itemType === 'docuseries'
    case 'standup':
      return itemType === 'standup'
    case 'concerts':
      return itemType === 'concert'
    case 'movies':
    case null:
    case undefined:
    case '':
      return itemType === 'movie'
    default:
      return itemType === 'movie'
  }
}

/**
 * Minimal title record required by pure domain algorithms (recommender, tags,
 * moods, certificates, taste prompts). Both Drizzle Title rows and JSON fixtures
 * conform to this shape.
 */
export interface TitleRecord {
  media_type?: MediaType
  tmdb_id: number
  imdb_id?: string | null
  tvdb_id?: number | null
  title: string
  original_title: string
  original_language: string
  spoken_languages?: string[]
  origin_countries?: string[]
  release_date?: string | null
  last_air_date?: string | null
  in_production?: boolean | null
  status?: string | null
  tv_type?: string | null
  year: number | null
  runtime?: number | null
  episode_run_time?: number | null
  number_of_seasons?: number | null
  number_of_episodes?: number | null
  overview: string
  tagline?: string
  genres: string[]
  keywords: string[]
  networks?: string[]
  cast: PersonRef[]
  directors: PersonRef[]
  creators?: PersonRef[]
  writers: PersonRef[]
  alternative_titles?: string[]
  translations?: Record<string, { title?: string; overview?: string }>
  certifications?: Record<string, string>
  vote_average?: number | null
  vote_count?: number | null
  imdb_rating?: number | null
  imdb_votes?: number | null
  popularity?: number | null
  poster_path?: string | null
  backdrop_path?: string | null
  trailer_key?: string | null
  collection_id?: number | null
  collection_name?: string | null
  ai_moods?: string[] | null
  themes_note?: string | null
  family_watchability?: FamilyWatchability | null
}

export type ReactionKind = 'disliked' | 'okay' | 'liked' | 'loved'

export interface LlmGenerateOptions {
  jsonReply?: boolean
  webSearch?: boolean
}

export interface LlmProvider {
  readonly name: string
  readonly model: string
  generate(system: string, prompt: string, options?: LlmGenerateOptions): Promise<string>
}

export class LlmError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LlmError'
  }
}
