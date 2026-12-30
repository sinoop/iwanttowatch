import type { Me } from '@iwanttowatch/api-client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Linking from 'expo-linking'
import { View } from 'react-native'
import { useDeviceContext } from 'twrnc'
import { api } from './api'
import Connect from './Connect'
import Discover from './Discover'
import Invite from './Invite'
import LocalOnboarding from './LocalOnboarding'
import Login from './Login'
import { NavProvider, matchPath, useNav } from './nav'
import { PlatformProvider, type NativePlatform } from './platform'
import Review from './Review'
import { ServerProvider, useServer } from './server'
import Settings from './Settings'
import SetupWizard from './SetupWizard'
import Shell from './Shell'
import Taste from './Taste'
import Together from './Together'
import Vote from './Vote'
import { tw } from './tw'
import { Button, Spinner, T } from './ui'

/**
 * The whole web app for the phone and TV apps. The host app wraps it in a
 * QueryClientProvider and SafeAreaProvider and says how to open films.
 */
export function NativeApp({
  platform,
  storageKey,
  defaultServerUrl,
}: {
  platform: Partial<NativePlatform>
  /** AsyncStorage key for the server address or standalone local marker. */
  storageKey: string
  defaultServerUrl?: string
}) {
  useDeviceContext(tw)
  return (
    <PlatformProvider value={platform}>
      <View style={tw`flex-1 bg-page`}>
        <ServerProvider storageKey={storageKey}>
          <Main defaultServerUrl={defaultServerUrl} />
        </ServerProvider>
      </View>
    </PlatformProvider>
  )
}

/** A guest vote or invite token from a link such as iwanttowatch://vote/<token>. */
function useLinkToken(kind: 'vote' | 'invite'): string | undefined {
  const url = Linking.useURL()
  if (!url) return undefined
  const { hostname, path } = Linking.parse(url)
  const parts = [hostname, ...(path ?? '').split('/')].filter(Boolean)
  return parts[0] === kind && parts[1] && /^[\w-]+$/.test(parts[1]) ? parts[1] : undefined
}

function Main({ defaultServerUrl }: { defaultServerUrl?: string }) {
  const server = useServer()
  const queryClient = useQueryClient()
  // Guests open a vote link, and new members an invite link, without an account, so both
  // skip setup and sign-in, as on the web.
  const voteToken = useLinkToken('vote')
  const inviteToken = useLinkToken('invite')
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/v1/setup')
      if (!response.ok || !data) {
        throw new Error(`Server returned HTTP ${response.status}`)
      }
      return data
    },
    enabled: !!server.url,
  })
  const me = useQuery({
    queryKey: ['me'],
    // Only an explicit 401 means "signed out"; network errors and 502/503/504 during a
    // server restart throw so cached session/feed data stays usable offline.
    queryFn: async () => {
      const { data, response } = await api.GET('/api/v1/me')
      if (response.status === 401) return null
      if (!response.ok || !data) {
        throw new Error(`Server returned HTTP ${response.status}`)
      }
      return data
    },
    enabled: !!server.url,
  })

  if (!server.url) return <Connect defaultUrl={defaultServerUrl} />
  if (!server.isLocal && voteToken) return <Vote token={voteToken} />
  if (!server.isLocal && inviteToken) return <Invite token={inviteToken} />

  // Show a spinner only on cold boot when we don't yet have cached setup/me data.
  if ((setup.isPending && !setup.data) || (me.isPending && me.data === undefined)) {
    return (
      <View style={tw`flex-1 items-center justify-center`}>
        <Spinner size="large" />
      </View>
    )
  }

  // If we already have a cached user (from offline storage or an earlier check) while the
  // remote server is unreachable or restarting (502/503), keep the app open in offline mode!
  const remoteOffline = !server.isLocal && (setup.isError || me.isError)
  if (remoteOffline && me.data) {
    return (
      <NavProvider>
        <Routes
          me={me.data}
          offlineMessage={`Server at ${server.url} is unreachable — showing cached data.`}
          onRetryConnection={() => {
            void setup.refetch()
            void me.refetch()
          }}
        />
      </NavProvider>
    )
  }

  if (!setup.data) {
    return (
      <View style={tw`flex-1 items-center justify-center gap-4 p-8`}>
        <T style={tw`text-center text-sm text-white/60`}>
          {server.isLocal
            ? 'Could not start the local iWantToWatch engine on this device.'
            : `iWantToWatch server at ${server.url} is unreachable. Is it running?`}
        </T>
        <View style={tw`flex-row gap-2`}>
          <Button onPress={() => void setup.refetch()}>Try again</Button>
          <Button variant="ghost" onPress={() => void server.disconnect()}>
            {server.isLocal ? 'Back' : 'Change server'}
          </Button>
        </View>
      </View>
    )
  }

  if (!setup.data.complete) {
    return server.isLocal ? (
      <LocalOnboarding
        onComplete={(created) => {
          queryClient.setQueryData(['me'], created)
          queryClient.setQueryData(['setup'], { complete: true, jellyfin_login: false })
        }}
      />
    ) : (
      <SetupWizard />
    )
  }

  if (!me.data) {
    if (server.isLocal) {
      return (
        <LocalOnboarding
          onComplete={(created) => {
            queryClient.setQueryData(['me'], created)
            queryClient.setQueryData(['setup'], { complete: true, jellyfin_login: false })
          }}
        />
      )
    }
    return <Login />
  }

  return (
    <NavProvider>
      <Routes me={me.data} />
    </NavProvider>
  )
}

function Routes({
  me,
  offlineMessage,
  onRetryConnection,
}: {
  me: Me
  offlineMessage?: string | null
  onRetryConnection?: () => void
}) {
  const { path } = useNav()
  let page = <Discover me={me} />
  if (path === '/together') page = <Together me={me} />
  else if (path === '/taste' || path === '/taste/grain' || path === '/taste/people') page = <Taste me={me} />
  else if (!me.is_child && matchPath('/taste/imports/:jobId', path)) page = <Review />
  else if (!me.is_child && path.startsWith('/settings')) page = <Settings me={me} />
  return (
    <Shell me={me} offlineMessage={offlineMessage} onRetryConnection={onRetryConnection}>
      {page}
    </Shell>
  )
}
