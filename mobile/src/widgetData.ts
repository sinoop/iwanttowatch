import type { QueryClient } from '@tanstack/react-query'
import { NativeModules, Platform } from 'react-native'

export interface WidgetPickItem {
  tmdb_id: number
  title: string
  year: number | null
  match: number | null
  provider: string
}

interface NativeWidgetModule {
  updatePicks?: (jsonPayload: string) => void
}

function pushPicksToNativeWidget(picks: readonly WidgetPickItem[]): void {
  if (Platform.OS !== 'android') return
  const mod = (NativeModules as Record<string, unknown>).IwtWidgetModule as NativeWidgetModule | undefined
  if (!mod || typeof mod.updatePicks !== 'function') return
  try {
    mod.updatePicks(JSON.stringify(picks.slice(0, 3)))
  } catch {
    // Never break app rendering if widget update fails.
  }
}

interface FeedPageLike {
  items?: {
    tmdb_id: number
    title: string
    year?: number | null
    match?: number | null
    availability?: {
      on_jellyfin?: boolean
      offers?: { name: string }[]
    }
  }[]
}

/**
 * Watches TanStack Query's feed cache and keeps the Android "Tonight's Picks"
 * home-screen widget synced with the user's top playable recommendations.
 */
export function subscribeWidgetSync(queryClient: QueryClient): () => void {
  let lastSerialized = ''

  const syncFromCache = () => {
    const queries = queryClient.getQueryCache().findAll({ queryKey: ['feed'] })
    for (const q of queries) {
      const data = q.state.data as { pages?: FeedPageLike[] } | undefined
      const items = data?.pages?.[0]?.items
      if (!items || items.length === 0) continue

      const picks: WidgetPickItem[] = items.slice(0, 3).map((item) => {
        const provider = item.availability?.on_jellyfin
          ? 'Jellyfin'
          : (item.availability?.offers?.[0]?.name ?? 'Discover')
        return {
          tmdb_id: item.tmdb_id,
          title: item.title,
          year: item.year ?? null,
          match: item.match ?? null,
          provider,
        }
      })

      const serialized = JSON.stringify(picks)
      if (serialized !== lastSerialized) {
        lastSerialized = serialized
        pushPicksToNativeWidget(picks)
      }
      return
    }
  }

  syncFromCache()
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.query.queryKey[0] === 'feed') {
      syncFromCache()
    }
  })
}
