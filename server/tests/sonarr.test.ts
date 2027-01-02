import { SonarrClient } from '@iwanttowatch/core'
import { createEngineRuntime, setSetting, titles, users, utcnowIso } from '@iwanttowatch/engine'
import { openNodeDatabase } from '@iwanttowatch/engine/node'
import { describe, expect, it } from 'vitest'
import {
  SONARR_AUTO_SYNC_SHORTLIST_SETTING,
  SONARR_QUALITY_PROFILE_SETTING,
  SONARR_ROOT_FOLDER_SETTING,
  SONARR_URL_SETTING,
  clearSonarrSettings,
  maybeAutoSyncShortlistedSeries,
  queueSonarrSeries,
  saveSonarrSettings,
  sonarrSeriesStatus,
} from '../src/sonarrService'

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Phase 4 Sonarr client & service', () => {
  it('connects to Sonarr, checks status, queues a series by tvdbId, and auto-syncs shortlisted series', async () => {
    const handle = openNodeDatabase(':memory:')
    try {
      const now = utcnowIso()
      const user = handle.db
        .insert(users)
        .values({
          username: 'alice',
          display_name: 'Alice',
          region: 'IN',
          languages: ['ml', 'en'],
          subscriptions: [8],
          is_admin: true,
          created_at: now,
        })
        .returning()
        .get()

      handle.db
        .insert(titles)
        .values({
          media_type: 'tv',
          tmdb_id: 500,
          tvdb_id: 435001,
          title: 'Kerala Crime Files',
          original_title: 'Kerala Crime Files',
          original_language: 'ml',
          year: 2023,
          genres: ['Crime', 'Drama'],
          fetched_at: now,
        })
        .run()

      const added: Record<string, unknown>[] = []
      const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.pathname === '/api/v3/system/status') {
          return jsonResp({ version: '4.0.0' })
        }
        if (url.pathname === '/api/v3/qualityprofile') {
          return jsonResp([{ id: 4, name: 'HD-1080p' }])
        }
        if (url.pathname === '/api/v3/rootfolder') {
          return jsonResp([{ id: 1, path: '/tv', freeSpace: 500_000_000_000 }])
        }
        if (url.pathname === '/api/v3/series' && method === 'GET') {
          const tvdb = Number(url.searchParams.get('tvdbId'))
          const found = added.filter((s) => s.tvdbId === tvdb)
          return jsonResp(found)
        }
        if (url.pathname === '/api/v3/series/lookup') {
          return jsonResp([
            {
              title: 'Kerala Crime Files',
              tvdbId: 435001,
              titleSlug: 'kerala-crime-files',
              year: 2023,
              images: [],
              seasons: [{ seasonNumber: 1, monitored: true }],
            },
          ])
        }
        if (url.pathname === '/api/v3/series' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          const created = {
            ...body,
            id: 42,
            monitored: true,
            statistics: { episodeFileCount: 0, episodeCount: 12 },
          }
          added.push(created)
          return jsonResp(created)
        }
        if (url.pathname === '/api/v3/command' && method === 'POST') {
          return jsonResp({ id: 99, status: 'queued' })
        }
        return jsonResp({})
      }) as typeof fetch

      const runtime = createEngineRuntime({
        db: handle.db,
        fetchFn: fakeFetch,
        resolveUser: () => user,
      })

      // Unconfigured status
      const unconf = await sonarrSeriesStatus(runtime, 500)
      expect(unconf.configured).toBe(false)

      // Client system status & lookup
      const client = new SonarrClient({ baseUrl: 'http://sonarr.local:8989', apiKey: 'key123', fetchFn: fakeFetch })
      expect((await client.systemStatus()).version).toBe('4.0.0')

      // Save settings
      saveSonarrSettings(runtime, {
        url: 'http://sonarr.local:8989',
        apiKey: 'key123',
        qualityProfileId: 4,
        rootFolderPath: '/tv',
        languageRootFolders: { ml: '/tv/malayalam' },
        autoSyncShortlist: true,
      })
      expect(SONARR_URL_SETTING).toBe('sonarr_url')
      expect(SONARR_QUALITY_PROFILE_SETTING).toBe('sonarr_quality_profile_id')
      expect(SONARR_ROOT_FOLDER_SETTING).toBe('sonarr_root_folder_path')
      expect(SONARR_AUTO_SYNC_SHORTLIST_SETTING).toBe('sonarr_auto_sync_shortlist')

      // Not yet in Sonarr
      const before = await sonarrSeriesStatus(runtime, 500)
      expect(before).toMatchObject({ configured: true, in_sonarr: false, tvdb_id: 435001 })

      // Auto-sync on shortlist adds with Malayalam language root folder
      await maybeAutoSyncShortlistedSeries(runtime, 500)
      expect(added).toHaveLength(1)
      expect(added[0]).toMatchObject({
        tvdbId: 435001,
        qualityProfileId: 4,
        rootFolderPath: '/tv/malayalam',
        monitored: true,
        seasonFolder: true,
      })

      // Status now reflects monitored in Sonarr
      const after = await sonarrSeriesStatus(runtime, 500)
      expect(after).toMatchObject({
        configured: true,
        in_sonarr: true,
        monitored: true,
        has_file: false,
        sonarr_id: 42,
        episode_count: 12,
        sonarr_url: 'http://sonarr.local:8989/series/kerala-crime-files',
      })

      // Re-queueing searches existing series without duplicating
      const requeued = await queueSonarrSeries(runtime, 500, true)
      expect(requeued.in_sonarr).toBe(true)
      expect(added).toHaveLength(1)

      // Clearing settings disables Sonarr
      clearSonarrSettings(handle.db)
      setSetting(handle.db, SONARR_URL_SETTING, null)
      expect((await sonarrSeriesStatus(runtime, 500)).configured).toBe(false)
    } finally {
      handle.close()
    }
  })
})
