import type { Me, ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api, copyToClipboard, errorMessage } from '../api'
import { JellyfinServer } from '../JellyfinSettings'
import { RadarrServer } from '../RadarrSettings'
import { SonarrServer } from '../SonarrSettings'
import { Button, ErrorText, Field } from '../ui'
import { AcquisitionRadarSettings } from './AcquisitionRadarSettings'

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
      <div className="space-y-6">
        <RadarrServer settings={settings} />
        <SonarrServer settings={settings} />
        <AcquisitionRadarSettings embedded />
      </div>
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
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }
  const configured = settings.watchmode_configured

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold text-white">Watchmode</h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs ${
            configured ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
          }`}
        >
          {configured ? 'Connected' : 'Optional'}
        </span>
      </div>
      <p className="mt-2 text-sm text-white/60">
        Optional. Gives the <strong>Recently added</strong> filter exact streaming drop dates for
        both brand-new releases and licensed catalog titles (movies &amp; series) on your
        subscriptions. When not configured, iWantToWatch automatically falls back to TMDb recent
        releases plus local catalog-change tracking. Get a free API key at{' '}
        <a
          className="text-accent underline-offset-2 hover:underline"
          href="https://api.watchmode.com/requestApiKey"
          target="_blank"
          rel="noreferrer"
        >
          api.watchmode.com/requestApiKey
        </a>
        .
      </p>
      {me.is_admin ? (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <Field
            label={configured ? 'Replace API key' : 'API key'}
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            required
            minLength={8}
          />
          {(save.error || remove.error) && (
            <ErrorText>{(save.error ?? remove.error)?.message}</ErrorText>
          )}
          {save.isSuccess && <p className="text-sm text-emerald-300">Key checked and saved.</p>}
          {remove.isSuccess && (
            <p className="text-sm text-white/60">
              Watchmode disconnected. Falling back to TMDb + local catalog tracking.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={save.isPending || remove.isPending}>
              {save.isPending ? 'Checking…' : 'Check and save'}
            </Button>
            {configured && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => remove.mutate()}
                disabled={remove.isPending || save.isPending}
              >
                {remove.isPending ? 'Removing…' : 'Disconnect'}
              </Button>
            )}
          </div>
        </form>
      ) : (
        <p className="mt-4 text-sm text-white/50">Only an admin can change this.</p>
      )}
    </section>
  )
}

function TmdbSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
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
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }
  const configured = settings.tmdb_configured

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold text-white">TMDb</h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs ${
            configured ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
          }`}
        >
          {configured ? 'Connected' : 'Not connected'}
        </span>
      </div>
      <p className="mt-2 text-sm text-white/60">
        iWantToWatch uses The Movie Database for movie details and to match your imported ratings.
        Create a free account, then copy the API key or the API Read Access Token from{' '}
        <a
          className="text-accent underline-offset-2 hover:underline"
          href="https://www.themoviedb.org/settings/api"
          target="_blank"
          rel="noreferrer"
        >
          themoviedb.org/settings/api
        </a>
        .
      </p>
      {me.is_admin ? (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <Field
            label={configured ? 'Replace API key' : 'API key'}
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            required
            minLength={16}
          />
          {save.error && <ErrorText>{save.error.message}</ErrorText>}
          {save.isSuccess && <p className="text-sm text-emerald-300">Key checked and saved.</p>}
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Checking…' : 'Check and save'}
          </Button>
        </form>
      ) : (
        <p className="mt-4 text-sm text-white/50">Only an admin can change this.</p>
      )}
    </section>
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
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold text-white">IMDb ratings</h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs ${
            imdb.enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
          }`}
        >
          {imdb.enabled ? 'On' : 'Off'}
        </span>
      </div>
      <p className="mt-2 text-sm text-white/60">
        Judge how good films are by IMDb’s ratings, which have far more votes than TMDb’s, and show them on cards. The
        server downloads IMDb’s free ratings file once a day. IMDb allows this for personal, non-commercial use only.
      </p>
      {imdb.enabled && (
        <p className="mt-2 text-sm text-white/60">
          {imdb.updated_at
            ? `${imdb.rated_films.toLocaleString()} films rated · downloaded ${new Date(imdb.updated_at).toLocaleString()}`
            : 'Downloading with the next feed update…'}
        </p>
      )}
      {imdb.error && <p className="mt-2 text-sm text-amber-300">{imdb.error}</p>}
      {me.is_admin ? (
        <div className="mt-4">
          <Button
            variant={imdb.enabled ? 'ghost' : 'primary'}
            className={imdb.enabled ? 'border border-white/10' : ''}
            onClick={() => save.mutate(!imdb.enabled)}
            disabled={save.isPending}
          >
            {imdb.enabled ? 'Stop using IMDb ratings' : 'Use IMDb ratings'}
          </Button>
          {save.error && (
            <div className="mt-3">
              <ErrorText>{save.error.message}</ErrorText>
            </div>
          )}
        </div>
      ) : (
        <p className="mt-4 text-sm text-white/50">Only an admin can change this.</p>
      )}
    </section>
  )
}

/** The key the Home Assistant integration (ha-iwanttowatch) signs in with. */
function HomeAssistantSection({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient()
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

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold text-white">Home Assistant</h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs ${
            enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
          }`}
        >
          {enabled ? 'On' : 'Off'}
        </span>
      </div>
      <p className="mt-2 text-sm text-white/60">
        The{' '}
        <a
          href="https://github.com/sinoop/ha-iwanttowatch"
          target="_blank"
          rel="noreferrer"
          className="text-accent underline-offset-2 hover:underline"
        >
          Home Assistant integration
        </a>{' '}
        signs in with this key. It acts for the member you name in Home Assistant, or for the
        admin: it can rate films, change shortlists, request Radarr downloads, and ask the AI. Keep
        it private, and replace it if it leaks.
      </p>
      {key && (
        <div className="mt-4">
          <p className="text-sm text-white/80">Paste this key into Home Assistant. It’s shown only now.</p>
          <pre className="mt-2 overflow-x-auto rounded-lg bg-black/40 p-3 text-xs text-white/80">{key}</pre>
          <Button
            variant="ghost"
            className="mt-2 border border-white/10 px-2 py-1 text-xs"
            onClick={() => {
              void copyToClipboard(key).then((ok) => {
                if (ok) setCopied(true)
              })
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <Button onClick={() => create.mutate()} disabled={create.isPending}>
          {enabled ? 'Replace key' : 'Create key'}
        </Button>
        {enabled && (
          <Button variant="ghost" onClick={() => remove.mutate()} disabled={remove.isPending}>
            Turn off
          </Button>
        )}
      </div>
      {(create.error ?? remove.error) && (
        <div className="mt-3">
          <ErrorText>{(create.error ?? remove.error)!.message}</ErrorText>
        </div>
      )}
    </section>
  )
}
