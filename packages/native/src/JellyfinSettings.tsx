import type { ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { api, copyToClipboard, errorMessage, serverUrl } from './api'
import { relativeTime } from './intl'
import { OnBadge as Badge, mono } from './settings/SettingsLayout'
import { tw } from './tw'
import { Button, Details, ErrorText, Field, T } from './ui'

function ago(iso: string) {
  const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60000)
  if (Math.abs(minutes) < 60) return relativeTime(minutes, 'minute')
  if (Math.abs(minutes) < 48 * 60) return relativeTime(Math.round(minutes / 60), 'hour')
  return relativeTime(Math.round(minutes / 1440), 'day')
}

/** The admin's connection to the household Jellyfin server, with sync status and webhook setup. */
export function JellyfinServer({ settings }: { settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const jellyfin = settings.jellyfin
  const connected = jellyfin.url !== null
  const [url, setUrl] = useState(jellyfin.url ?? '')
  const [apiKey, setApiKey] = useState('')
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
  }, [])
  const onSaved = (data: ServerSettings | undefined) => {
    queryClient.setQueryData(['settings'], data)
    queryClient.invalidateQueries({ queryKey: ['jellyfin-account'] })
  }
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/settings/jellyfin', {
        body: { url, api_key: apiKey || null },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      onSaved(data)
      setApiKey('')
    },
  })
  const disconnect = useMutation({
    mutationFn: async () => (await api.DELETE('/api/v1/settings/jellyfin')).data,
    onSuccess: (data) => {
      onSaved(data)
      setUrl('')
      save.reset()
    },
  })
  const syncNow = useMutation({
    mutationFn: () => api.POST('/api/v1/settings/jellyfin/sync'),
    onSuccess: () => {
      refreshTimer.current = setTimeout(() => queryClient.invalidateQueries({ queryKey: ['settings'] }), 1500)
    },
  })
  const submit = () => {
    if (save.isPending || !url.trim() || (!connected && !apiKey)) return
    save.mutate()
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold`}>
          Jellyfin
        </T>
        <Badge on={connected}>{connected ? 'Connected' : 'Not connected'}</Badge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Reads the movies in your Jellyfin libraries and what each linked person has watched or favourited, so you never
        log a film by hand. Household members can then sign in with their Jellyfin username and password. Create an API key
        in Jellyfin under Dashboard → API Keys.
      </T>
      <View style={tw`mt-4 gap-3`}>
        <Field
          label="Server URL"
          placeholder="http://192.168.1.10:8096"
          keyboardType="url"
          value={url}
          onChangeText={setUrl}
          onSubmitEditing={submit}
        />
        <Field
          label="API key"
          secureTextEntry
          autoComplete="off"
          placeholder={connected ? 'Saved; leave blank to keep it' : ''}
          value={apiKey}
          onChangeText={setApiKey}
          onSubmitEditing={submit}
        />
        {save.error && <ErrorText>{save.error.message}</ErrorText>}
        <View style={tw`flex-row flex-wrap gap-2`}>
          <Button onPress={submit} disabled={save.isPending || !url.trim() || (!connected && !apiKey)}>
            {save.isPending ? 'Checking…' : connected ? 'Check and save' : 'Connect'}
          </Button>
          {connected && (
            <Button variant="ghost" onPress={() => disconnect.mutate()} disabled={disconnect.isPending}>
              Disconnect
            </Button>
          )}
        </View>
      </View>
      {connected && (
        <>
          <SyncStatus settings={settings} onSync={() => syncNow.mutate()} syncing={syncNow.isPending} />
          {jellyfin.webhook_path && <WebhookSetup path={jellyfin.webhook_path} receivedAt={jellyfin.webhook_at} />}
        </>
      )}
    </View>
  )
}

function SyncStatus({ settings, onSync, syncing }: { settings: ServerSettings; onSync: () => void; syncing: boolean }) {
  const j = settings.jellyfin
  return (
    <View style={tw`mt-5 gap-2 border-t border-white/10 pt-4`}>
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
        <T style={tw`shrink text-sm text-white/70`}>
          {j.synced_at ? `Synced ${ago(j.synced_at)}` : 'Not synced yet'} · {j.library_movies}{' '}
          {j.library_movies === 1 ? 'movie' : 'movies'} · {j.linked_users} {j.linked_users === 1 ? 'person' : 'people'} linked
        </T>
        <Button variant="ghost" onPress={onSync} disabled={syncing}>
          Sync now
        </Button>
      </View>
      {j.error && <ErrorText>{j.error}</ErrorText>}
      {j.unmatched_count > 0 && (
        <Details
          summary={`${j.unmatched_count} ${j.unmatched_count === 1 ? 'movie' : 'movies'} couldn’t be matched to TMDb`}
          summaryStyle={tw`text-sm text-white/60`}
        >
          <T style={tw`mt-2 text-sm text-white/60`}>
            Give them a TMDb or IMDb ID in Jellyfin (Edit metadata, or a folder name like{' '}
            <T style={[tw`text-sm text-white/80`, mono]}>Film Name (2015) [tmdbid-12345]</T>), then sync again.
          </T>
          <View style={tw`mt-2`}>
            {j.unmatched.map((name) => (
              <View key={name} style={tw`flex-row`}>
                <T style={tw`w-5 text-sm text-white/60`}>•</T>
                <T style={tw`flex-1 text-sm text-white/60`}>{name}</T>
              </View>
            ))}
          </View>
        </Details>
      )}
    </View>
  )
}

function WebhookSetup({ path, receivedAt }: { path: string; receivedAt: string | null }) {
  const url = serverUrl() + path
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    if (await copyToClipboard(url)) setCopied(true)
  }
  const step = (n: number, children: ReactNode) => (
    <View style={tw`flex-row`}>
      <T style={tw`w-5 text-sm text-white/60`}>{n}.</T>
      <View style={tw`flex-1`}>{children}</View>
    </View>
  )
  return (
    <Details
      style={tw`mt-4 border-t border-white/10 pt-4`}
      summary={
        <T style={tw`shrink text-sm text-white/80`}>
          Instant updates with the Webhook plugin{' '}
          <T style={tw`text-sm text-white/50`}>
            · {receivedAt ? `last webhook ${ago(receivedAt)}` : 'optional; otherwise changes arrive within 30 minutes'}
          </T>
        </T>
      }
    >
      <View style={tw`mt-3 gap-2`}>
        {step(1, <T style={tw`text-sm text-white/60`}>In Jellyfin, open Dashboard → Plugins → Catalog, install Webhook, and restart Jellyfin.</T>)}
        {step(2, <T style={tw`text-sm text-white/60`}>Open the Webhook plugin and choose Add Generic Destination.</T>)}
        {step(
          3,
          <>
            <T style={tw`text-sm text-white/60`}>
              Set Webhook Url to this address. Jellyfin must be able to reach it; if both run in Docker, the host name may
              differ from the one in your browser.
            </T>
            <View style={tw`mt-2 flex-row gap-2`}>
              <View style={tw`min-w-0 flex-1 justify-center rounded-lg bg-black/30 px-3 py-2`}>
                <T numberOfLines={1} selectable style={[tw`text-sm text-white/80`, mono]}>
                  {url}
                </T>
              </View>
              <Button variant="ghost" onPress={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </View>
          </>,
        )}
        {step(
          4,
          <T style={tw`text-sm text-white/60`}>
            Tick the notification types Item Added, Item Deleted, Playback Stop, and User Data Saved; the item type Movies;
            and Send All Properties. Then save.
          </T>,
        )}
      </View>
    </Details>
  )
}

/** Each person's link between their iWantToWatch account and their Jellyfin user. */
export function JellyfinAccount() {
  const queryClient = useQueryClient()
  const account = useQuery({
    queryKey: ['jellyfin-account'],
    queryFn: async () => (await api.GET('/api/v1/me/jellyfin')).data ?? null,
    // The first sync runs in the background after linking.
    refetchInterval: (query) => (query.state.data?.linked && query.state.data.library_movies === 0 ? 3000 : false),
  })
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const onChanged = (data: unknown) => {
    queryClient.setQueryData(['jellyfin-account'], data)
    queryClient.invalidateQueries({ queryKey: ['settings'] })
  }
  const link = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/me/jellyfin', { body: { username, password } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      onChanged(data)
      setPassword('')
    },
  })
  const unlink = useMutation({
    mutationFn: async () => (await api.DELETE('/api/v1/me/jellyfin')).data,
    onSuccess: onChanged,
  })
  const submit = () => {
    if (link.isPending || !username.trim()) return
    link.mutate()
  }
  const a = account.data
  if (account.isPending) {
    return (
      <View style={tw`rounded-xl border border-white/10 p-5`}>
        <T style={tw`text-sm text-white/60`}>Checking Jellyfin link…</T>
      </View>
    )
  }
  if (!a?.server_configured) {
    return (
      <View style={tw`rounded-xl border border-dashed border-white/15 p-5`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Your Jellyfin account
        </T>
        <T style={tw`mt-2 text-sm text-white/60`}>
          A Jellyfin server has not been connected by an admin yet. Once connected, you can link your personal Jellyfin
          account here.
        </T>
      </View>
    )
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold`}>
          Your Jellyfin account
        </T>
        <Badge on={a.linked}>{a.linked ? 'Linked' : 'Not linked'}</Badge>
      </View>
      {a.linked ? (
        <View style={tw`mt-3 flex-row flex-wrap items-center justify-between gap-3`}>
          <T style={tw`shrink text-sm text-white/70`}>
            {a.library_movies === 0
              ? 'Reading your library…'
              : `${a.library_movies} ${a.library_movies === 1 ? 'movie' : 'movies'} in your libraries · ${a.watched} watched · ${a.favorites} ${a.favorites === 1 ? 'favourite' : 'favourites'}`}
          </T>
          {a.can_unlink && (
            <Button variant="ghost" onPress={() => unlink.mutate()} disabled={unlink.isPending}>
              Unlink
            </Button>
          )}
        </View>
      ) : (
        <View style={tw`mt-2 gap-3`}>
          <T style={tw`text-sm text-white/60`}>
            Sign in to Jellyfin once to link it. What you watch and favourite there then syncs automatically; iWantToWatch
            never changes anything in Jellyfin.
          </T>
          <Field label="Jellyfin username" autoComplete="off" value={username} onChangeText={setUsername} onSubmitEditing={submit} />
          <Field
            label="Jellyfin password"
            secureTextEntry
            autoComplete="off"
            value={password}
            onChangeText={setPassword}
            onSubmitEditing={submit}
          />
          {link.error && <ErrorText>{link.error.message}</ErrorText>}
          <Button style={tw`self-start`} onPress={submit} disabled={link.isPending || !username.trim()}>
            {link.isPending ? 'Checking…' : 'Link account'}
          </Button>
        </View>
      )}
    </View>
  )
}
