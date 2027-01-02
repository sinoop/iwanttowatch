/**
 * Idempotent SQLite DDL + in-place schema upgrade shared by Node (better-sqlite3)
 * and Mobile/TV (expo-sqlite).
 */

export const SCHEMA_V1_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    jellyfin_user_id TEXT UNIQUE,
    is_admin INTEGER NOT NULL DEFAULT 0,
    region TEXT NOT NULL,
    languages TEXT NOT NULL DEFAULT '[]',
    subscriptions TEXT NOT NULL DEFAULT '[]',
    default_content_type TEXT NOT NULL DEFAULT 'movies',
    recently_added_days INTEGER NOT NULL DEFAULT 7,
    show_rent_buy INTEGER NOT NULL DEFAULT 0,
    show_continue_watching INTEGER NOT NULL DEFAULT 0,
    birth_year INTEGER,
    is_child INTEGER NOT NULL DEFAULT 0,
    max_certificate TEXT,
    allowed_certificates TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS titles (
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    imdb_id TEXT,
    tvdb_id INTEGER,
    title TEXT NOT NULL,
    original_title TEXT NOT NULL,
    original_language TEXT NOT NULL,
    spoken_languages TEXT NOT NULL DEFAULT '[]',
    origin_countries TEXT NOT NULL DEFAULT '[]',
    release_date TEXT,
    last_air_date TEXT,
    in_production INTEGER,
    status TEXT,
    tv_type TEXT,
    year INTEGER,
    runtime INTEGER,
    episode_run_time INTEGER,
    number_of_seasons INTEGER,
    number_of_episodes INTEGER,
    overview TEXT NOT NULL DEFAULT '',
    tagline TEXT NOT NULL DEFAULT '',
    genres TEXT NOT NULL DEFAULT '[]',
    keywords TEXT NOT NULL DEFAULT '[]',
    networks TEXT NOT NULL DEFAULT '[]',
    cast TEXT NOT NULL DEFAULT '[]',
    directors TEXT NOT NULL DEFAULT '[]',
    creators TEXT NOT NULL DEFAULT '[]',
    writers TEXT NOT NULL DEFAULT '[]',
    alternative_titles TEXT NOT NULL DEFAULT '[]',
    translations TEXT NOT NULL DEFAULT '{}',
    certifications TEXT NOT NULL DEFAULT '{}',
    themes_note TEXT,
    family_watchability TEXT,
    audience_reception TEXT,
    ai_moods TEXT,
    vote_average REAL,
    vote_count INTEGER,
    popularity REAL,
    imdb_rating REAL,
    imdb_votes INTEGER,
    poster_path TEXT,
    backdrop_path TEXT,
    trailer_key TEXT,
    collection_id INTEGER,
    collection_name TEXT,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (media_type, tmdb_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_titles_imdb_id ON titles(imdb_id)`,
  `CREATE INDEX IF NOT EXISTS idx_titles_tvdb_id ON titles(tvdb_id)`,
  `CREATE TABLE IF NOT EXISTS user_titles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    rating REAL,
    rated_at TEXT,
    watched INTEGER NOT NULL DEFAULT 0,
    watched_at TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    reaction TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    note TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_user_titles_user_tmdb_source ON user_titles(user_id, media_type, tmdb_id, source)`,
  `CREATE INDEX IF NOT EXISTS idx_user_titles_tmdb_id ON user_titles(tmdb_id)`,
  `CREATE TABLE IF NOT EXISTS personas (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    rating_count INTEGER NOT NULL,
    generated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS import_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    filename TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_import_jobs_user_id ON import_jobs(user_id)`,
  `CREATE TABLE IF NOT EXISTS import_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    data TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER,
    candidates TEXT NOT NULL DEFAULT '[]',
    message TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_import_rows_job_id ON import_rows(job_id)`,
  `CREATE INDEX IF NOT EXISTS idx_import_rows_status ON import_rows(status)`,
  `CREATE TABLE IF NOT EXISTS library_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER,
    name TEXT NOT NULL,
    year INTEGER,
    played INTEGER NOT NULL DEFAULT 0,
    last_played TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    playback_position_ticks INTEGER NOT NULL DEFAULT 0,
    playback_percentage REAL NOT NULL DEFAULT 0.0,
    playback_updated_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_library_items_user_item ON library_items(user_id, item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_library_items_item_id ON library_items(item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_library_items_tmdb_id ON library_items(tmdb_id)`,
  `CREATE TABLE IF NOT EXISTS rating_prompts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    dismissed INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_rating_prompts_user_tmdb ON rating_prompts(user_id, media_type, tmdb_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rating_prompts_user_id ON rating_prompts(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rating_prompts_tmdb_id ON rating_prompts(tmdb_id)`,
  `CREATE TABLE IF NOT EXISTS connector_status (
    connector TEXT PRIMARY KEY,
    synced_at TEXT,
    error TEXT,
    webhook_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS availability (
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    region TEXT NOT NULL,
    offers TEXT NOT NULL DEFAULT '[]',
    link TEXT,
    checked_at TEXT NOT NULL,
    PRIMARY KEY (media_type, tmdb_id, region)
  )`,
  `CREATE TABLE IF NOT EXISTS recommendations (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    score REAL NOT NULL,
    rank INTEGER NOT NULL,
    reasons TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS feedback (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    until TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS shortlist (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS declutter_marks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    marked_at TEXT NOT NULL,
    PRIMARY KEY (user_id, media_type, tmdb_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_declutter_marks_tmdb_id ON declutter_marks(tmdb_id)`,
  `CREATE TABLE IF NOT EXISTS group_shortlist (
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    added_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS vote_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    host_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    user_ids TEXT NOT NULL DEFAULT '[]',
    ballot TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS voters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES vote_sessions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_voters_session_id ON voters(session_id)`,
  `CREATE TABLE IF NOT EXISTS votes (
    voter_id INTEGER NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    choice TEXT NOT NULL,
    PRIMARY KEY (voter_id, media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS taste_shares (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS guests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    link TEXT,
    labels TEXT NOT NULL DEFAULT '[]',
    seen TEXT NOT NULL DEFAULT '[]',
    fetched_at TEXT NOT NULL,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_guests_owner_id ON guests(owner_id)`,
  `CREATE TABLE IF NOT EXISTS feed_builds (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    step TEXT,
    error TEXT,
    built_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS scoped_feed_builds (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    status TEXT NOT NULL,
    step TEXT,
    error TEXT,
    built_at TEXT,
    PRIMARY KEY (user_id, scope)
  )`,
  `CREATE TABLE IF NOT EXISTS scoped_feed_items (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    score REAL NOT NULL,
    rank INTEGER NOT NULL,
    reasons TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, scope, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS api_cache (
    key TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_picks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    why TEXT NOT NULL,
    rating REAL,
    added INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS explanations (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS opinion_clashes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    hypotheses TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS outlier_reviews (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (user_id, media_type, tmdb_id),
    FOREIGN KEY (media_type, tmdb_id) REFERENCES titles(media_type, tmdb_id)
  )`,
  `CREATE TABLE IF NOT EXISTS llm_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    purpose TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    system TEXT NOT NULL,
    prompt TEXT NOT NULL,
    reply TEXT,
    error TEXT,
    duration_ms INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_llm_calls_created_at ON llm_calls(created_at)`,
  `CREATE TABLE IF NOT EXISTS favorite_people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    role TEXT,
    profile_path TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_favorite_people_user_person ON favorite_people(user_id, person_id)`,
  `CREATE INDEX IF NOT EXISTS idx_favorite_people_user_id ON favorite_people(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_favorite_people_person_id ON favorite_people(person_id)`,
  `CREATE TABLE IF NOT EXISTS provider_catalog_seen (
    media_type TEXT NOT NULL DEFAULT 'movie',
    tmdb_id INTEGER NOT NULL,
    region TEXT NOT NULL,
    provider_id INTEGER NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    is_baseline INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (media_type, tmdb_id, region, provider_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_provider_catalog_seen_lookup ON provider_catalog_seen(region, provider_id, is_baseline, first_seen_at)`,
  `CREATE TABLE IF NOT EXISTS provider_catalog_baselines (
    region TEXT NOT NULL,
    provider_id INTEGER NOT NULL,
    seeded_at TEXT NOT NULL,
    last_swept_at TEXT NOT NULL,
    PRIMARY KEY (region, provider_id)
  )`,
]

export interface SqlExecutor {
  exec(sql: string): unknown
  prepare?(sql: string): { all(): unknown[] }
  getAllSync?(sql: string): unknown[]
}

const REBUILD_TABLES_FOR_MEDIA_TYPE: readonly string[] = [
  'titles',
  'user_titles',
  'rating_prompts',
  'availability',
  'recommendations',
  'feedback',
  'shortlist',
  'declutter_marks',
  'group_shortlist',
  'votes',
  'scoped_feed_items',
  'ai_picks',
  'explanations',
  'opinion_clashes',
  'outlier_reviews',
]

function queryRows(executor: SqlExecutor, sql: string): Array<Record<string, unknown>> {
  if (typeof executor.prepare === 'function') {
    return executor.prepare(sql).all() as Array<Record<string, unknown>>
  }
  if (typeof executor.getAllSync === 'function') {
    return executor.getAllSync(sql) as Array<Record<string, unknown>>
  }
  return []
}

function tableColumns(executor: SqlExecutor, table: string): string[] {
  return queryRows(executor, `PRAGMA table_info(${table});`)
    .map((r) => String(r.name ?? ''))
    .filter(Boolean)
}

/**
 * In-place upgrade for pre-Web-Series SQLite databases whose `titles` table lacks
 * `media_type`. Rebuilds `titles` and all title-referencing tables with composite
 * `(media_type, tmdb_id)` keys, preserving every existing row as `'movie'`.
 */
export function upgradeSchemaToMediaType(executor: SqlExecutor): boolean {
  const titleCols = tableColumns(executor, 'titles')
  if (titleCols.length === 0 || titleCols.includes('media_type')) {
    return false
  }

  executor.exec('PRAGMA foreign_keys = OFF;')
  executor.exec('BEGIN TRANSACTION;')
  try {
    // 1. Add media_type column to simple surrogate-PK tables without FKs to titles.
    for (const simpleTable of ['import_rows', 'library_items']) {
      const cols = tableColumns(executor, simpleTable)
      if (cols.length > 0 && !cols.includes('media_type')) {
        executor.exec(
          `ALTER TABLE ${simpleTable} ADD COLUMN media_type TEXT NOT NULL DEFAULT 'movie';`,
        )
      }
    }

    // 2. Rename all tables needing composite PK/FK rebuilds to __old_<name>.
    const presentTables = REBUILD_TABLES_FOR_MEDIA_TYPE.filter(
      (name) => tableColumns(executor, name).length > 0,
    )
    for (const name of presentTables) {
      executor.exec(`ALTER TABLE ${name} RENAME TO __old_${name};`)
    }

    // 3. Create the new tables and indexes with composite (media_type, tmdb_id) keys.
    for (const stmt of SCHEMA_V1_STATEMENTS) {
      executor.exec(stmt)
    }

    // 4. Copy existing rows into the rebuilt tables (media_type defaults to 'movie').
    for (const name of presentTables) {
      const oldCols = new Set(tableColumns(executor, `__old_${name}`))
      const newCols = tableColumns(executor, name)
      const shared = newCols.filter((c) => oldCols.has(c))
      if (shared.length > 0) {
        const quoted = shared.map((c) => `"${c}"`).join(', ')
        executor.exec(`INSERT INTO ${name} (${quoted}) SELECT ${quoted} FROM __old_${name};`)
      }
      executor.exec(`DROP TABLE __old_${name};`)
    }

    executor.exec('COMMIT;')
  } catch (error) {
    executor.exec('ROLLBACK;')
    throw error
  } finally {
    executor.exec('PRAGMA foreign_keys = ON;')
  }

  const fkIssues = queryRows(executor, 'PRAGMA foreign_key_check;')
  if (fkIssues.length > 0) {
    throw new Error(`media_type schema upgrade left broken foreign keys: ${JSON.stringify(fkIssues.slice(0, 5))}`)
  }
  return true
}

export function applySchemaV1(executor: SqlExecutor): void {
  upgradeSchemaToMediaType(executor)
  executor.exec('PRAGMA foreign_keys = ON;')
  for (const stmt of SCHEMA_V1_STATEMENTS) {
    executor.exec(stmt)
  }
}
