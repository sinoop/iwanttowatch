import AsyncStorage from '@react-native-async-storage/async-storage'
import { createApiClient } from '@iwanttowatch/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { configureApi } from './api'

interface Server {
  /** The connected server's URL, or null before the user picks one. */
  url: string | null
  /** Check that url answers like an iWantToWatch server, then connect to it. */
  connect: (url: string) => Promise<void>
  disconnect: () => Promise<void>
}

const ServerContext = createContext<Server | null>(null)

export function normaliseServerUrl(raw: string) {
  const trimmed = raw.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

/** Remembers which iWantToWatch server the app talks to and points the API client at it. */
export function ServerProvider({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const queryClient = useQueryClient()
  const [url, setUrl] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    AsyncStorage.getItem(storageKey)
      .catch(() => null)
      .then((saved) => {
        if (saved) configureApi(saved)
        setUrl(saved ?? null)
      })
  }, [storageKey])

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

  const disconnect = useCallback(async () => {
    await AsyncStorage.removeItem(storageKey)
    queryClient.clear()
    setUrl(null)
  }, [storageKey, queryClient])

  if (url === undefined) return null
  return <ServerContext.Provider value={{ url, connect, disconnect }}>{children}</ServerContext.Provider>
}

export function useServer(): Server {
  const server = useContext(ServerContext)
  if (!server) throw new Error('useServer must be used inside ServerProvider')
  return server
}
