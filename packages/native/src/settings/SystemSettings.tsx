import type { Backups, components, ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ScrollView, TextInput, View } from 'react-native'
import { api, copyToClipboard, errorMessage, serverUrl } from '../api'
import { downloadAndShare } from '../files'
import { usePlatform } from '../platform'
import { tw } from '../tw'
import { Button, ErrorText, Select, T, Tap } from '../ui'
import { OnBadge, mono } from './SettingsLayout'

export function SystemSettings({ settings, subsection = 'logs' }: { settings: ServerSettings; subsection?: string }) {
  if (subsection === 'updates') {
    return <UpdatesSection settings={settings} />
  }
  if (subsection === 'profiling') {
    return <ProfilingSection enabled={settings.profiling_enabled ?? false} />
  }
  if (subsection === 'compaction') {
    return <DatabaseCompactionSection settings={settings} />
  }
  if (subsection === 'mcp') {
    return <McpSection enabled={settings.mcp_enabled} />
  }
  if (subsection === 'backups') {
    return <ServerBackups />
  }
  return <ServerLogsSection />
}

type LogLevel = 'ALL' | 'INFO' | 'WARNING' | 'ERROR'

const LEVEL_OPTIONS: { value: LogLevel; label: string }[] = [
  { value: 'ALL', label: 'All levels' },
  { value: 'INFO', label: 'Info & above' },
  { value: 'WARNING', label: 'Warnings & errors' },
  { value: 'ERROR', label: 'Errors only' },
]

const tabular = { fontVariant: ['tabular-nums' as const] }
const smallGhost = tw`border border-white/10 px-2.5 py-1`

function ServerLogsSection() {
  const queryClient = useQueryClient()
  const [level, setLevel] = useState<LogLevel>('ALL')
  const [search, setSearch] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const logs = useQuery({
    queryKey: ['server-logs', level, search],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/settings/logs', {
        params: {
          query: {
            level,
            search: search.trim() || undefined,
            limit: 200,
          },
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    placeholderData: (previous) => previous,
  })

  const clear = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.DELETE('/api/v1/settings/logs')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['server-logs', level, search], data)
      queryClient.invalidateQueries({ queryKey: ['server-logs'] })
    },
  })

  const entries = logs.data?.entries ?? []
  const total = logs.data?.total ?? 0
  const error = logs.error ?? clear.error

  const copyLogs = () => {
    const text = entries.map((e) => `${e.timestamp} [${e.level}] ${e.logger}: ${e.message}`).join('\n')
    void copyToClipboard(text).then((ok) => {
      if (ok) setCopied(true)
    })
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
        <View style={tw`flex-row items-center gap-2.5`}>
          <T accessibilityRole="header" style={tw`font-semibold text-white`}>
            Server logs
          </T>
          <View style={tw`rounded-full bg-white/10 px-2.5 py-0.5`}>
            <T style={[tw`text-xs text-white/70`, tabular]}>
              {total} {total === 1 ? 'entry' : 'entries'}
            </T>
          </View>
        </View>
        <View style={tw`flex-row flex-wrap items-center gap-2`}>
          {entries.length > 0 && (
            <>
              <Button variant="ghost" style={smallGhost} textStyle={tw`text-xs`} onPress={copyLogs}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
              <Button variant="ghost" style={smallGhost} textStyle={tw`text-xs`} onPress={() => clear.mutate()} disabled={clear.isPending}>
                Clear
              </Button>
            </>
          )}
          <Button variant="ghost" style={smallGhost} textStyle={tw`text-xs`} onPress={() => void logs.refetch()} disabled={logs.isFetching}>
            {logs.isFetching ? 'Refreshing…' : 'Refresh'}
          </Button>
        </View>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Recent container and application logs (newest first, up to 500 entries kept in memory). Filter by severity or search
        by module and message.
      </T>
      <View style={tw`mt-4 flex-row flex-wrap items-center gap-2.5`}>
        <Select label="Log severity filter" value={level} options={LEVEL_OPTIONS} onChange={setLevel} style={tw`py-1.5`} />
        <TextInput
          accessibilityLabel="Search server logs"
          placeholder="Filter by message or logger (e.g. jellyfin, feed, PROFILE)…"
          placeholderTextColor="rgba(255,255,255,0.35)"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          value={search}
          onChangeText={setSearch}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          style={[
            tw`min-w-[220px] flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-1.5 text-sm text-white`,
            searchFocused && tw`border-accent`,
          ]}
        />
      </View>
      {error && <ErrorText style={tw`mt-3`}>{error.message}</ErrorText>}
      {entries.length === 0 ? (
        <T style={tw`mt-4 text-sm text-white/50`}>No matching log entries.</T>
      ) : (
        <ScrollView style={tw`mt-4 max-h-96 rounded-lg border border-white/10 bg-black/40`} contentContainerStyle={tw`p-3`} nestedScrollEnabled>
          {entries.map((entry, i) => {
            const badge =
              entry.level === 'ERROR' || entry.level === 'CRITICAL'
                ? [tw`bg-red-500/20`, tw`text-red-300`]
                : entry.level === 'WARNING'
                  ? [tw`bg-amber-500/20`, tw`text-amber-300`]
                  : [tw`bg-white/10`, tw`text-white/65`]
            const shortLogger = entry.logger.replace(/^iwanttowatch\./, '')
            return (
              <View
                key={entry.id}
                style={[
                  tw`flex-row flex-wrap items-baseline gap-x-2 gap-y-1`,
                  i > 0 && tw`border-t border-white/5 pt-1.5`,
                  i < entries.length - 1 && tw`pb-1.5`,
                ]}
              >
                <T style={[tw`shrink-0 text-xs text-white/40`, mono, tabular]}>
                  {new Date(entry.timestamp).toLocaleTimeString(undefined, {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </T>
                <View style={[tw`shrink-0 rounded px-1.5 py-0.5`, badge[0]]}>
                  <T style={[tw`text-[10px] font-semibold`, mono, badge[1]]}>{entry.level}</T>
                </View>
                <T style={[tw`shrink-0 text-xs text-white/45`, mono]}>{shortLogger}</T>
                <T selectable style={[tw`min-w-0 flex-1 text-xs text-white/85`, mono]}>
                  {entry.message}
                </T>
              </View>
            )
          })}
        </ScrollView>
      )}
    </View>
  )
}

function ProfilingSection({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient()
  const toggle = useMutation({
    mutationFn: async (next: boolean) => {
      const { data, error } = await api.PUT('/api/v1/settings/profiling', {
        body: { enabled: next },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
    },
  })

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Performance profiling
        </T>
        <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Log per-step timing breakdowns (<T style={[tw`text-sm text-white/80`, mono]}>PROFILE GET /api/v1/titles/…</T>) to
        server logs when opening movie details, so you can measure TMDb, IMDb, availability, taste scoring, and Radarr
        latency. Off by default for production.
      </T>
      <View style={tw`mt-4 flex-row gap-2`}>
        <Button variant={enabled ? 'ghost' : 'primary'} onPress={() => toggle.mutate(!enabled)} disabled={toggle.isPending}>
          {enabled ? 'Turn off' : 'Turn on'}
        </Button>
      </View>
      {toggle.error && <ErrorText style={tw`mt-3`}>{toggle.error.message}</ErrorText>}
    </View>
  )
}

function UpdatesSection({ settings }: { settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
  const enabled = settings.update_check_enabled ?? true
  const latestVersion = settings.latest_version
  const releaseUrl = settings.latest_release_url ?? 'https://github.com/sinoop/iwanttowatch/releases'
  const updateAvailable = Boolean(settings.update_available && latestVersion)

  const toggle = useMutation({
    mutationFn: async (next: boolean) => {
      const { data, error } = await api.PUT('/api/v1/settings/updates', {
        body: { enabled: next },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
    },
  })

  const checkNow = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/settings/updates/check')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
    },
  })

  const error = toggle.error ?? checkNow.error

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Update notifications
        </T>
        <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Periodically check GitHub Releases for newer versions of iWantToWatch and show an update notice next to the
        version in the sidebar for everyone. Turn this off for offline or private setups.
      </T>
      <View style={tw`mt-4 gap-1.5`}>
        <View style={tw`flex-row flex-wrap items-center gap-2`}>
          <T style={tw`text-sm text-white/70`}>Installed version:</T>
          <T style={[tw`text-sm text-white`, mono]}>v{settings.version}</T>
          {enabled && updateAvailable && latestVersion && (
            <Tap
              accessibilityRole="link"
              onPress={() => void openUrl(releaseUrl)}
              style={tw`rounded-full bg-accent/15 px-2 py-0.5`}
            >
              <T style={tw`text-xs font-medium text-accent`}>v{latestVersion} available</T>
            </Tap>
          )}
          {enabled && !updateAvailable && latestVersion && (
            <View style={tw`rounded-full bg-emerald-500/15 px-2 py-0.5`}>
              <T style={tw`text-xs text-emerald-300`}>Up to date</T>
            </View>
          )}
        </View>
        {enabled && settings.update_checked_at && (
          <T style={tw`text-xs text-white/45`}>
            Last checked{' '}
            {new Date(settings.update_checked_at).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
            {!latestVersion ? ' (could not reach GitHub)' : ''}
          </T>
        )}
      </View>
      <View style={tw`mt-4 flex-row flex-wrap gap-2`}>
        <Button variant={enabled ? 'ghost' : 'primary'} onPress={() => toggle.mutate(!enabled)} disabled={toggle.isPending}>
          {enabled ? 'Turn off' : 'Turn on'}
        </Button>
        {enabled && (
          <Button
            variant="ghost"
            style={tw`border border-white/10`}
            onPress={() => checkNow.mutate()}
            disabled={checkNow.isPending}
          >
            {checkNow.isPending ? 'Checking…' : 'Check now'}
          </Button>
        )}
      </View>
      {error && <ErrorText style={tw`mt-3`}>{error.message}</ErrorText>}
    </View>
  )
}

function McpSection({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient()
  const [key, setKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const url = `${serverUrl()}/mcp`
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/settings/mcp')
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
      const { data, error } = await api.DELETE('/api/v1/settings/mcp')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      setKey(null)
      queryClient.setQueryData(['settings'], data)
    },
  })
  const config = key ? JSON.stringify({ iwanttowatch: { url, headers: { Authorization: `Bearer ${key}` } } }, null, 2) : ''
  const error = create.error ?? remove.error

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Debugging (MCP)
        </T>
        <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        A read-only MCP server at <T style={[tw`text-sm text-white/80`, mono]}>{url}</T> lets an AI assistant look into why a
        film is or isn’t in someone’s feed: feed builds, scores and reasons, availability, and the AI log. It shows everyone’s
        ratings, so keep the key private. It can’t change anything.
      </T>
      {key && (
        <View style={tw`mt-4`}>
          <T style={tw`text-sm text-white/80`}>Add this to your MCP client’s servers. The key is shown only now.</T>
          <ScrollView horizontal style={tw`mt-2 rounded-lg bg-black/40`} contentContainerStyle={tw`p-3`}>
            <T selectable style={[tw`text-xs text-white/80`, mono]}>
              {config}
            </T>
          </ScrollView>
          <Button
            variant="ghost"
            style={tw`mt-2 self-start border border-white/10 px-2 py-1`}
            textStyle={tw`text-xs`}
            onPress={() => {
              void copyToClipboard(config).then((ok) => {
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

function ServerBackups() {
  const queryClient = useQueryClient()
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const backups = useQuery({
    queryKey: ['backups'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/backups')
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/backups')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => queryClient.setQueryData<Backups>(['backups'], data),
  })
  const info = backups.data
  const error = backups.error ?? create.error

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Server backups
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        A copy of the whole database, with everyone’s ratings and settings, is saved every day and before each upgrade
        {info ? `; the newest ${info.keep} are kept in ` : '.'}
        {info && <T style={[tw`text-sm text-white/80`, mono]}>{info.folder}</T>}
        {info && '.'} To keep them on another disk, mount it there or set{' '}
        <T style={[tw`text-sm text-white/80`, mono]}>IWANTTOWATCH_BACKUP_DIR</T>. To restore, stop iWantToWatch and put a copy
        in place of <T style={[tw`text-sm text-white/80`, mono]}>iwanttowatch.db</T>.
      </T>
      {info && info.backups.length > 0 && (
        <View style={tw`mt-4`}>
          {info.backups.map((b, i) => (
            <View key={b.name} style={[tw`flex-row items-center justify-between gap-3 py-2`, i > 0 && tw`border-t border-white/5`]}>
              <T style={tw`shrink text-sm text-white`}>
                {new Date(b.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                {b.name.includes('before-upgrade') && <T style={tw`text-xs text-white/45`}>{'  '}before upgrade</T>}
              </T>
              <View style={tw`flex-row items-center gap-3`}>
                <T style={tw`text-xs text-white/45`}>{formatSize(b.size)}</T>
                <Tap
                  accessibilityRole="link"
                  onPress={() => {
                    setDownloadError(null)
                    downloadAndShare(`/api/v1/backups/${b.name}`, b.name).catch((e: Error) => setDownloadError(e.message))
                  }}
                  style={tw`rounded`}
                >
                  <T style={tw`text-sm text-accent`}>Download</T>
                </Tap>
              </View>
            </View>
          ))}
        </View>
      )}
      {info && info.backups.length === 0 && <T style={tw`mt-4 text-sm text-white/50`}>No backups yet.</T>}
      <Button style={tw`mt-4 self-start`} onPress={() => create.mutate()} disabled={create.isPending}>
        {create.isPending ? 'Backing up…' : 'Back up now'}
      </Button>
      {error && <ErrorText style={tw`mt-3`}>{error.message}</ErrorText>}
      {downloadError && <ErrorText style={tw`mt-3`}>{downloadError}</ErrorText>}
    </View>
  )
}

function formatSize(bytes: number) {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} kB`
}

const RETENTION_OPTIONS = [
  { value: 7, label: 'Keep 7 days' },
  { value: 14, label: 'Keep 14 days' },
  { value: 30, label: 'Keep 30 days (default)' },
  { value: 90, label: 'Keep 90 days' },
]

function DatabaseCompactionSection({ settings }: { settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const enabled = settings.db_compact_enabled ?? false
  const days = settings.db_compact_days ?? 30
  const [lastResult, setLastResult] = useState<components['schemas']['CompactionResultOut'] | null>(null)

  const update = useMutation({
    mutationFn: async (body: { enabled?: boolean; retention_days?: number }) => {
      const { data, error } = await api.PUT('/api/v1/settings/compaction', { body })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
    },
  })

  const runNow = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/settings/compaction/run')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      setLastResult(data)
      queryClient.invalidateQueries({ queryKey: ['settings'] })
    },
  })

  const error = update.error ?? runNow.error

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <View style={tw`shrink flex-row items-center gap-3`}>
          <T accessibilityRole="header" style={tw`font-semibold text-white`}>
            Database compaction
          </T>
          {(settings.db_size_bytes ?? 0) > 0 && (
            <View style={tw`rounded-full bg-white/10 px-2.5 py-0.5`}>
              <T style={tw`text-xs text-white/70`}>{formatSize(settings.db_size_bytes ?? 0)}</T>
            </View>
          )}
        </View>
        <OnBadge on={enabled}>{enabled ? 'Auto daily' : 'Manual only'}</OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Prunes unreferenced cached movie metadata, stale availability rows, and expired API cache entries older than the
        retention window, then runs SQLite <T style={[tw`text-sm text-white/80`, mono]}>VACUUM</T> to reclaim disk space.
        Movies in any user’s ratings, library, shortlist, or active feeds are never removed.
      </T>
      <View style={tw`mt-4 flex-row flex-wrap items-center gap-3`}>
        <Select
          label="Retention window"
          value={days}
          options={RETENTION_OPTIONS}
          onChange={(retention_days) => update.mutate({ retention_days })}
          disabled={update.isPending}
          style={tw`py-1.5`}
        />
        <Button variant={enabled ? 'ghost' : 'primary'} onPress={() => update.mutate({ enabled: !enabled })} disabled={update.isPending}>
          {enabled ? 'Turn off auto-compact' : 'Turn on auto-compact'}
        </Button>
        <Button variant="ghost" onPress={() => runNow.mutate()} disabled={runNow.isPending}>
          {runNow.isPending ? 'Compacting…' : 'Compact now'}
        </Button>
      </View>
      {settings.db_compact_last_at && (
        <T style={tw`mt-3 text-xs text-white/45`}>
          Last compacted{' '}
          {new Date(settings.db_compact_last_at).toLocaleString(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </T>
      )}
      {lastResult && (
        <T style={tw`mt-2 text-xs text-emerald-300`}>
          Removed {lastResult.titles_removed} titles, {lastResult.availability_removed} availability rows,{' '}
          {lastResult.cache_removed} expired cache entries ({formatSize(lastResult.size_before)} →{' '}
          {formatSize(lastResult.size_after)}).
        </T>
      )}
      {error && <ErrorText style={tw`mt-3`}>{error.message}</ErrorText>}
    </View>
  )
}
