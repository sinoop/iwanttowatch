import * as Linking from 'expo-linking'

/**
 * Open a streaming provider app via native deep link (iOS & Android) or web fallback.
 * On iOS, every scheme checked via `Linking.canOpenURL` must be listed in
 * `ios.infoPlist.LSApplicationQueriesSchemes` in `mobile/app.json`.
 */
export async function openStreamingProvider(
  providerName: string,
  filmTitle: string,
  fallbackUrl?: string | null,
): Promise<void> {
  const normalized = providerName.toLowerCase()
  const encodedTitle = encodeURIComponent(filmTitle)

  const candidates: string[] = []

  if (normalized.includes('netflix')) {
    candidates.push(`nflx://search?q=${encodedTitle}`)
  } else if (normalized.includes('prime') || normalized.includes('amazon')) {
    candidates.push(`primevideo://search?query=${encodedTitle}`)
  } else if (normalized.includes('hotstar')) {
    candidates.push(`hotstar://search?q=${encodedTitle}`, `disneyplus://search?q=${encodedTitle}`)
  } else if (normalized.includes('disney')) {
    candidates.push(`disneyplus://search?q=${encodedTitle}`)
  } else if (normalized.includes('apple')) {
    candidates.push(`videos://search?q=${encodedTitle}`)
  } else if (normalized.includes('hulu')) {
    candidates.push(`hulu://search?q=${encodedTitle}`)
  } else if (normalized === 'max' || normalized.includes('hbo')) {
    candidates.push(`max://search?q=${encodedTitle}`)
  } else if (normalized.includes('mubi')) {
    candidates.push(`mubi://search?q=${encodedTitle}`)
  } else if (normalized.includes('crunchyroll')) {
    candidates.push(`crunchyroll://search?q=${encodedTitle}`)
  }

  for (const url of candidates) {
    try {
      const canOpen = await Linking.canOpenURL(url)
      if (canOpen) {
        await Linking.openURL(url)
        return
      }
    } catch {
      // Try next candidate or fall through to web URL
    }
  }

  if (fallbackUrl) {
    try {
      await Linking.openURL(fallbackUrl)
    } catch {
      // Link couldn't be opened
    }
  }
}
