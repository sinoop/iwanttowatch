import { JellyfinClient, TmdbClient } from '@iwanttowatch/core'
import {
  createEngineRuntime,
  libraryItems,
  setSetting,
  userTitles,
  users,
  utcnowIso,
} from '@iwanttowatch/engine'
import { openNodeDatabase } from '@iwanttowatch/engine/node'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { JELLYFIN_WEBHOOK_TOKEN_SETTING, syncJellyfinUser } from '../src/jellyfinWorker'
import { createJellyfinRouter } from '../src/routes/jellyfin'

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Phase 3 whole-series Jellyfin sync & episode webhooks', () => {
  it('syncs Jellyfin Series items as media_type=tv and maps Episode webhooks to parent SeriesId', async () => {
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
          jellyfin_user_id: 'jfuser1',
          created_at: now,
        })
        .returning()
        .get()

      setSetting(handle.db, 'tmdb_api_key', 'test-key')
      setSetting(handle.db, JELLYFIN_WEBHOOK_TOKEN_SETTING, 'secret-token')

      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
        if (url.pathname === '/Items') {
          const type = url.searchParams.get('includeItemTypes')
          if (type === 'Movie') {
            return jsonResp({ Items: [], TotalRecordCount: 0 })
          }
          if (type === 'Series') {
            return jsonResp({
              Items: [
                {
                  Id: 'series-uuid-1',
                  Name: 'Kerala Crime Files',
                  ProductionYear: 2023,
                  ProviderIds: { Tvdb: '435001' },
                  UserData: {
                    Played: true,
                    IsFavorite: true,
                    LastPlayedDate: '2026-12-20T10:00:00Z',
                  },
                },
              ],
              TotalRecordCount: 1,
            })
          }
        }
        if (url.pathname === '/3/find/435001') {
          return jsonResp({ tv_results: [{ id: 500 }] })
        }
        if (url.pathname === '/3/tv/500') {
          return jsonResp({
            id: 500,
            name: 'Kerala Crime Files',
            original_name: 'കേരള ക്രൈം ഫയൽസ്',
            original_language: 'ml',
            first_air_date: '2023-06-23',
            status: 'Returning Series',
            type: 'Scripted',
            episode_run_time: [35],
            number_of_seasons: 2,
            number_of_episodes: 12,
            networks: [{ id: 1, name: 'JioHotstar' }],
            created_by: [{ id: 701, name: 'Ahammed Khabeer' }],
            genres: [{ id: 80, name: 'Crime' }],
            keywords: { results: [] },
            external_ids: { tvdb_id: 435001 },
            content_ratings: { results: [] },
            aggregate_credits: { cast: [], crew: [] },
            alternative_titles: { results: [] },
            translations: { translations: [] },
            vote_average: 7.9,
            vote_count: 180,
            popularity: 42,
            poster_path: '/kcf.jpg',
            backdrop_path: null,
            videos: { results: [] },
          })
        }
        return jsonResp({})
      }) as typeof fetch

      const jellyfin = new JellyfinClient({ baseUrl: 'http://jf.local', apiKey: 'jf-key', fetchFn: fakeFetch })
      const tmdb = new TmdbClient({ apiKey: 'test-key', fetchFn: fakeFetch })
      await syncJellyfinUser(handle.db, jellyfin, tmdb, user)

      const lib = handle.db
        .select()
        .from(libraryItems)
        .where(and(eq(libraryItems.user_id, user.id), eq(libraryItems.media_type, 'tv')))
        .all()
      expect(lib).toHaveLength(1)
      expect(lib[0]).toMatchObject({ tmdb_id: 500, played: true, favorite: true })

      const ut = handle.db
        .select()
        .from(userTitles)
        .where(and(eq(userTitles.user_id, user.id), eq(userTitles.media_type, 'tv'), eq(userTitles.tmdb_id, 500)))
        .get()
      expect(ut).toMatchObject({ source: 'jellyfin', watched: true, favorite: true })

      // Episode webhook maps to parent SeriesId
      const synced: Array<{ userId: number; itemId: string }> = []
      const runtime = createEngineRuntime({ db: handle.db, fetchFn: fakeFetch, resolveUser: () => user })
      const app = createJellyfinRouter(runtime, {
        requestFullSync: () => {},
        requestItemSync: (userId: number, itemId: string) => synced.push({ userId, itemId }),
      } as never)

      const res = await app.request('/api/v1/webhooks/jellyfin?token=secret-token', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({
          NotificationType: 'PlaybackStop',
          ItemType: 'Episode',
          UserId: 'jfuser1',
          ItemId: 'episode-uuid-99',
          SeriesId: 'series-uuid-1',
        }),
      })
      expect(res.status).toBe(204)
      expect(synced).toEqual([{ userId: user.id, itemId: 'seriesuuid1' }])
    } finally {
      handle.close()
    }
  })
})
