/**
 * Complete v1 Drizzle SQLite schema for iWantToWatch.
 *
 * Shared identically between Node (better-sqlite3) and Mobile/TV (expo-sqlite).
 * Table and column names mirror server/src/iwanttowatch/models.py 1:1 so legacy
 * database migration is straightforward and lossless.
 */

import type {
  ClashHypothesis,
  FamilyWatchability,
  MediaType,
  PersonRef,
  SharedLabel,
} from '@iwanttowatch/core'
import {
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

export interface AvailabilityOffer {
  provider_id: number
  name: string
  logo_path: string | null
  kind: 'flatrate' | 'free' | 'ads' | 'rent' | 'buy'
}

export interface AudienceReceptionData {
  consensus: 'acclaimed' | 'positive' | 'mixed' | 'divisive' | 'negative' | 'insufficient'
  summary: string
  praised: string[]
  criticisms: string[]
  best_for: string
  review_count: number
  web_grounded: boolean
}

export interface BallotEntry {
  media_type?: MediaType
  tmdb_id: number
  match: number | null
  added?: boolean
}

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  display_name: text('display_name').notNull(),
  password_hash: text('password_hash'),
  jellyfin_user_id: text('jellyfin_user_id').unique(),
  is_admin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  region: text('region').notNull(),
  languages: text('languages', { mode: 'json' }).$type<string[]>().notNull().default([]),
  subscriptions: text('subscriptions', { mode: 'json' }).$type<number[]>().notNull().default([]),
  default_content_type: text('default_content_type').notNull().default('movies'),
  recently_added_days: integer('recently_added_days').notNull().default(7),
  show_rent_buy: integer('show_rent_buy', { mode: 'boolean' }).notNull().default(false),
  show_continue_watching: integer('show_continue_watching', { mode: 'boolean' })
    .notNull()
    .default(false),
  birth_year: integer('birth_year'),
  is_child: integer('is_child', { mode: 'boolean' }).notNull().default(false),
  max_certificate: text('max_certificate'),
  allowed_certificates: text('allowed_certificates', { mode: 'json' }).$type<string[] | null>(),
  created_at: text('created_at').notNull(),
})

export const invites = sqliteTable('invites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  token: text('token').notNull().unique(),
  created_by: integer('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name'),
  created_at: text('created_at').notNull(),
  expires_at: text('expires_at').notNull(),
})

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export const titles = sqliteTable(
  'titles',
  {
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    imdb_id: text('imdb_id'),
    tvdb_id: integer('tvdb_id'),
    title: text('title').notNull(),
    original_title: text('original_title').notNull(),
    original_language: text('original_language').notNull(),
    spoken_languages: text('spoken_languages', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default([]),
    origin_countries: text('origin_countries', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default([]),
    release_date: text('release_date'),
    last_air_date: text('last_air_date'),
    in_production: integer('in_production', { mode: 'boolean' }),
    status: text('status'),
    tv_type: text('tv_type'),
    year: integer('year'),
    runtime: integer('runtime'),
    episode_run_time: integer('episode_run_time'),
    number_of_seasons: integer('number_of_seasons'),
    number_of_episodes: integer('number_of_episodes'),
    overview: text('overview').notNull().default(''),
    tagline: text('tagline').notNull().default(''),
    genres: text('genres', { mode: 'json' }).$type<string[]>().notNull().default([]),
    keywords: text('keywords', { mode: 'json' }).$type<string[]>().notNull().default([]),
    networks: text('networks', { mode: 'json' }).$type<string[]>().notNull().default([]),
    cast: text('cast', { mode: 'json' }).$type<PersonRef[]>().notNull().default([]),
    directors: text('directors', { mode: 'json' }).$type<PersonRef[]>().notNull().default([]),
    creators: text('creators', { mode: 'json' }).$type<PersonRef[]>().notNull().default([]),
    writers: text('writers', { mode: 'json' }).$type<PersonRef[]>().notNull().default([]),
    alternative_titles: text('alternative_titles', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default([]),
    translations: text('translations', { mode: 'json' })
      .$type<Record<string, { title?: string; overview?: string }>>()
      .notNull()
      .default({}),
    certifications: text('certifications', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    themes_note: text('themes_note'),
    family_watchability: text('family_watchability', { mode: 'json' })
      .$type<FamilyWatchability | null>(),
    audience_reception: text('audience_reception', { mode: 'json' })
      .$type<AudienceReceptionData | null>(),
    ai_moods: text('ai_moods', { mode: 'json' }).$type<string[] | null>(),
    vote_average: real('vote_average'),
    vote_count: integer('vote_count'),
    popularity: real('popularity'),
    imdb_rating: real('imdb_rating'),
    imdb_votes: integer('imdb_votes'),
    poster_path: text('poster_path'),
    backdrop_path: text('backdrop_path'),
    trailer_key: text('trailer_key'),
    collection_id: integer('collection_id'),
    collection_name: text('collection_name'),
    fetched_at: text('fetched_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.media_type, table.tmdb_id] }),
    index('idx_titles_imdb_id').on(table.imdb_id),
    index('idx_titles_tvdb_id').on(table.tvdb_id),
  ],
)

export const userTitles = sqliteTable(
  'user_titles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    source: text('source').notNull(),
    rating: real('rating'),
    rated_at: text('rated_at'),
    watched: integer('watched', { mode: 'boolean' }).notNull().default(false),
    watched_at: text('watched_at'),
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    reaction: text('reaction'),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
    note: text('note'),
    updated_at: text('updated_at').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
    uniqueIndex('uq_user_titles_user_tmdb_source').on(
      table.user_id,
      table.media_type,
      table.tmdb_id,
      table.source,
    ),
    index('idx_user_titles_tmdb_id').on(table.tmdb_id),
  ],
)

export const personas = sqliteTable('personas', {
  user_id: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  rating_count: integer('rating_count').notNull(),
  generated_at: text('generated_at').notNull(),
})

export const importJobs = sqliteTable(
  'import_jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    filename: text('filename').notNull(),
    status: text('status').notNull().default('pending'),
    error: text('error'),
    created_at: text('created_at').notNull(),
    finished_at: text('finished_at'),
  },
  (table) => [index('idx_import_jobs_user_id').on(table.user_id)],
)

export const importRows = sqliteTable(
  'import_rows',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    job_id: integer('job_id')
      .notNull()
      .references(() => importJobs.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id'),
    candidates: text('candidates', { mode: 'json' })
      .$type<Record<string, unknown>[]>()
      .notNull()
      .default([]),
    message: text('message'),
  },
  (table) => [
    index('idx_import_rows_job_id').on(table.job_id),
    index('idx_import_rows_status').on(table.status),
  ],
)

export const libraryItems = sqliteTable(
  'library_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    item_id: text('item_id').notNull(),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id'),
    name: text('name').notNull(),
    year: integer('year'),
    played: integer('played', { mode: 'boolean' }).notNull().default(false),
    last_played: text('last_played'),
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    playback_position_ticks: integer('playback_position_ticks').notNull().default(0),
    playback_percentage: real('playback_percentage').notNull().default(0.0),
    playback_updated_at: text('playback_updated_at'),
  },
  (table) => [
    uniqueIndex('uq_library_items_user_item').on(table.user_id, table.item_id),
    index('idx_library_items_item_id').on(table.item_id),
    index('idx_library_items_tmdb_id').on(table.tmdb_id),
  ],
)

export const ratingPrompts = sqliteTable(
  'rating_prompts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    created_at: text('created_at').notNull(),
    dismissed: integer('dismissed', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
    uniqueIndex('uq_rating_prompts_user_tmdb').on(table.user_id, table.media_type, table.tmdb_id),
    index('idx_rating_prompts_user_id').on(table.user_id),
    index('idx_rating_prompts_tmdb_id').on(table.tmdb_id),
  ],
)

export const connectorStatus = sqliteTable('connector_status', {
  connector: text('connector').primaryKey(),
  synced_at: text('synced_at'),
  error: text('error'),
  webhook_at: text('webhook_at'),
})

export const availability = sqliteTable(
  'availability',
  {
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    region: text('region').notNull(),
    offers: text('offers', { mode: 'json' }).$type<AvailabilityOffer[]>().notNull().default([]),
    link: text('link'),
    checked_at: text('checked_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.media_type, table.tmdb_id, table.region] })],
)

export const recommendations = sqliteTable(
  'recommendations',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    score: real('score').notNull(),
    rank: integer('rank').notNull(),
    reasons: text('reasons', { mode: 'json' }).$type<string[]>().notNull().default([]),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const feedback = sqliteTable(
  'feedback',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    kind: text('kind').notNull(),
    until: text('until'),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const shortlist = sqliteTable(
  'shortlist',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    added_at: text('added_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const declutterMarks = sqliteTable(
  'declutter_marks',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    marked_at: text('marked_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    index('idx_declutter_marks_tmdb_id').on(table.tmdb_id),
  ],
)

export const groupShortlist = sqliteTable(
  'group_shortlist',
  {
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    added_by: integer('added_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    added_at: text('added_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const voteSessions = sqliteTable('vote_sessions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  token: text('token').notNull().unique(),
  host_id: integer('host_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  user_ids: text('user_ids', { mode: 'json' }).$type<number[]>().notNull().default([]),
  ballot: text('ballot', { mode: 'json' }).$type<BallotEntry[]>().notNull().default([]),
  created_at: text('created_at').notNull(),
  expires_at: text('expires_at').notNull(),
})

export const voters = sqliteTable(
  'voters',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    session_id: integer('session_id')
      .notNull()
      .references(() => voteSessions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    token: text('token').notNull().unique(),
  },
  (table) => [index('idx_voters_session_id').on(table.session_id)],
)

export const votes = sqliteTable(
  'votes',
  {
    voter_id: integer('voter_id')
      .notNull()
      .references(() => voters.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    choice: text('choice').notNull(),
  },
  (table) => [primaryKey({ columns: [table.voter_id, table.media_type, table.tmdb_id] })],
)

export const tasteShares = sqliteTable('taste_shares', {
  user_id: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  created_at: text('created_at').notNull(),
})

export const guests = sqliteTable(
  'guests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    owner_id: integer('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    link: text('link'),
    labels: text('labels', { mode: 'json' }).$type<SharedLabel[]>().notNull().default([]),
    seen: text('seen', { mode: 'json' }).$type<number[]>().notNull().default([]),
    fetched_at: text('fetched_at').notNull(),
    error: text('error'),
  },
  (table) => [index('idx_guests_owner_id').on(table.owner_id)],
)

export const feedBuilds = sqliteTable('feed_builds', {
  user_id: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').notNull(),
  step: text('step'),
  error: text('error'),
  built_at: text('built_at'),
})

export const scopedFeedBuilds = sqliteTable(
  'scoped_feed_builds',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    status: text('status').notNull(),
    step: text('step'),
    error: text('error'),
    built_at: text('built_at'),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.scope] })],
)

export const scopedFeedItems = sqliteTable(
  'scoped_feed_items',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    score: real('score').notNull(),
    rank: integer('rank').notNull(),
    reasons: text('reasons', { mode: 'json' }).$type<string[]>().notNull().default([]),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.scope, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const apiCache = sqliteTable('api_cache', {
  key: text('key').primaryKey(),
  body: text('body').notNull(),
  expires_at: text('expires_at').notNull(),
})

export const aiPicks = sqliteTable(
  'ai_picks',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    why: text('why').notNull(),
    rating: real('rating'),
    added: integer('added', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const explanations = sqliteTable(
  'explanations',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    text: text('text').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const opinionClashes = sqliteTable(
  'opinion_clashes',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    text: text('text').notNull(),
    hypotheses: text('hypotheses', { mode: 'json' }).$type<ClashHypothesis[] | null>(),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const outlierReviews = sqliteTable(
  'outlier_reviews',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    reviewed_at: text('reviewed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.media_type, table.tmdb_id] }),
    foreignKey({
      columns: [table.media_type, table.tmdb_id],
      foreignColumns: [titles.media_type, titles.tmdb_id],
    }),
  ],
)

export const llmCalls = sqliteTable(
  'llm_calls',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    created_at: text('created_at').notNull(),
    purpose: text('purpose').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    user_id: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    system: text('system').notNull(),
    prompt: text('prompt').notNull(),
    reply: text('reply'),
    error: text('error'),
    duration_ms: integer('duration_ms').notNull(),
  },
  (table) => [index('idx_llm_calls_created_at').on(table.created_at)],
)

export const favoritePeople = sqliteTable(
  'favorite_people',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    person_id: integer('person_id').notNull(),
    name: text('name').notNull(),
    role: text('role'),
    profile_path: text('profile_path'),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_favorite_people_user_person').on(table.user_id, table.person_id),
    index('idx_favorite_people_user_id').on(table.user_id),
    index('idx_favorite_people_person_id').on(table.person_id),
  ],
)

export const providerCatalogSeen = sqliteTable(
  'provider_catalog_seen',
  {
    media_type: text('media_type').$type<MediaType>().notNull().default('movie'),
    tmdb_id: integer('tmdb_id').notNull(),
    region: text('region').notNull(),
    provider_id: integer('provider_id').notNull(),
    first_seen_at: text('first_seen_at').notNull(),
    last_seen_at: text('last_seen_at').notNull(),
    is_baseline: integer('is_baseline', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.media_type, table.tmdb_id, table.region, table.provider_id] }),
    index('idx_provider_catalog_seen_lookup').on(
      table.region,
      table.provider_id,
      table.is_baseline,
      table.first_seen_at,
    ),
  ],
)

export const providerCatalogBaselines = sqliteTable(
  'provider_catalog_baselines',
  {
    region: text('region').notNull(),
    provider_id: integer('provider_id').notNull(),
    seeded_at: text('seeded_at').notNull(),
    last_swept_at: text('last_swept_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.region, table.provider_id] })],
)

export const schema = {
  users,
  invites,
  appSettings,
  titles,
  userTitles,
  personas,
  importJobs,
  importRows,
  libraryItems,
  ratingPrompts,
  connectorStatus,
  availability,
  recommendations,
  feedback,
  shortlist,
  declutterMarks,
  groupShortlist,
  voteSessions,
  voters,
  votes,
  tasteShares,
  guests,
  feedBuilds,
  scopedFeedBuilds,
  scopedFeedItems,
  apiCache,
  aiPicks,
  explanations,
  opinionClashes,
  outlierReviews,
  llmCalls,
  favoritePeople,
  providerCatalogSeen,
  providerCatalogBaselines,
}

export type Schema = typeof schema
export type UserRow = typeof users.$inferSelect
export type TitleRow = typeof titles.$inferSelect
export type UserTitleRow = typeof userTitles.$inferSelect
