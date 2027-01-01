import Database from 'better-sqlite3'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  aiPicks,
  applySchemaV1,
  availability,
  declutterMarks,
  explanations,
  feedback,
  groupShortlist,
  importJobs,
  importRows,
  libraryItems,
  opinionClashes,
  outlierReviews,
  ratingPrompts,
  recommendations,
  scopedFeedItems,
  shortlist,
  titles,
  userTitles,
  users,
  utcnowIso,
  voteSessions,
  voters,
  votes,
} from '../src'
import { openNodeDatabase } from '../src/db/node'

const SHARED_TMDB_ID = 1399

describe('Phase 1 media_type composite key foundation', () => {
  it('allows a movie and a tv series with the same tmdb_id to coexist across all title tables', () => {
    const handle = openNodeDatabase(':memory:')
    try {
      const { db, sqlite } = handle
      const now = utcnowIso()

      const user = db
        .insert(users)
        .values({
          username: 'alice',
          display_name: 'Alice',
          region: 'IN',
          languages: ['ml', 'hi', 'en'],
          subscriptions: [8],
          is_admin: true,
          created_at: now,
        })
        .returning()
        .get()

      db.insert(titles)
        .values([
          {
            media_type: 'movie' as const,
            tmdb_id: SHARED_TMDB_ID,
            title: 'Sample Movie 1399',
            original_title: 'Sample Movie 1399',
            original_language: 'en',
            year: 2015,
            runtime: 120,
            genres: ['Drama'],
            fetched_at: now,
          },
          {
            media_type: 'tv' as const,
            tmdb_id: SHARED_TMDB_ID,
            tvdb_id: 121361,
            title: 'Kerala Crime Files',
            original_title: 'കേരള ക്രൈം ഫയൽസ്',
            original_language: 'ml',
            year: 2023,
            release_date: '2023-06-23',
            last_air_date: '2025-06-20',
            in_production: true,
            tv_type: 'Scripted',
            episode_run_time: 35,
            number_of_seasons: 2,
            number_of_episodes: 12,
            networks: ['JioHotstar'],
            creators: [{ id: 701, name: 'Ahammed Khabeer' }],
            genres: ['Crime', 'Drama'],
            fetched_at: now,
          },
        ])
        .run()

      const movieTitle = db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, SHARED_TMDB_ID)))
        .get()
      const tvTitle = db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, 'tv'), eq(titles.tmdb_id, SHARED_TMDB_ID)))
        .get()

      expect(movieTitle?.title).toBe('Sample Movie 1399')
      expect(tvTitle?.title).toBe('Kerala Crime Files')
      expect(tvTitle?.tvdb_id).toBe(121361)
      expect(tvTitle?.number_of_seasons).toBe(2)
      expect(tvTitle?.networks).toEqual(['JioHotstar'])
      expect(tvTitle?.creators).toEqual([{ id: 701, name: 'Ahammed Khabeer' }])

      const job = db
        .insert(importJobs)
        .values({
          user_id: user.id,
          source: 'imdb',
          filename: 'ratings.csv',
          status: 'done',
          created_at: now,
        })
        .returning()
        .get()
      const session = db
        .insert(voteSessions)
        .values({
          token: 'tok-1',
          host_id: user.id,
          user_ids: [user.id],
          ballot: [],
          created_at: now,
          expires_at: now,
        })
        .returning()
        .get()
      const voter = db
        .insert(voters)
        .values({
          session_id: session.id,
          name: 'Alice',
          token: 'voter-tok-1',
        })
        .returning()
        .get()

      for (const mediaType of ['movie', 'tv'] as const) {
        db.insert(userTitles)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            source: 'app',
            rating: mediaType === 'movie' ? 7 : 9,
            watched: true,
            updated_at: now,
          })
          .run()
        db.insert(importRows)
          .values({
            job_id: job.id,
            position: mediaType === 'movie' ? 1 : 2,
            data: { title: `${mediaType}-${SHARED_TMDB_ID}` },
            status: 'matched',
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
          })
          .run()
        db.insert(libraryItems)
          .values({
            user_id: user.id,
            item_id: `jf-${mediaType}-${SHARED_TMDB_ID}`,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            name: `Library ${mediaType}`,
          })
          .run()
        db.insert(ratingPrompts)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            created_at: now,
          })
          .run()
        db.insert(availability)
          .values({
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            region: 'IN',
            offers: [],
            checked_at: now,
          })
          .run()
        db.insert(recommendations)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            rank: mediaType === 'movie' ? 1 : 2,
            score: mediaType === 'movie' ? 0.72 : 0.91,
          })
          .run()
        db.insert(feedback)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            kind: 'up',
            created_at: now,
          })
          .run()
        db.insert(shortlist)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            added_at: now,
          })
          .run()
        db.insert(declutterMarks)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            marked_at: now,
          })
          .run()
        db.insert(groupShortlist)
          .values({
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            added_by: user.id,
            added_at: now,
          })
          .run()
        db.insert(votes)
          .values({
            voter_id: voter.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            choice: 'yes',
          })
          .run()
        db.insert(scopedFeedItems)
          .values({
            user_id: user.id,
            scope: 'theatrical',
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            rank: mediaType === 'movie' ? 1 : 2,
            score: 0.85,
          })
          .run()
        db.insert(aiPicks)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            rating: 8.5,
            why: `Great ${mediaType}`,
          })
          .run()
        db.insert(explanations)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            text: `Why ${mediaType} fits`,
            created_at: now,
          })
          .run()
        db.insert(opinionClashes)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            text: `Clash ${mediaType}`,
            created_at: now,
          })
          .run()
        db.insert(outlierReviews)
          .values({
            user_id: user.id,
            media_type: mediaType,
            tmdb_id: SHARED_TMDB_ID,
            reviewed_at: now,
          })
          .run()
      }

      expect(db.select().from(titles).all()).toHaveLength(2)
      expect(db.select().from(userTitles).all()).toHaveLength(2)
      expect(db.select().from(availability).all()).toHaveLength(2)
      expect(db.select().from(recommendations).all()).toHaveLength(2)
      expect(db.select().from(shortlist).all()).toHaveLength(2)
      expect(db.select().from(feedback).all()).toHaveLength(2)
      expect(db.select().from(explanations).all()).toHaveLength(2)

      const fkViolations = sqlite.pragma('foreign_key_check') as unknown[]
      expect(fkViolations).toEqual([])
    } finally {
      handle.close()
    }
  })

  it('upgrades a pre-Phase-1 SQLite database in-place preserving all rows as movie', () => {
    const sqlite = new Database(':memory:')
    try {
      sqlite.pragma('foreign_keys = ON')
      // Simulate a pre-Phase-1 v1 database (no media_type column anywhere)
      sqlite.exec(`
        CREATE TABLE users (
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
        );
        CREATE TABLE titles (
          tmdb_id INTEGER PRIMARY KEY,
          imdb_id TEXT,
          title TEXT NOT NULL,
          original_title TEXT NOT NULL,
          original_language TEXT NOT NULL,
          spoken_languages TEXT NOT NULL DEFAULT '[]',
          origin_countries TEXT NOT NULL DEFAULT '[]',
          release_date TEXT,
          status TEXT,
          year INTEGER,
          runtime INTEGER,
          overview TEXT NOT NULL DEFAULT '',
          tagline TEXT NOT NULL DEFAULT '',
          genres TEXT NOT NULL DEFAULT '[]',
          keywords TEXT NOT NULL DEFAULT '[]',
          cast TEXT NOT NULL DEFAULT '[]',
          directors TEXT NOT NULL DEFAULT '[]',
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
          fetched_at TEXT NOT NULL
        );
        CREATE TABLE user_titles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tmdb_id INTEGER NOT NULL REFERENCES titles(tmdb_id) ON DELETE CASCADE,
          source TEXT NOT NULL,
          rating REAL,
          rated_at TEXT,
          watched INTEGER NOT NULL DEFAULT 0,
          watched_at TEXT,
          favorite INTEGER NOT NULL DEFAULT 0,
          abandoned INTEGER NOT NULL DEFAULT 0,
          play_count INTEGER NOT NULL DEFAULT 0,
          reaction TEXT,
          tags TEXT NOT NULL DEFAULT '[]',
          note TEXT,
          updated_at TEXT NOT NULL,
          UNIQUE(user_id, tmdb_id, source)
        );
        CREATE TABLE shortlist (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tmdb_id INTEGER NOT NULL REFERENCES titles(tmdb_id) ON DELETE CASCADE,
          added_at TEXT NOT NULL,
          UNIQUE(user_id, tmdb_id)
        );
        CREATE TABLE feedback (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tmdb_id INTEGER NOT NULL REFERENCES titles(tmdb_id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          until TEXT,
          created_at TEXT NOT NULL,
          UNIQUE(user_id, tmdb_id)
        );
        CREATE TABLE availability (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tmdb_id INTEGER NOT NULL REFERENCES titles(tmdb_id) ON DELETE CASCADE,
          region TEXT NOT NULL,
          offers TEXT NOT NULL DEFAULT '[]',
          link TEXT,
          checked_at TEXT NOT NULL,
          UNIQUE(tmdb_id, region)
        );
        CREATE TABLE recommendations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tmdb_id INTEGER NOT NULL REFERENCES titles(tmdb_id) ON DELETE CASCADE,
          rank INTEGER NOT NULL,
          score REAL NOT NULL,
          reasons TEXT NOT NULL DEFAULT '[]',
          computed_at TEXT NOT NULL
        );
        INSERT INTO users (id, username, display_name, is_admin, region, created_at)
          VALUES (1, 'admin', 'Admin', 1, 'IN', '2026-01-01T00:00:00Z');
        INSERT INTO titles (tmdb_id, title, original_title, original_language, year, fetched_at)
          VALUES (1399, 'Legacy Film', 'Legacy Film', 'en', 2010, '2026-01-01T00:00:00Z');
        INSERT INTO user_titles (user_id, tmdb_id, source, rating, watched, updated_at)
          VALUES (1, 1399, 'app', 8.5, 1, '2026-01-01T00:00:00Z');
        INSERT INTO shortlist (user_id, tmdb_id, added_at)
          VALUES (1, 1399, '2026-01-01T00:00:00Z');
        INSERT INTO feedback (user_id, tmdb_id, kind, created_at)
          VALUES (1, 1399, 'up', '2026-01-01T00:00:00Z');
        INSERT INTO availability (tmdb_id, region, offers, checked_at)
          VALUES (1399, 'IN', '[]', '2026-01-01T00:00:00Z');
        INSERT INTO recommendations (user_id, tmdb_id, rank, score, computed_at)
          VALUES (1, 1399, 1, 0.88, '2026-01-01T00:00:00Z');
      `)

      // Run applySchemaV1 using expo-sqlite-compatible executor shape to test both upgrade & mobile path
      applySchemaV1({
        exec: (sql) => sqlite.exec(sql),
        getAllSync: (sql) => sqlite.prepare(sql).all() as Array<Record<string, unknown>>,
      })

      // Idempotency check: running applySchemaV1 a second time is a no-op
      applySchemaV1(sqlite)

      const fkViolations = sqlite.pragma('foreign_key_check') as unknown[]
      expect(fkViolations).toEqual([])

      const upgradedTitle = sqlite
        .prepare('SELECT media_type, tmdb_id, title, number_of_seasons FROM titles WHERE tmdb_id = 1399')
        .get() as { media_type: string; tmdb_id: number; title: string; number_of_seasons: number | null }
      expect(upgradedTitle).toEqual({
        media_type: 'movie',
        tmdb_id: 1399,
        title: 'Legacy Film',
        number_of_seasons: null,
      })

      const utRow = sqlite
        .prepare('SELECT media_type, tmdb_id, rating FROM user_titles WHERE user_id = 1')
        .get() as { media_type: string; tmdb_id: number; rating: number }
      expect(utRow).toEqual({ media_type: 'movie', tmdb_id: 1399, rating: 8.5 })

      const slRow = sqlite
        .prepare('SELECT media_type, tmdb_id FROM shortlist WHERE user_id = 1')
        .get() as { media_type: string; tmdb_id: number }
      expect(slRow).toEqual({ media_type: 'movie', tmdb_id: 1399 })

      // Verify a TV series with the same tmdb_id can now be inserted cleanly
      sqlite
        .prepare(
          `INSERT INTO titles (
             media_type, tmdb_id, title, original_title, original_language,
             year, number_of_seasons, fetched_at
           ) VALUES (
             'tv', 1399, 'Musafir Cafe', 'Musafir Cafe', 'hi',
             2026, 1, '2027-01-01T00:00:00Z'
           )`,
        )
        .run()
      const count = sqlite.prepare('SELECT COUNT(*) as c FROM titles WHERE tmdb_id = 1399').get() as {
        c: number
      }
      expect(count.c).toBe(2)
    } finally {
      sqlite.close()
    }
  })
})
