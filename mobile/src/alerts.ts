import {
  diffShortlistAvailability,
  type ShortlistAlert,
  type ShortlistAvailabilitySnapshot,
  type ShortlistFilmAvailability,
} from '@iwanttowatch/core'
import { apiFetch, type MobileAlertsController } from '@iwanttowatch/native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'

const ALERTS_ENABLED_KEY = '@iwanttowatch:alerts_enabled'
const ALERTS_SNAPSHOT_KEY = '@iwanttowatch:shortlist_snapshot'
const ALERTS_LAST_CHECK_KEY = '@iwanttowatch:alerts_last_check'
const CHANNEL_ID = 'streaming-alerts'
const MIN_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000 // 6 hours

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  })
}

async function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: 'Streaming availability alerts',
    importance: Notifications.AndroidImportance.DEFAULT,
    description: 'Notifies you when a shortlisted film becomes streamable on your services.',
  }).catch(() => null)
}

interface FeedItemLike {
  tmdb_id: number
  title: string
  availability?: {
    on_jellyfin?: boolean
    offers?: { name: string }[]
  }
}

async function fetchShortlistAvailability(): Promise<ShortlistFilmAvailability[]> {
  const resp = await apiFetch('/api/v1/feed?shortlist=true&available_only=false&limit=50')
  if (!resp.ok) {
    throw new Error(`Couldn’t check shortlist (${resp.status}).`)
  }
  const data = (await resp.json()) as { items?: FeedItemLike[] }
  const items = Array.isArray(data?.items) ? data.items : []
  return items.map((item) => {
    const providers: string[] = []
    if (item.availability?.on_jellyfin) providers.push('Jellyfin')
    for (const offer of item.availability?.offers ?? []) {
      if (offer.name) providers.push(offer.name)
    }
    return {
      tmdb_id: item.tmdb_id,
      title: item.title,
      providers,
    }
  })
}

async function loadSnapshot(): Promise<ShortlistAvailabilitySnapshot | null> {
  try {
    const raw = await AsyncStorage.getItem(ALERTS_SNAPSHOT_KEY)
    if (!raw) return null
    return JSON.parse(raw) as ShortlistAvailabilitySnapshot
  } catch {
    return null
  }
}

async function fireNotifications(alerts: readonly ShortlistAlert[]): Promise<void> {
  if (Platform.OS === 'web' || alerts.length === 0) return
  await ensureChannel()
  for (const alert of alerts.slice(0, 5)) {
    const where = alert.newProviders.join(', ')
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `Now streaming on ${where}`,
        body: `${alert.title} from your shortlist is ready to watch.`,
        data: { tmdb_id: alert.tmdb_id },
      },
      trigger: null,
    }).catch(() => null)
  }
}

export const mobileAlerts: MobileAlertsController = {
  async isEnabled(): Promise<boolean> {
    try {
      return (await AsyncStorage.getItem(ALERTS_ENABLED_KEY)) === '1'
    } catch {
      return false
    }
  },

  async setEnabled(enabled: boolean): Promise<{ enabled: boolean; permissionDenied?: boolean }> {
    if (!enabled) {
      await AsyncStorage.setItem(ALERTS_ENABLED_KEY, '0').catch(() => null)
      return { enabled: false }
    }
    if (Platform.OS !== 'web') {
      await ensureChannel()
      const current = await Notifications.getPermissionsAsync()
      let status = current.status
      if (status !== 'granted') {
        const req = await Notifications.requestPermissionsAsync()
        status = req.status
      }
      if (status !== 'granted') {
        await AsyncStorage.setItem(ALERTS_ENABLED_KEY, '0').catch(() => null)
        return { enabled: false, permissionDenied: true }
      }
    }
    await AsyncStorage.setItem(ALERTS_ENABLED_KEY, '1').catch(() => null)
    // Seed snapshot on enable so already-available shortlisted titles don't spam notifications.
    try {
      const existing = await loadSnapshot()
      if (!existing) {
        const items = await fetchShortlistAvailability()
        const { nextSnapshot } = diffShortlistAvailability(null, items)
        await AsyncStorage.setItem(ALERTS_SNAPSHOT_KEY, JSON.stringify(nextSnapshot))
        await AsyncStorage.setItem(ALERTS_LAST_CHECK_KEY, new Date().toISOString())
      }
    } catch {
      // Snapshot will be seeded on next successful check.
    }
    return { enabled: true }
  },

  async getLastCheckedAt(): Promise<string | null> {
    try {
      return await AsyncStorage.getItem(ALERTS_LAST_CHECK_KEY)
    } catch {
      return null
    }
  },

  async checkNow() {
    const previous = await loadSnapshot()
    const current = await fetchShortlistAvailability()
    const { alerts, nextSnapshot } = diffShortlistAvailability(previous, current)
    await AsyncStorage.setItem(ALERTS_SNAPSHOT_KEY, JSON.stringify(nextSnapshot)).catch(() => null)
    await AsyncStorage.setItem(ALERTS_LAST_CHECK_KEY, new Date().toISOString()).catch(() => null)
    if (alerts.length > 0 && (await mobileAlerts.isEnabled())) {
      await fireNotifications(alerts)
    }
    return { checked: current.length, alerts }
  },
}

/**
 * Quietly checks shortlist streaming availability when the app starts or returns to foreground,
 * throttled to at most once every 6 hours and only when the user has enabled alerts.
 */
export async function maybeRunScheduledAlertCheck(): Promise<void> {
  try {
    if (!(await mobileAlerts.isEnabled())) return
    const lastIso = await mobileAlerts.getLastCheckedAt()
    if (lastIso) {
      const elapsed = Date.now() - Date.parse(lastIso)
      if (Number.isFinite(elapsed) && elapsed < MIN_CHECK_INTERVAL_MS) return
    }
    await mobileAlerts.checkNow()
  } catch {
    // Ignore transient offline / unauthenticated failures during passive foreground checks.
  }
}
