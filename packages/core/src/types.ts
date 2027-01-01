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
