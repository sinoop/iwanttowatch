import type { ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, errorMessage } from './api'
import { tw } from './tw'
import { Button, ErrorText, Field, Select, T, Tap } from './ui'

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

  return (
    <View style={tw`gap-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5`}>
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
        <View style={tw`flex-1`}>
          <T style={tw`text-base font-semibold text-white`}>Sonarr (Web Series)</T>
          <T style={tw`mt-0.5 text-sm text-white/55`}>
            Send unstreamable web series and docuseries directly to Sonarr for whole-series monitoring.
          </T>
        </View>
        {sonarr?.configured && (
          <View style={tw`rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5`}>
            <T style={tw`text-xs font-medium text-emerald-300`}>Connected</T>
          </View>
        )}
      </View>

      <Field
        label="Sonarr URL"
        placeholder="http://sonarr:8989"
        value={url}
        onChangeText={setUrl}
      />
      <Field
        label={sonarr?.configured ? 'API key (leave blank to keep current)' : 'API key'}
        secureTextEntry
        placeholder={sonarr?.configured ? '••••••••••••••••' : 'Sonarr v3 API key'}
        value={apiKey}
        onChangeText={setApiKey}
      />

      {sonarr?.configured && options.data && (
        <View style={tw`gap-3`}>
          <View>
            <T style={tw`mb-1 text-xs font-medium text-white/60`}>Default quality profile</T>
            <Select
              value={qualityProfileId != null ? String(qualityProfileId) : ''}
              onChange={(v) => setQualityProfileId(v ? Number(v) : null)}
              label="Quality profile"
              options={[
                { value: '', label: 'Select profile…' },
                ...options.data.profiles.map((p) => ({ value: String(p.id), label: p.name })),
              ]}
            />
          </View>
          <View>
            <T style={tw`mb-1 text-xs font-medium text-white/60`}>Default root folder</T>
            <Select
              value={rootFolderPath}
              onChange={setRootFolderPath}
              label="Root folder"
              options={[
                { value: '', label: 'Select folder…' },
                ...options.data.root_folders.map((f) => ({ value: f.path, label: f.path })),
              ]}
            />
          </View>
        </View>
      )}

      <Tap
        onPress={() => setAutoSync((v) => !v)}
        style={tw`flex-row items-center gap-2.5 py-1`}
      >
        <View
          style={tw.style(
            'size-4 items-center justify-center rounded border',
            autoSync ? 'border-accent bg-accent' : 'border-white/30 bg-black/40',
          )}
        >
          {autoSync && <T style={tw`text-[10px] font-bold text-black`}>✓</T>}
        </View>
        <T style={tw`text-sm text-white/80`}>Auto-request shortlisted web series in Sonarr</T>
      </Tap>

      {save.error && <ErrorText>{save.error.message}</ErrorText>}
      {disconnect.error && <ErrorText>{disconnect.error.message}</ErrorText>}

      <View style={tw`flex-row flex-wrap items-center gap-2.5`}>
        <Button onPress={() => save.mutate()} disabled={save.isPending || !url.trim()}>
          {save.isPending ? 'Testing & saving…' : sonarr?.configured ? 'Save Sonarr settings' : 'Connect Sonarr'}
        </Button>
        {sonarr?.configured && (
          <Button variant="ghost" disabled={disconnect.isPending} onPress={() => disconnect.mutate()}>
            {disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        )}
        {saved && <T style={tw`text-xs text-emerald-400`}>Saved</T>}
      </View>
    </View>
  )
}
