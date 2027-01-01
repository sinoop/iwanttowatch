import { NativeApp } from '@iwanttowatch/native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { maybeRunScheduledAlertCheck, mobileAlerts } from './src/alerts'
import { createLocalFetch } from './src/localEngine'
import { openStreamingProvider } from './src/utils/linking'
import { hydrateQueryCache, subscribeQueryPersistence } from './src/utils/queryPersistence'
import { subscribeWidgetSync } from './src/widgetData'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 60 * 24 * 7, // 7 days for the offline cache
      networkMode: 'offlineFirst',
      retry: 1,
    },
  },
})

/** The phone app: the website's screens from @iwanttowatch/native, with deep links, alerts, widgets, and Local mode. */
export default function App() {
  useEffect(() => {
    void hydrateQueryCache(queryClient)
    const unsubPersist = subscribeQueryPersistence(queryClient)
    const unsubWidget = subscribeWidgetSync(queryClient)
    const timer = setTimeout(() => void maybeRunScheduledAlertCheck(), 5000)
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void maybeRunScheduledAlertCheck()
    })
    return () => {
      clearTimeout(timer)
      sub.remove()
      unsubWidget()
      unsubPersist()
    }
  }, [])

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="light" />
        <NativeApp
          storageKey="@iwanttowatch:server_url"
          platform={{
            createLocalFetch,
            alerts: mobileAlerts,
            openOffer: ({ providerName, title, link }) => openStreamingProvider(providerName, title, link),
          }}
        />
      </QueryClientProvider>
    </SafeAreaProvider>
  )
}
