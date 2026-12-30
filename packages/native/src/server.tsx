import AsyncStorage from '@react-native-async-storage/async-storage'
import { createApiClient } from '@iwanttowatch/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { LOCAL_MODE_URL, configureApi } from './api'
import { usePlatform } from './platform'

export type ConnectionMode = 'server' | 'local' | null

interface Server {
  /** The connected server's URL, LOCAL_MODE_URL in standalone mode, or null before the user picks one. */
  url: string | null
  /** Active mode: remote server, on-device standalone local mode, or null (not chosen). */
  mode: ConnectionMode
  /** True when running on-device with no external server. */
  isLocal: boolean
  /** True when this platform supports on-device Local mode (mobile). */
  canUseLocal: boolean
  /** Check that url answers like an iWantToWatch server, then connect to it. */
  connect: (url: string) => Promise<void>
  /** Switch to standalone on-device Local mode (embedded SQLite + Hono engine). */
  connectLocal: () => Promise<void>
  /** Return to the Connect screen (does not delete local database data). */
  disconnect: () => Promise<void>
}

const ServerContext = createContext<Server | null>(null)

export function normaliseServerUrl(raw: string) {
  const trimmed = raw.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

/** Remembers whether the app is in standalone Local mode or connected to a remote server. */
export function ServerProvider({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const queryClient = useQueryClient()
  const platform = usePlatform()
  const canUseLocal = typeof platform.createLocalFetch === 'function'
  const [url, setUrl] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    let active = true
    AsyncStorage.getItem(storageKey)
      .catch(() => null)
      .then(async (saved) => {
        if (!active) return
        if (saved === LOCAL_MODE_URL) {
          if (platform.createLocalFetch) {
            try {
              const localFetch = await platform.createLocalFetch()
              if (!active) return
              configureApi(LOCAL_MODE_URL, { fetch: localFetch, local: true })
              setUrl(LOCAL_MODE_URL)
              return
            } catch {
              // Fall back to Connect screen if local DB failed to open.
            }
          }
          if (active) setUrl(null)
          return
        }
        if (saved) configureApi(saved)
        if (active) setUrl(saved ?? null)
      })
    return () => {
      active = false
    }
  }, [storageKey, platform])

  const connect = useCallback(
    async (raw: string) => {
      const next = normaliseServerUrl(raw)
      let ok = false
      try {
        const { data } = await createApiClient(next).GET('/api/v1/setup')
        ok = data !== undefined
      } catch {
        throw new Error(`Couldn't reach ${next}. Check the address and that the server is running.`)
      }
      if (!ok) throw new Error(`${next} doesn't look like an iWantToWatch server.`)
      await AsyncStorage.setItem(storageKey, next)
      configureApi(next)
      queryClient.clear()
      setUrl(next)
    },
    [storageKey, queryClient],
  )

  const connectLocal = useCallback(async () => {
    if (!platform.createLocalFetch) {
      throw new Error('Standalone on-device mode is not available on this device.')
    }
    const localFetch = await platform.createLocalFetch()
    await AsyncStorage.setItem(storageKey, LOCAL_MODE_URL)
    configureApi(LOCAL_MODE_URL, { fetch: localFetch, local: true })
    queryClient.clear()
    setUrl(LOCAL_MODE_URL)
  }, [storageKey, queryClient, platform])

  const disconnect = useCallback(async () => {
    await AsyncStorage.removeItem(storageKey)
    queryClient.clear()
    setUrl(null)
  }, [storageKey, queryClient])

  if (url === undefined) return null
  const isLocal = url === LOCAL_MODE_URL
  const mode: ConnectionMode = url === null ? null : isLocal ? 'local' : 'server'
  return (
    <ServerContext.Provider value={{ url, mode, isLocal, canUseLocal, connect, connectLocal, disconnect }}>
      {children}
    </ServerContext.Provider>
  )
}

export function useServer(): Server {
  const server = useContext(ServerContext)
  if (!server) throw new Error('useServer must be used inside ServerProvider')
  return server
}
