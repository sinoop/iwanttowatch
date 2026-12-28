import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { score, type TitleRecord } from '@iwanttowatch/core'
import {
  applySchemaV1,
  rowToTitleRecord,
  titles,
  userLabels,
  users,
} from '@iwanttowatch/engine'
import { openNodeDatabase } from '@iwanttowatch/engine/node'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createServerApp,
  migrateLegacyDatabase,
  normalizeLegacyTimestamp,
  verifyPassword,
} from '../src'

// Real Argon2id hash produced by Python's argon2-cffi PasswordHasher().hash("legacy-python-pass")
const PYTHON_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$jrfWQ2AVIlGujnLDuajJ+g$EU58p05m3Qh5uiXE5/WLlHXcdnbihunE2NE+C4WVE4A'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iwanttowatch-migrate-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('migrateLegacyDatabase', () => {
  it('normalizes SQLAlchemy naive UTC timestamps to ISO-8601 UTC', () => {
    expect(normalizeLegacyTimestamp('2026-11-01 12:34:56.789012')).toBe('2026-11-01T12:34:56.789Z')
    expect(normalizeLegacyTimestamp('2026-11-01 08:00:00')).toBe('2026-11-01T08:00:00.000Z')
    expect(normalizeLegacyTimestamp('2026-11-01')).toBe('2026-11-01')
    expect(normalizeLegacyTimestamp(null)).toBeNull()
  })

  it('migrates a legacy SQLAlchemy SQLite database read-only with row-count, FK, and scoring parity', async () => {
    const dir = makeTempDir()
    const legacyPath = path.join(dir, 'legacy.db')
    const targetPath = path.join(dir, 'migrated.db')

    // Build a legacy-shaped DB (including alembic_version and naive SQLAlchemy timestamps)
    const legacy = new Database(legacyPath)
    applySchemaV1(legacy)
    legacy.exec('CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)')
    legacy.prepare("INSERT INTO alembic_version VALUES ('9c8b7a6d5e4f')").run()

    legacy
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, is_admin, region, languages, subscriptions, created_at)
         VALUES (1, 'sinoop', 'Sinoop', ?, 1, 'IN', '["ml","en"]', '[8]', '2026-11-01 10:20:30.123456')`,
      )
      .run(PYTHON_ARGON2_HASH)

    legacy
      .prepare("INSERT INTO app_settings (key, value) VALUES ('tmdb_api_key', 'legacy-plain-tmdb-key')")
      .run()

    const insertTitle = legacy.prepare(
      `INSERT INTO titles (tmdb_id, title, original_title, original_language, year, genres, keywords, cast, directors, writers, vote_average, vote_count, popularity, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, '[]', ?, ?, ?, '2026-11-02 09:00:00.000000')`,
    )
    const insertRating = legacy.prepare(
      `INSERT INTO user_titles (user_id, tmdb_id, source, rating, rated_at, watched, reaction, tags, updated_at)
       VALUES (1, ?, 'app', ?, '2026-11-03', 1, ?, '[]', '2026-11-03 14:00:00')`,
    )

    // Seed 12 rated titles + 8 candidate titles
    for (let i = 1; i <= 20; i++) {
      const isThriller = i % 2 === 1
      insertTitle.run(
        1000 + i,
        `Film ${i}`,
        `Film ${i}`,
        isThriller ? 'ml' : 'en',
        2010 + (i % 15),
        JSON.stringify(isThriller ? ['Thriller', 'Mystery'] : ['Comedy']),
        JSON.stringify(isThriller ? ['twist', 'investigation'] : ['slapstick']),
        JSON.stringify([{ id: isThriller ? 50 : 60, name: isThriller ? 'Jeethu' : 'Other' }]),
        isThriller ? 8.1 : 6.2,
        400 + i * 20,
        15 + i,
      )
      if (i <= 12) {
        insertRating.run(1000 + i, isThriller ? 9.0 : 4.0, isThriller ? 'loved' : 'disliked')
      }
    }
    legacy
      .prepare(
        "INSERT INTO favorite_people (user_id, person_id, name, role, created_at) VALUES (1, 50, 'Jeethu', 'director', '2026-11-04 00:00:00')",
      )
      .run()
    legacy.close()

    const report = migrateLegacyDatabase(legacyPath, targetPath)
    expect(report.foreignKeyErrors).toBe(0)
    expect(report.mismatchedTables).toEqual([])
    expect(report.usersMigrated).toBe(1)
    expect(report.totalRowsCopied).toBe(35) // 1 user + 1 setting + 20 titles + 12 user_titles + 1 favorite_person

    // Refuses to overwrite unless --overwrite is passed
    expect(() => migrateLegacyDatabase(legacyPath, targetPath)).toThrow(/already exists/)
    const overwriteReport = migrateLegacyDatabase(legacyPath, targetPath, { overwrite: true })
    expect(overwriteReport.totalRowsCopied).toBe(35)

    // Verify migrated data, timestamps, plaintext secret passthrough, and recommender scoring
    const opened = openNodeDatabase(targetPath)
    try {
      const migratedUser = opened.db.select().from(users).where(eq(users.id, 1)).get()!
      expect(migratedUser.username).toBe('sinoop')
      expect(migratedUser.created_at).toBe('2026-11-01T10:20:30.123Z')
      expect(migratedUser.password_hash).toBe(PYTHON_ARGON2_HASH)

      // Verify recommender scores thrillers above comedies on migrated data
      const labels = userLabels(opened.db, 1)
      const allTitles = opened.db.select().from(titles).all()
      const titleMap = new Map<number, TitleRecord>(allTitles.map((t) => [t.tmdb_id, rowToTitleRecord(t)]))
      const candidates = [1013, 1014, 1015, 1016, 1017, 1018, 1019, 1020]
      const scored = score(titleMap, labels, candidates)
      expect(scored[0]!.tmdb_id % 2).toBe(1) // odd IDs are thrillers
    } finally {
      opened.close()
    }

    // Boot server-ts directly against the migrated DB directory
    const dataDir = path.join(dir, 'run-data')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.copyFileSync(targetPath, path.join(dataDir, 'iwanttowatch.db'))
    const handle = createServerApp({ config: { dataDir, secretKey: 'run-secret', staticDir: null } })
    try {
      const setup = await (await handle.app.fetch(new Request('http://localhost/api/v1/setup'))).json()
      expect(setup.complete).toBe(true)
      // Real Python argon2-cffi password hash verifies cleanly in Node @node-rs/argon2
      const loginRes = await handle.app.fetch(
        new Request('http://localhost/api/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'sinoop', password: 'legacy-python-pass' }),
        }),
      )
      expect(loginRes.status).toBe(200)
      expect((await loginRes.json()).username).toBe('sinoop')
      expect(await verifyPassword(PYTHON_ARGON2_HASH, 'wrong-password')).toBe(false)
    } finally {
      handle.close()
    }
  })
})
