/**
 * Pure helpers for detecting newly streamable shortlisted films so the mobile app
 * can fire local availability notifications ("Shortlist film now on Netflix").
 */

export interface ShortlistFilmAvailability {
  tmdb_id: number
  title: string
  /** Names of subscribed streaming providers (or Jellyfin) where the film is currently playable. */
  providers: string[]
}

export interface ShortlistSnapshotEntry {
  title: string
  providers: string[]
}

export type ShortlistAvailabilitySnapshot = Record<string, ShortlistSnapshotEntry>

export interface ShortlistAlert {
  tmdb_id: number
  title: string
  newProviders: string[]
}

/**
 * Compare current shortlist availability against the previously saved snapshot.
 * On the first run (`previous === null`), returns no alerts so users aren't spammed
 * for films that were already streamable when alerts were enabled.
 */
export function diffShortlistAvailability(
  previous: ShortlistAvailabilitySnapshot | null,
  current: readonly ShortlistFilmAvailability[],
): { alerts: ShortlistAlert[]; nextSnapshot: ShortlistAvailabilitySnapshot } {
  const nextSnapshot: ShortlistAvailabilitySnapshot = {}
  const alerts: ShortlistAlert[] = []

  for (const item of current) {
    const uniqueProviders = [...new Set(item.providers.map((p) => p.trim()).filter(Boolean))].sort()
    const key = String(item.tmdb_id)
    nextSnapshot[key] = { title: item.title, providers: uniqueProviders }

    if (!previous || uniqueProviders.length === 0) continue

    const prevEntry = previous[key]
    const prevSet = new Set(prevEntry?.providers ?? [])
    const newProviders = uniqueProviders.filter((p) => !prevSet.has(p))
    if (newProviders.length > 0) {
      alerts.push({
        tmdb_id: item.tmdb_id,
        title: item.title,
        newProviders,
      })
    }
  }

  return { alerts, nextSnapshot }
}
