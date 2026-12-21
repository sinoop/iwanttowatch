import { NativeModules, Platform } from 'react-native'
import * as Linking from 'expo-linking'

export interface LaunchResult {
  launched: boolean
  label: string
  message?: string
}

export interface ProviderBrand {
  color: string
  shortLabel: string
}

interface NativeLaunchResponse {
  launched: boolean
  packageName?: string
  method?: 'item' | 'deeplink' | 'search' | 'app'
  reason?: string
}

interface TvAppLauncherNative {
  launchJellyfin(itemId: string | null, title: string | null): Promise<NativeLaunchResponse>
  launchStreamingApp(
    packageCandidates: string[],
    deepLinks: string[],
    title: string | null,
    providerName: string | null,
  ): Promise<NativeLaunchResponse>
}

const TvAppLauncher: TvAppLauncherNative | undefined =
  Platform.OS === 'android' ? NativeModules.TvAppLauncher : undefined

interface ProviderLauncher {
  match: (normalizedName: string) => boolean
  packages: string[]
  buildUrls: (encodedTitle: string) => string[]
  brand: ProviderBrand
}

const TV_PROVIDER_LAUNCHERS: ProviderLauncher[] = [
  {
    match: (n) => n.includes('netflix'),
    packages: ['com.netflix.ninja', 'com.netflix.mediaclient'],
    buildUrls: (q) => [`nflx://www.netflix.com/search?q=${q}`],
    brand: { color: '#dc2626', shortLabel: 'Netflix' },
  },
  {
    match: (n) => n.includes('prime') || n.includes('amazon'),
    packages: [
      'com.amazon.amazonvideo.livingroom',
      'com.amazon.amazonvideo.livingroom.nvidia',
      'com.amazon.avod.thirdpartyclient',
    ],
    buildUrls: (q) => [
      `https://app.primevideo.com/search?phrase=${q}`,
      `https://watch.amazon.com/search?phrase=${q}`,
      `primevideo://search?query=${q}`,
    ],
    brand: { color: '#0284c7', shortLabel: 'Prime Video' },
  },
  {
    match: (n) => n.includes('hotstar') || n.includes('jiohotstar'),
    packages: [
      'in.startv.hotstar',
      'in.startv.hotstar.dplus.tv',
      'in.startv.hotstar.dplus',
      'com.hotstar.tv',
      'com.jio.media.ondemand',
    ],
    buildUrls: (q) => [
      `hotstar://search?q=${q}`,
      `https://www.hotstar.com/in/explore?search_query=${q}`,
    ],
    brand: { color: '#2563eb', shortLabel: 'JioHotstar' },
  },
  {
    match: (n) => n.includes('disney'),
    packages: ['com.disney.disneyplus'],
    buildUrls: (q) => [
      `https://www.disneyplus.com/search?q=${q}`,
      `disneyplus://www.disneyplus.com/search?q=${q}`,
    ],
    brand: { color: '#1d4ed8', shortLabel: 'Disney+' },
  },
  {
    match: (n) => n.includes('hulu'),
    packages: ['com.hulu.livingroomplus', 'com.hulu.plus'],
    buildUrls: (q) => [
      `https://www.hulu.com/search?q=${q}`,
      `hulu://video/search?q=${q}`,
    ],
    brand: { color: '#16a34a', shortLabel: 'Hulu' },
  },
  {
    match: (n) => n.includes('apple'),
    packages: [
      'com.apple.atve.sony.appletv',
      'com.apple.atve.androidtv.appletv',
      'com.apple.atve.amazon.appletv',
    ],
    buildUrls: (q) => [`https://tv.apple.com/search?term=${q}`],
    brand: { color: '#334155', shortLabel: 'Apple TV+' },
  },
  {
    match: (n) => n.includes('max') || n.includes('hbo'),
    packages: ['com.wbd.stream', 'com.hbo.hbonow'],
    buildUrls: (q) => [`https://play.max.com/search?q=${q}`],
    brand: { color: '#1e40af', shortLabel: 'Max' },
  },
  {
    match: (n) => n.includes('peacock'),
    packages: ['com.peacocktv.peacockandroid', 'com.peacock.peacockfiretv'],
    buildUrls: (q) => [`https://www.peacocktv.com/watch/search?q=${q}`],
    brand: { color: '#0f172a', shortLabel: 'Peacock' },
  },
  {
    match: (n) => n.includes('paramount'),
    packages: ['com.cbs.ott', 'com.cbs.ca'],
    buildUrls: (q) => [
      `pplus://www.paramountplus.com/search/?q=${q}`,
      `https://www.paramountplus.com/search/?q=${q}`,
    ],
    brand: { color: '#0369a1', shortLabel: 'Paramount+' },
  },
  {
    match: (n) => n.includes('youtube tv'),
    packages: ['com.google.android.youtube.tvunplugged'],
    buildUrls: (q) => [`https://tv.youtube.com/search/${q}`],
    brand: { color: '#dc2626', shortLabel: 'YouTube TV' },
  },
  {
    match: (n) => n.includes('youtube'),
    packages: ['com.google.android.youtube.tv', 'com.google.android.youtube'],
    buildUrls: (q) => [
      `vnd.youtube://results?search_query=${q}`,
      `https://www.youtube.com/results?search_query=${q}`,
    ],
    brand: { color: '#b91c1c', shortLabel: 'YouTube' },
  },
  {
    match: (n) => n.includes('mubi'),
    packages: ['com.mubi'],
    buildUrls: (q) => [
      `mubi://search?q=${q}`,
      `https://mubi.com/en/search?query=${q}`,
    ],
    brand: { color: '#0f766e', shortLabel: 'MUBI' },
  },
  {
    match: (n) => n.includes('crunchyroll'),
    packages: ['com.crunchyroll.crunchyroid', 'com.ellation.crunchyroll'],
    buildUrls: (q) => [
      `crunchyroll://search?q=${q}`,
      `https://www.crunchyroll.com/search?q=${q}`,
    ],
    brand: { color: '#ea580c', shortLabel: 'Crunchyroll' },
  },
  {
    match: (n) => n.includes('criterion'),
    packages: ['com.criterionchannel'],
    buildUrls: (q) => [`https://www.criterionchannel.com/search?q=${q}`],
    brand: { color: '#334155', shortLabel: 'Criterion' },
  },
  {
    match: (n) => n.includes('kanopy'),
    packages: ['com.kanopy.tvapp', 'com.kanopy'],
    buildUrls: (q) => [`https://www.kanopy.com/en/search?query=${q}`],
    brand: { color: '#c2410c', shortLabel: 'Kanopy' },
  },
  {
    match: (n) => n.includes('hoopla'),
    packages: ['com.hoopladigital.android'],
    buildUrls: (q) => [`https://www.hoopladigital.com/search?q=${q}`],
    brand: { color: '#0284c7', shortLabel: 'Hoopla' },
  },
  {
    match: (n) => n.includes('sonyliv'),
    packages: ['com.sonyliv'],
    buildUrls: (q) => [
      `sonyliv://search?q=${q}`,
      `https://www.sonyliv.com/search?query=${q}`,
    ],
    brand: { color: '#4f46e5', shortLabel: 'SonyLIV' },
  },
  {
    match: (n) => n.includes('zee5'),
    packages: ['com.graymatrix.did'],
    buildUrls: (q) => [
      `zee5://search?q=${q}`,
      `https://www.zee5.com/search?q=${q}`,
    ],
    brand: { color: '#7c3aed', shortLabel: 'ZEE5' },
  },
  {
    match: (n) => n.includes('sun nxt') || n.includes('sunnxt'),
    packages: ['com.suntv.sunnxt'],
    buildUrls: (q) => [`https://www.sunnxt.com/search?q=${q}`],
    brand: { color: '#d97706', shortLabel: 'Sun NXT' },
  },
  {
    match: (n) => n === 'aha' || n.includes('aha video'),
    packages: ['aha.video'],
    buildUrls: (q) => [`https://www.aha.video/search?q=${q}`],
    brand: { color: '#ea580c', shortLabel: 'aha' },
  },
  {
    match: (n) => n.includes('plex'),
    packages: ['com.plexapp.android'],
    buildUrls: (q) => [`plex://search?query=${q}`],
    brand: { color: '#ca8a04', shortLabel: 'Plex' },
  },
  {
    match: (n) => n.includes('tubi'),
    packages: ['com.tubitv'],
    buildUrls: (q) => [
      `tubitv://search?q=${q}`,
      `https://tubitv.com/search/${q}`,
    ],
    brand: { color: '#9333ea', shortLabel: 'Tubi' },
  },
  {
    match: (n) => n.includes('pluto'),
    packages: ['tv.pluto.android'],
    buildUrls: (q) => [`https://pluto.tv/search/details/movies/${q}`],
    brand: { color: '#ca8a04', shortLabel: 'Pluto TV' },
  },
  {
    match: (n) => n.includes('vudu') || n.includes('fandango'),
    packages: ['air.com.vudu.air.DownloaderTablet'],
    buildUrls: (q) => [`https://athome.fandango.com/content/browse/search?searchString=${q}`],
    brand: { color: '#1d4ed8', shortLabel: 'Fandango' },
  },
  {
    match: (n) => n.includes('google play') || n.includes('google tv'),
    packages: ['com.google.android.videos'],
    buildUrls: () => [],
    brand: { color: '#059669', shortLabel: 'Google TV' },
  },
]

export function getProviderBrand(providerName: string): ProviderBrand {
  const normalized = providerName.toLowerCase()
  if (normalized.includes('jellyfin')) {
    return { color: '#7c3aed', shortLabel: 'Jellyfin' }
  }
  const found = TV_PROVIDER_LAUNCHERS.find((p) => p.match(normalized))
  return found ? found.brand : { color: '#475569', shortLabel: providerName }
}

/**
 * Extract Jellyfin item ID from a server-generated web URL like:
 * https://jf.example.com/web/#/details?id=abc123&serverId=xyz
 */
function extractJellyfinItemId(jellyfinUrl?: string | null): string | null {
  if (!jellyfinUrl) return null
  const match = jellyfinUrl.match(/[?&]id=([^&#]+)/)
  return match ? decodeURIComponent(match[1]) : null
}

/**
 * Directly launch a movie in the native Jellyfin Android TV app.
 * Never falls back to opening a web browser on Android TV.
 */
export async function launchJellyfinMovie({
  jellyfinUrl,
  title,
}: {
  jellyfinUrl?: string | null
  title: string
}): Promise<LaunchResult> {
  const itemId = extractJellyfinItemId(jellyfinUrl)

  if (TvAppLauncher) {
    const res = await TvAppLauncher.launchJellyfin(itemId, title)
    if (res.launched) {
      return {
        launched: true,
        label: 'Jellyfin',
        message:
          res.method === 'item'
            ? 'Opened movie in Jellyfin'
            : `Opened Jellyfin — search "${title}" if not shown directly`,
      }
    }
    return {
      launched: false,
      label: 'Jellyfin',
      message:
        res.reason === 'not_installed'
          ? 'Jellyfin for Android TV is not installed on this TV.'
          : `Could not open Jellyfin app for "${title}".`,
    }
  }

  // Non-Android fallback (e.g. local web preview during development)
  if (Platform.OS === 'web' && jellyfinUrl) {
    await Linking.openURL(jellyfinUrl)
    return { launched: true, label: 'Jellyfin' }
  }

  return {
    launched: false,
    label: 'Jellyfin',
    message: 'Jellyfin app launcher is unavailable on this device.',
  }
}

/**
 * Directly launch a movie in the selected streaming service's native Android TV app.
 * Never opens generic HTTP/HTTPS URLs in a TV web browser.
 */
export async function launchStreamingService({
  providerName,
  title,
}: {
  providerName: string
  title: string
}): Promise<LaunchResult> {
  const normalized = providerName.toLowerCase()
  const encodedTitle = encodeURIComponent(title)
  const launcher = TV_PROVIDER_LAUNCHERS.find((p) => p.match(normalized))

  if (TvAppLauncher) {
    const packages = launcher ? launcher.packages : []
    const deepLinks = launcher ? launcher.buildUrls(encodedTitle) : []
    const res = await TvAppLauncher.launchStreamingApp(
      packages,
      deepLinks,
      title,
      providerName,
    )

    if (res.launched) {
      return {
        launched: true,
        label: providerName,
        message:
          res.method === 'app'
            ? `Opened ${providerName} app — search "${title}"`
            : `Opened in ${providerName}`,
      }
    }

    return {
      launched: false,
      label: providerName,
      message:
        res.reason === 'not_installed'
          ? `${providerName} app is not installed on this TV.`
          : `Could not open the ${providerName} app on this TV.`,
    }
  }

  if (Platform.OS === 'web' && launcher) {
    const webUrl = launcher.buildUrls(encodedTitle).find((u) => u.startsWith('http'))
    if (webUrl) {
      await Linking.openURL(webUrl)
      return { launched: true, label: providerName }
    }
  }

  return {
    launched: false,
    label: providerName,
    message: `Could not launch ${providerName} on this TV.`,
  }
}

/**
 * Launch a YouTube watch or search URL in the native YouTube Android TV app.
 * Returns null if the URL is not a YouTube URL.
 */
export async function launchYoutubeUrl(url: string): Promise<LaunchResult | null> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  const isYoutube =
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be'
  if (!isYoutube) return null

  const videoId =
    host === 'youtu.be'
      ? parsed.pathname.replace(/^\//, '').split('/')[0]
      : parsed.searchParams.get('v')
  const searchQuery = parsed.searchParams.get('search_query')

  const deepLinks: string[] = []
  if (videoId) {
    deepLinks.push(`vnd.youtube://${videoId}`, `https://www.youtube.com/watch?v=${videoId}`)
  } else if (searchQuery) {
    const q = encodeURIComponent(searchQuery)
    deepLinks.push(`vnd.youtube://results?search_query=${q}`, url)
  } else {
    deepLinks.push(url)
  }

  if (TvAppLauncher) {
    const res = await TvAppLauncher.launchStreamingApp(
      ['com.google.android.youtube.tv', 'com.google.android.youtube'],
      deepLinks,
      searchQuery,
      'YouTube',
    )
    if (res.launched) {
      return { launched: true, label: 'YouTube' }
    }
    return {
      launched: false,
      label: 'YouTube',
      message:
        res.reason === 'not_installed'
          ? 'YouTube app is not installed on this TV.'
          : 'Could not open YouTube on this TV.',
    }
  }

  if (Platform.OS === 'web') {
    await Linking.openURL(url)
    return { launched: true, label: 'YouTube' }
  }

  return {
    launched: false,
    label: 'YouTube',
    message: 'Could not open YouTube on this TV.',
  }
}
