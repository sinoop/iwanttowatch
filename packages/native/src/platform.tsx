import * as Linking from 'expo-linking'
import { createContext, useContext, type ReactNode } from 'react'

/**
 * What differs between the phone and TV apps: how films are opened in Jellyfin or a
 * streaming app, and whether the screen is driven by a D-pad remote.
 */
export interface MobileAlertsController {
  isEnabled: () => Promise<boolean>
  setEnabled: (enabled: boolean) => Promise<{ enabled: boolean; permissionDenied?: boolean }>
  getLastCheckedAt: () => Promise<string | null>
  checkNow: () => Promise<{
    checked: number
    alerts: { tmdb_id: number; title: string; newProviders: string[] }[]
  }>
}

export interface NativePlatform {
  isTv: boolean
  /** Play a film in Jellyfin. url is the film's page on the Jellyfin server. */
  openJellyfin: (film: { url: string | null; title: string }) => Promise<void>
  /** Open a film in a streaming service's app; link is its JustWatch page on TMDb. */
  openOffer: (offer: { providerName: string; title: string; link: string | null }) => Promise<void>
  /** Open a web page, such as a film's IMDb page or Radarr. */
  openUrl: (url: string) => Promise<void>
  /** Optional factory for an in-process standalone engine fetch transport (Local mode on mobile). */
  createLocalFetch?: () => Promise<typeof fetch>
  /** Optional local-notification controller for shortlist streaming availability alerts (mobile). */
  alerts?: MobileAlertsController
}

const defaultPlatform: NativePlatform = {
  isTv: false,
  openJellyfin: async ({ url }) => {
    if (url) await Linking.openURL(url)
  },
  openOffer: async ({ link }) => {
    if (link) await Linking.openURL(link)
  },
  openUrl: async (url) => {
    await Linking.openURL(url)
  },
}

const PlatformContext = createContext<NativePlatform>(defaultPlatform)

export function PlatformProvider({ value, children }: { value: Partial<NativePlatform>; children: ReactNode }) {
  return <PlatformContext.Provider value={{ ...defaultPlatform, ...value }}>{children}</PlatformContext.Provider>
}

export function usePlatform(): NativePlatform {
  return useContext(PlatformContext)
}
