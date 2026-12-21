import type { ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, errorMessage, useRadarrBatchSync, useRadarrShortlist } from './api'
import { OnBadge as Badge } from './settings/SettingsLayout'
import { tw } from './tw'
import { Button, Checkbox, ErrorText, Field, Select, T, Tap } from './ui'

const COMMON_LANGUAGES: { code: string; name: string }[] = [
  { code: 'ml', name: 'Malayalam' },
  { code: 'ta', name: 'Tamil' },
  { code: 'hi', name: 'Hindi' },
  { code: 'te', name: 'Telugu' },
  { code: 'kn', name: 'Kannada' },
  { code: 'en', name: 'English' },
  { code: 'ko', name: 'Korean' },
  { code: 'ja', name: 'Japanese' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'zh', name: 'Chinese' },
  { code: 'bn', name: 'Bengali' },
  { code: 'mr', name: 'Marathi' },
]

const MIN_AVAILABILITY = [
  { value: 'announced', label: 'Announced' },
  { value: 'inCinemas', label: 'In Cinemas' },
  { value: 'released', label: 'Released' },
]

function languageLabel(code: string): string {
  const found = COMMON_LANGUAGES.find((l) => l.code === code.toLowerCase())
  return found ? `${found.name} (${code})` : code.toUpperCase()
}

/** Admin settings for connecting to a Radarr instance. */
export function RadarrServer({ settings }: { settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const radarr = settings.radarr
  const connected = radarr.configured && radarr.url !== null
  const [url, setUrl] = useState(radarr.url ?? '')
  const [apiKey, setApiKey] = useState('')
  const [qualityProfileId, setQualityProfileId] = useState<number | undefined>(radarr.quality_profile_id ?? undefined)
  const [rootFolderPath, setRootFolderPath] = useState<string>(radarr.root_folder_path ?? '')
  const [minAvailability, setMinAvailability] = useState<string>(radarr.minimum_availability ?? 'announced')
  const [languageFolders, setLanguageFolders] = useState<Record<string, string>>(radarr.language_root_folders ?? {})
  const [autoSyncShortlist, setAutoSyncShortlist] = useState<boolean>(radarr.auto_sync_shortlist ?? false)

  const shortlistQuery = useRadarrShortlist('all', connected)
  const batchSync = useRadarrBatchSync()

  const [newLang, setNewLang] = useState('ml')
  const [newFolder, setNewFolder] = useState('')

  const onSaved = (data: ServerSettings | undefined) => {
    queryClient.setQueryData(['settings'], data)
    if (data?.radarr.language_root_folders) {
      setLanguageFolders(data.radarr.language_root_folders)
    }
    if (data?.radarr.auto_sync_shortlist !== undefined) {
      setAutoSyncShortlist(data.radarr.auto_sync_shortlist)
    }
  }

  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/settings/radarr', {
        body: {
          url,
          api_key: apiKey || null,
          quality_profile_id: qualityProfileId ?? null,
          root_folder_path: rootFolderPath || null,
          minimum_availability: minAvailability,
          language_root_folders: languageFolders,
          auto_sync_shortlist: autoSyncShortlist,
        },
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
    mutationFn: async () => (await api.DELETE('/api/v1/settings/radarr')).data,
    onSuccess: (data) => {
      onSaved(data)
      setUrl('')
      setQualityProfileId(undefined)
      setRootFolderPath('')
      setLanguageFolders({})
      setAutoSyncShortlist(false)
      save.reset()
    },
  })

  const canSubmit = !save.isPending && url.trim() !== '' && (connected || apiKey !== '')
  const submit = () => {
    if (canSubmit) save.mutate()
  }

  const addLanguageMapping = () => {
    const folder = newFolder || radarr.root_folders?.[0]?.path
    if (newLang && folder) {
      setLanguageFolders((prev) => ({ ...prev, [newLang.toLowerCase()]: folder }))
    }
  }

  const removeLanguageMapping = (lang: string) => {
    setLanguageFolders((prev) => {
      const copy = { ...prev }
      delete copy[lang]
      return copy
    })
  }

  const autoDetectMappings = () => {
    if (!radarr.root_folders) return
    const updated = { ...languageFolders }
    for (const folder of radarr.root_folders) {
      const pathLower = folder.path.toLowerCase()
      for (const lang of COMMON_LANGUAGES) {
        if (pathLower.includes(lang.name.toLowerCase()) || pathLower.includes(`/${lang.code}`)) {
          updated[lang.code] = folder.path
        }
      }
    }
    setLanguageFolders(updated)
  }

  const folderOptions = (radarr.root_folders ?? []).map((f) => ({ value: f.path, label: f.path }))
  const shortlist = shortlistQuery.data

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold`}>
          Radarr
        </T>
        <Badge on={connected}>{connected ? 'Connected' : 'Not connected'}</Badge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Connects to Radarr to check download status and queue unstreamable movie recommendations directly to your home media
        server. Create an API key in Radarr under Settings → General → Security.
      </T>
      <View style={tw`mt-4 gap-4`}>
        <Field
          label="Server URL"
          placeholder="http://192.168.1.10:7878"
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

        {connected && (
          <>
            {radarr.profiles && radarr.profiles.length > 0 && (
              <View>
                <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Quality profile</T>
                <Select
                  label="Quality profile"
                  value={qualityProfileId ?? radarr.profiles[0]?.id}
                  options={radarr.profiles.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={setQualityProfileId}
                />
              </View>
            )}

            {radarr.root_folders && radarr.root_folders.length > 0 && (
              <View>
                <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Default root folder</T>
                <Select
                  label="Default root folder"
                  value={rootFolderPath || radarr.root_folders[0]?.path || ''}
                  options={folderOptions}
                  onChange={setRootFolderPath}
                />
                <T style={tw`mt-1 text-xs text-white/45`}>Fallback storage folder when no language-specific root folder matches.</T>
              </View>
            )}

            {/* Language-specific root folders */}
            {radarr.root_folders && radarr.root_folders.length > 1 && (
              <View style={tw`rounded-lg border border-white/10 bg-white/2 p-3`}>
                <View style={tw`flex-row items-center justify-between gap-2`}>
                  <T style={tw`text-sm font-medium text-white/80`}>Language root folders</T>
                  <Tap onPress={autoDetectMappings} style={tw`rounded`}>
                    <T style={tw`text-xs text-accent`}>Auto-detect from folder names</T>
                  </Tap>
                </View>
                <T style={tw`mt-1 text-xs text-white/50`}>
                  Routes downloads for specific languages to dedicated folders so your regional Jellyfin libraries stay
                  separated.
                </T>

                {Object.keys(languageFolders).length > 0 && (
                  <View style={tw`mt-3 gap-2`}>
                    {Object.entries(languageFolders).map(([code, folder]) => (
                      <View key={code} style={tw`flex-row items-center gap-2`}>
                        <T style={tw`w-32 shrink-0 text-sm font-medium text-white/85`}>{languageLabel(code)}</T>
                        <Select
                          label={`Root folder for ${languageLabel(code)}`}
                          value={folder}
                          options={folderOptions}
                          onChange={(value) => setLanguageFolders((prev) => ({ ...prev, [code]: value }))}
                          style={tw`flex-1 rounded border-white/10 bg-black/40 px-2 py-1`}
                          textStyle={tw`text-xs`}
                        />
                        <Tap
                          onPress={() => removeLanguageMapping(code)}
                          accessibilityLabel="Remove language mapping"
                          style={tw`rounded px-1`}
                        >
                          <T style={tw`text-sm text-white/40`}>✕</T>
                        </Tap>
                      </View>
                    ))}
                  </View>
                )}

                <View style={tw`mt-3 flex-row items-center gap-2 border-t border-white/10 pt-2`}>
                  <Select
                    label="Language"
                    value={newLang}
                    options={COMMON_LANGUAGES.map((l) => ({ value: l.code, label: `${l.name} (${l.code})` }))}
                    onChange={setNewLang}
                    style={tw`w-36 rounded border-white/10 bg-black/40 px-2 py-1`}
                    textStyle={tw`text-xs`}
                  />
                  <Select
                    label="Root folder"
                    value={newFolder || radarr.root_folders[0]?.path || ''}
                    options={folderOptions}
                    onChange={setNewFolder}
                    style={tw`flex-1 rounded border-white/10 bg-black/40 px-2 py-1`}
                    textStyle={tw`text-xs`}
                  />
                  <Button variant="ghost" style={tw`px-2 py-1`} textStyle={tw`text-xs`} onPress={addLanguageMapping}>
                    + Add
                  </Button>
                </View>
              </View>
            )}

            <View>
              <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Minimum availability</T>
              <Select label="Minimum availability" value={minAvailability} options={MIN_AVAILABILITY} onChange={setMinAvailability} />
            </View>

            {/* Shortlist sync & trigger */}
            <Checkbox
              checked={autoSyncShortlist}
              onChange={setAutoSyncShortlist}
              style={tw`items-start gap-3 rounded-lg border border-white/10 bg-white/2 p-3`}
              label={
                <View style={tw`shrink`}>
                  <T style={tw`text-sm font-medium text-white`}>Auto-request unstreamable shortlist</T>
                  <T style={tw`mt-0.5 text-xs text-white/50`}>
                    Automatically queue unstreamable films in Radarr as soon as they are added to a personal or group
                    shortlist.
                  </T>
                </View>
              }
            />

            {shortlist && shortlist.total_shortlisted > 0 && (
              <View style={tw`rounded-lg border border-white/10 bg-white/2 p-3`}>
                <View style={tw`flex-row items-center justify-between gap-2`}>
                  <T style={tw`text-xs font-medium text-white/80`}>Shortlist sync status</T>
                  <T style={tw`text-xs text-white/50`}>
                    {shortlist.unstreamable_count} unstreamable / {shortlist.total_shortlisted} total
                  </T>
                </View>
                <T style={tw`mt-1 text-xs text-white/50`}>
                  {shortlist.downloaded_count > 0 && `${shortlist.downloaded_count} downloaded • `}
                  {shortlist.downloading_count > 0 && `${shortlist.downloading_count} downloading • `}
                  {shortlist.to_request_count} pending request
                </T>
                {shortlist.to_request_count > 0 && (
                  <View style={tw`mt-2.5 flex-row`}>
                    <Button
                      variant="ghost"
                      style={tw`px-3 py-1`}
                      textStyle={tw`text-xs`}
                      disabled={batchSync.isPending}
                      onPress={() => batchSync.mutate({ scope: 'all' })}
                    >
                      {batchSync.isPending ? 'Requesting…' : `Sync ${shortlist.to_request_count} unstreamable films now`}
                    </Button>
                  </View>
                )}
                {batchSync.data && (
                  <T style={tw`mt-2 text-xs text-emerald-400`}>✓ Queued {batchSync.data.requested_count} film(s) in Radarr</T>
                )}
                {batchSync.error && <ErrorText>{batchSync.error.message}</ErrorText>}
              </View>
            )}
          </>
        )}

        {radarr.error && <ErrorText>Radarr error: {radarr.error}</ErrorText>}
        {save.error && <ErrorText>{save.error.message}</ErrorText>}

        <View style={tw`flex-row flex-wrap gap-2`}>
          <Button onPress={submit} disabled={!canSubmit}>
            {save.isPending ? 'Checking…' : connected ? 'Check and save' : 'Connect'}
          </Button>
          {connected && (
            <Button variant="ghost" onPress={() => disconnect.mutate()} disabled={disconnect.isPending}>
              {disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}
            </Button>
          )}
        </View>
      </View>
    </View>
  )
}
