import type { Me, ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, copyToClipboard, errorMessage } from '../api'
import { JellyfinServer } from '../JellyfinSettings'
import { usePlatform } from '../platform'
import { RadarrServer } from '../RadarrSettings'
import { SonarrServer } from '../SonarrSettings'
import { tw } from '../tw'
import { Button, ErrorText, Field, T } from '../ui'
import { AcquisitionRadarSettings } from './AcquisitionRadarSettings'
import { OnBadge, mono } from './SettingsLayout'

export function IntegrationsSettings({
  me,
  settings,
  subsection = 'tmdb',
}: {
  me: Me
  settings: ServerSettings
  subsection?: string
}) {
  if (subsection === 'jellyfin') {
    return <JellyfinServer settings={settings} />
  }
  if (subsection === 'watchmode') {
    return <WatchmodeSection me={me} settings={settings} />
  }
  if (subsection === 'radarr') {
    return (
      <View style={tw`gap-6`}>
        <RadarrServer settings={settings} />
        <SonarrServer settings={settings} />
        <AcquisitionRadarSettings embedded />
      </View>
    )
  }
  if (subsection === 'imdb') {
    return <ImdbSection me={me} settings={settings} />
  }
  if (subsection === 'home-assistant') {
    return <HomeAssistantSection enabled={settings.home_assistant_enabled ?? false} />
  }
  return <TmdbSection me={me} settings={settings} />
}

function WatchmodeSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
  const [apiKey, setApiKey] = useState('')
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/settings/watchmode', {
        body: { api_key: apiKey },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['streaming', 'recently-added'] })
      setApiKey('')
    },
  })
  const remove = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.DELETE('/api/v1/settings/watchmode')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['streaming', 'recently-added'] })
    },
  })
  const valid = apiKey.length >= 8
  const submit = () => {
    if (valid && !save.isPending) save.mutate()
  }
  const configured = settings.watchmode_configured

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Watchmode
        </T>
        <OnBadge on={configured}>{configured ? 'Connected' : 'Optional'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Optional. Gives the Recently added filter exact streaming drop dates for both brand-new
        releases and licensed catalog titles (movies &amp; series) on your subscriptions. When not
        configured, iWantToWatch automatically falls back to TMDb recent releases plus local
        catalog-change tracking. Get a free API key at{' '}
        <T
          accessibilityRole="link"
          style={tw`text-sm text-accent`}
          onPress={() => void openUrl('https://api.watchmode.com/requestApiKey')}
        >
          api.watchmode.com/requestApiKey
        </T>
        .
      </T>
      {me.is_admin ? (
        <View style={tw`mt-4 gap-3`}>
          <Field
            label={configured ? 'Replace API key' : 'API key'}
            secureTextEntry
            autoComplete="off"
            value={apiKey}
            onChangeText={setApiKey}
            onSubmitEditing={submit}
          />
          {(save.error || remove.error) && (
            <ErrorText>{(save.error ?? remove.error)?.message}</ErrorText>
          )}
          {save.isSuccess && <T style={tw`text-sm text-emerald-300`}>Key checked and saved.</T>}
          {remove.isSuccess && (
            <T style={tw`text-sm text-white/60`}>
              Watchmode disconnected. Falling back to TMDb + local catalog tracking.
            </T>
          )}
          <View style={tw`flex-row flex-wrap items-center gap-3`}>
            <Button
              style={tw`self-start`}
              onPress={submit}
              disabled={save.isPending || remove.isPending || !valid}
            >
              {save.isPending ? 'Checking…' : 'Check and save'}
            </Button>
            {configured && (
              <Button
                variant="ghost"
                style={tw`self-start`}
                onPress={() => remove.mutate()}
                disabled={remove.isPending || save.isPending}
              >
                {remove.isPending ? 'Removing…' : 'Disconnect'}
              </Button>
            )}
          </View>
        </View>
      ) : (
        <T style={tw`mt-4 text-sm text-white/50`}>Only an admin can change this.</T>
      )}
    </View>
  )
}

function TmdbSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
  const [apiKey, setApiKey] = useState('')
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/settings/tmdb', { body: { api_key: apiKey } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      setApiKey('')
    },
  })
  const valid = apiKey.length >= 16
  const submit = () => {
    if (valid && !save.isPending) save.mutate()
  }
  const configured = settings.tmdb_configured

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          TMDb
        </T>
        <OnBadge on={configured}>{configured ? 'Connected' : 'Not connected'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        iWantToWatch uses The Movie Database for movie details and to match your imported ratings. Create a free account,
        then copy the API key or the API Read Access Token from{' '}
        <T
          accessibilityRole="link"
          style={tw`text-sm text-accent`}
          onPress={() => void openUrl('https://www.themoviedb.org/settings/api')}
        >
          themoviedb.org/settings/api
        </T>
        .
      </T>
      {me.is_admin ? (
        <View style={tw`mt-4 gap-3`}>
          <Field
            label={configured ? 'Replace API key' : 'API key'}
            secureTextEntry
            autoComplete="off"
            value={apiKey}
            onChangeText={setApiKey}
            onSubmitEditing={submit}
          />
          {save.error && <ErrorText>{save.error.message}</ErrorText>}
          {save.isSuccess && <T style={tw`text-sm text-emerald-300`}>Key checked and saved.</T>}
          <Button style={tw`self-start`} onPress={submit} disabled={save.isPending || !valid}>
            {save.isPending ? 'Checking…' : 'Check and save'}
          </Button>
        </View>
      ) : (
        <T style={tw`mt-4 text-sm text-white/50`}>Only an admin can change this.</T>
      )}
    </View>
  )
}

function ImdbSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const { imdb } = settings
  const save = useMutation({
    mutationFn: async (enabled: boolean) => {
      const { data, error } = await api.PUT('/api/v1/settings/imdb', { body: { enabled } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      for (const key of ['feed', 'together']) queryClient.invalidateQueries({ queryKey: [key] })
    },
  })

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          IMDb ratings
        </T>
        <OnBadge on={imdb.enabled}>{imdb.enabled ? 'On' : 'Off'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Judge how good films are by IMDb’s ratings, which have far more votes than TMDb’s, and show them on cards. The server
        downloads IMDb’s free ratings file once a day. IMDb allows this for personal, non-commercial use only.
      </T>
      {imdb.enabled && (
        <T style={tw`mt-2 text-sm text-white/60`}>
          {imdb.updated_at
            ? `${imdb.rated_films.toLocaleString()} films rated · downloaded ${new Date(imdb.updated_at).toLocaleString()}`
            : 'Downloading with the next feed update…'}
        </T>
      )}
      {imdb.error && <T style={tw`mt-2 text-sm text-amber-300`}>{imdb.error}</T>}
      {me.is_admin ? (
        <View style={tw`mt-4`}>
          <Button
            variant={imdb.enabled ? 'ghost' : 'primary'}
            style={[tw`self-start`, imdb.enabled && tw`border border-white/10`]}
            onPress={() => save.mutate(!imdb.enabled)}
            disabled={save.isPending}
          >
            {imdb.enabled ? 'Stop using IMDb ratings' : 'Use IMDb ratings'}
          </Button>
          {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
        </View>
      ) : (
        <T style={tw`mt-4 text-sm text-white/50`}>Only an admin can change this.</T>
      )}
    </View>
  )
}

/** The key the Home Assistant integration (ha-iwanttowatch) signs in with. */
function HomeAssistantSection({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
  const [key, setKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/settings/home-assistant')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      setKey(data.key)
      setCopied(false)
      queryClient.invalidateQueries({ queryKey: ['settings'] })
    },
  })
  const remove = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.DELETE('/api/v1/settings/home-assistant')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      setKey(null)
      queryClient.setQueryData(['settings'], data)
    },
  })
  const error = create.error ?? remove.error

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Home Assistant
        </T>
        <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        The{' '}
        <T
          accessibilityRole="link"
          style={tw`text-sm text-accent`}
          onPress={() => void openUrl('https://github.com/sinoop/ha-iwanttowatch')}
        >
          Home Assistant integration
        </T>{' '}
        signs in with this key. It acts for the member you name in Home Assistant, or for the admin: it can rate films,
        change shortlists, request Radarr downloads, and ask the AI. Keep it private, and replace it if it leaks.
      </T>
      {key && (
        <View style={tw`mt-4`}>
          <T style={tw`text-sm text-white/80`}>Paste this key into Home Assistant. It’s shown only now.</T>
          <View style={tw`mt-2 rounded-lg bg-black/40 p-3`}>
            <T selectable style={[tw`text-xs text-white/80`, mono]}>
              {key}
            </T>
          </View>
          <Button
            variant="ghost"
            style={tw`mt-2 self-start border border-white/10 px-2 py-1`}
            textStyle={tw`text-xs`}
            onPress={() => {
              void copyToClipboard(key).then((ok) => {
                if (ok) setCopied(true)
              })
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </View>
      )}
      <View style={tw`mt-4 flex-row gap-2`}>
        <Button onPress={() => create.mutate()} disabled={create.isPending}>
          {enabled ? 'Replace key' : 'Create key'}
        </Button>
        {enabled && (
          <Button variant="ghost" onPress={() => remove.mutate()} disabled={remove.isPending}>
            Turn off
          </Button>
        )}
      </View>
      {error && <ErrorText style={tw`mt-3`}>{error.message}</ErrorText>}
    </View>
  )
}
