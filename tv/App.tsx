import { NativeApp } from '@iwanttowatch/native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { launchJellyfinMovie, launchStreamingService, launchYoutubeUrl, type LaunchResult } from './src/utils/tvLaunching'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
})

/**
 * The Android TV app: the website's screens from @iwanttowatch/native, driven by the
 * remote's D-pad, opening films in the native Jellyfin and streaming apps.
 */
export default function App() {
  const [message, setMessage] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const report = useCallback((result: LaunchResult) => {
    if (!result.message) return
    setMessage(result.message)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setMessage(null), 4000)
  }, [])
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="light" />
        <NativeApp
          storageKey="@iwanttowatch_tv:server_url"
          platform={{
            isTv: true,
            openJellyfin: async ({ url, title }) => report(await launchJellyfinMovie({ jellyfinUrl: url, title })),
            openOffer: async ({ providerName, title }) => report(await launchStreamingService({ providerName, title })),
            // Launch YouTube trailer links in the native YouTube TV app; other web links need a browser.
            openUrl: async (url) => {
              const yt = await launchYoutubeUrl(url)
              if (yt) {
                report(yt)
                return
              }
              report({ launched: false, label: '', message: 'Open this link on your phone or computer.' })
            },
          }}
        />
        {message && (
          <View pointerEvents="none" style={styles.toast}>
            <Text style={styles.toastText}>{message}</Text>
          </View>
        )}
      </QueryClientProvider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    backgroundColor: '#151922',
    borderColor: 'rgba(255,255,255,0.15)',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  toastText: { color: '#e7e9ee', fontSize: 14 },
})
