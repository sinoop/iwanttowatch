import type { ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api, errorMessage } from './api'
import { Button, ErrorText, Field } from './ui'

export function SonarrServer({ settings }: { settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const sonarr = settings.sonarr
  const [url, setUrl] = useState(sonarr?.url ?? '')
  const [apiKey, setApiKey] = useState('')
  const [qualityProfileId, setQualityProfileId] = useState<number | null>(sonarr?.quality_profile_id ?? null)
  const [rootFolderPath, setRootFolderPath] = useState(sonarr?.root_folder_path ?? '')
  const [autoSync, setAutoSync] = useState(sonarr?.auto_sync_shortlist ?? false)
  const [saved, setSaved] = useState(false)

  const options = useQuery({
    queryKey: ['sonarr-options'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/settings/sonarr/options')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: Boolean(sonarr?.configured),
    staleTime: 60_000,
  })

  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/settings/sonarr', {
        body: {
          url: url.trim(),
          api_key: apiKey.trim() || null,
          quality_profile_id: qualityProfileId,
          root_folder_path: rootFolderPath.trim() || null,
          language_root_folders: sonarr?.language_root_folders ?? {},
          auto_sync_shortlist: autoSync,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      queryClient.invalidateQueries({ queryKey: ['sonarr-options'] })
      setApiKey('')
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    },
  })

  const disconnect = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.DELETE('/api/v1/settings/sonarr')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      setUrl('')
      setApiKey('')
      setQualityProfileId(null)
      setRootFolderPath('')
      setAutoSync(false)
    },
  })

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!url.trim()) return
    save.mutate()
  }

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">Sonarr (Web Series)</h2>
          <p className="mt-0.5 text-sm text-white/55">
            Send unstreamable web series and docuseries directly to Sonarr for whole-series monitoring.
          </p>
        </div>
        {sonarr?.configured && (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            Connected
          </span>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Sonarr URL"
            placeholder="http://sonarr:8989"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
          <Field
            label={sonarr?.configured ? 'API key (leave blank to keep current)' : 'API key'}
            type="password"
            placeholder={sonarr?.configured ? '••••••••••••••••' : 'Sonarr v3 API key'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            required={!sonarr?.configured}
          />
        </div>

        {sonarr?.configured && options.data && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-white/60">Default quality profile</label>
              <select
                value={qualityProfileId ?? ''}
                onChange={(e) => setQualityProfileId(e.target.value ? Number(e.target.value) : null)}
                className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white/90 outline-none focus:border-accent"
              >
                <option value="">Select profile…</option>
                {options.data.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-white/60">Default root folder</label>
              <select
                value={rootFolderPath}
                onChange={(e) => setRootFolderPath(e.target.value)}
                className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white/90 outline-none focus:border-accent"
              >
                <option value="">Select folder…</option>
                {options.data.root_folders.map((f) => (
                  <option key={f.id} value={f.path}>
                    {f.path}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <label className="flex cursor-pointer items-center gap-2.5 text-sm text-white/80">
          <input
            type="checkbox"
            checked={autoSync}
            onChange={(e) => setAutoSync(e.target.checked)}
            className="size-4 rounded border-white/20 bg-black/40 accent-accent"
          />
          <span>Auto-request shortlisted web series in Sonarr</span>
        </label>

        {save.error && <ErrorText>{save.error.message}</ErrorText>}
        {disconnect.error && <ErrorText>{disconnect.error.message}</ErrorText>}

        <div className="flex flex-wrap items-center gap-2.5">
          <Button type="submit" disabled={save.isPending || !url.trim()}>
            {save.isPending ? 'Testing & saving…' : sonarr?.configured ? 'Save Sonarr settings' : 'Connect Sonarr'}
          </Button>
          {sonarr?.configured && (
            <Button
              type="button"
              variant="ghost"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              {disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}
            </Button>
          )}
          {saved && <span className="text-xs text-emerald-400">Saved</span>}
        </div>
      </form>
    </section>
  )
}
