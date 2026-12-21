import type { AutoDownloadConfig, RadarItem, RadarRootFolder } from '@iwanttowatch/api-client'
import { useState, type ReactNode } from 'react'
import { TextInput, View, useWindowDimensions } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import {
  errorMessage,
  formatReleaseDate,
  useRadarAutoDownload,
  useRadarMissing,
  useRadarQueue,
  useRunRadarAutoDownload,
  useServerSettings,
  useUpdateRadarAutoDownload,
} from '../api'
import { useNavigate } from '../nav'
import { usePlatform } from '../platform'
import TitleDialog, { Chips, DownloadIcon, ImdbBadge, MatchBadge } from '../TitleDialog'
import { colors, tw } from '../tw'
import { Button, Checkbox, ErrorText, Grid, Poster, Select, T, Tap } from '../ui'
import { mono } from './SettingsLayout'

export function RadarIcon({ size = 16, color = colors.ink }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M19.07 4.93a10 10 0 0 0-14.14 0" />
      <Path d="M16.24 7.76a6 6 0 0 0-8.49 0" />
      <Circle cx="12" cy="12" r="2" />
      <Path d="m13.41 10.59 5.66-5.66" />
    </Svg>
  )
}

const PANEL = { backgroundColor: 'rgba(18,22,31,0.8)' }

function DiskSpaceSummary({ rootFolders, minFreeGb }: { rootFolders: RadarRootFolder[]; minFreeGb: number }) {
  const wide = useWindowDimensions().width >= 640
  if (rootFolders.length === 0) return null

  const minBytes = minFreeGb * 1024 * 1024 * 1024
  const formattedValues = new Set(rootFolders.map((f) => f.free_space_formatted ?? 'Unknown'))

  // When multiple root folders live on the same volume, avoid repeating the same GB badge 5 times.
  if (formattedValues.size === 1 && rootFolders.length > 1) {
    const first = rootFolders[0]
    const isLow = minFreeGb > 0 && first.free_space_bytes != null && first.free_space_bytes < minBytes
    return (
      <View
        style={[
          tw`gap-1.5 rounded-xl border px-3.5 py-2.5`,
          wide && tw`flex-row items-center justify-between`,
          isLow ? tw`border-amber-500/35 bg-amber-500/10` : tw`border-white/10 bg-black/25`,
        ]}
      >
        <View style={tw`flex-row items-center gap-2`}>
          <T style={tw`text-xs font-medium text-white/60`}>Radarr Volume Free Space:</T>
          <T style={[tw`text-xs font-semibold`, isLow ? tw`text-amber-200` : tw`text-emerald-300`]}>
            {first.free_space_formatted ?? 'Unknown'} free
          </T>
          {isLow && (
            <T accessibilityLabel={`Below ${minFreeGb} GB minimum`} style={tw`text-xs`}>
              ⚠️
            </T>
          )}
        </View>
        <T numberOfLines={1} style={[tw`text-[11px] text-white/45`, wide && tw`shrink`]}>
          Shared across {rootFolders.length} root folders ({rootFolders.map((f) => f.path).join(', ')})
        </T>
      </View>
    )
  }

  return (
    <Grid cols={{ base: 1, sm: 2 }} gap={8}>
      {rootFolders.map((folder) => {
        const isLow = minFreeGb > 0 && folder.free_space_bytes != null && folder.free_space_bytes < minBytes
        return (
          <View
            key={folder.path}
            style={[
              tw`flex-row items-center justify-between gap-3 rounded-xl border px-3 py-2`,
              isLow ? tw`border-amber-500/35 bg-amber-500/10` : tw`border-white/10 bg-black/25`,
            ]}
          >
            <T numberOfLines={1} style={[tw`min-w-0 shrink text-[11px]`, mono, isLow ? tw`text-amber-200` : tw`text-white/80`]}>
              {folder.path}
            </T>
            <T style={[tw`shrink-0 text-xs font-semibold`, isLow ? tw`text-amber-200` : tw`text-emerald-300`]}>
              {folder.free_space_formatted ?? 'Unknown'} free{isLow ? ' ⚠️' : ''}
            </T>
          </View>
        )
      })}
    </Grid>
  )
}

function NumberControl({
  label,
  hint,
  unit,
  value,
  onChange,
}: {
  label: string
  hint: string
  unit: string
  value: number
  onChange: (value: number) => void
}) {
  const [focused, setFocused] = useState(false)
  return (
    <View style={[tw`rounded-xl border border-white/10 p-3.5`, PANEL]}>
      <View style={tw`flex-row items-center justify-between gap-2`}>
        <T style={tw`text-xs font-medium text-white/80`}>{label}</T>
        <T style={tw`text-[11px] text-white/45`}>{hint}</T>
      </View>
      <View style={tw`mt-2 flex-row items-center gap-2`}>
        <TextInput
          keyboardType="number-pad"
          accessibilityLabel={label}
          value={String(value)}
          onChangeText={(v) => onChange(Number(v.replace(/[^0-9]/g, '')))}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[
            tw`min-w-0 flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-sm font-semibold text-white`,
            focused && tw`border-accent`,
          ]}
        />
        <T style={tw`shrink-0 text-xs text-white/50`}>{unit}</T>
      </View>
    </View>
  )
}

const MIN_MATCH_OPTIONS = [
  { value: 65, label: '≥ 65% Match' },
  { value: 70, label: '≥ 70% Match' },
  { value: 75, label: '≥ 75% Match (Recommended)' },
  { value: 80, label: '≥ 80% Match' },
  { value: 85, label: '≥ 85% Match' },
  { value: 90, label: '≥ 90% Match' },
]

const SCOPE_OPTIONS: { value: 'user' | 'group'; label: string }[] = [
  { value: 'user', label: 'My Recommendations' },
  { value: 'group', label: 'Household Group' },
]

function StatCard({ label, value, box, labelStyle, valueStyle }: { label: string; value: ReactNode; box: object; labelStyle: object; valueStyle: object }) {
  return (
    <View style={[tw`rounded-xl border px-4 py-3`, box]}>
      <T style={[tw`text-[11px] font-medium tracking-wider uppercase`, labelStyle]}>{label}</T>
      <T style={[tw`mt-1 text-xl font-bold`, { fontVariant: ['tabular-nums'] }, valueStyle]}>{value}</T>
    </View>
  )
}

export function AcquisitionRadarSettings({ embedded = false }: { embedded?: boolean }) {
  const settings = useServerSettings()
  const navigate = useNavigate()
  const { openUrl } = usePlatform()
  const wide = useWindowDimensions().width >= 640
  const radarrConfigured = settings.data?.radarr.configured ?? false

  const [minMatchMissing, setMinMatchMissing] = useState<number>(75)
  const [scope, setScope] = useState<'user' | 'group'>('user')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)
  const [openedTitleId, setOpenedTitleId] = useState<number | null>(null)

  const missingQuery = useRadarMissing(minMatchMissing, scope, true)
  const queueMutation = useRadarQueue()

  const autoDownloadQuery = useRadarAutoDownload(true)
  const updateAutoDownload = useUpdateRadarAutoDownload()
  const runAutoDownload = useRunRadarAutoDownload()

  const [autoDraft, setAutoDraft] = useState<Partial<AutoDownloadConfig>>({})
  const serverCfg = autoDownloadQuery.data?.config
  const autoEnabled = autoDraft.enabled ?? serverCfg?.enabled ?? false
  const autoMinMatch = autoDraft.min_match ?? serverCfg?.min_match ?? 85
  const autoMinFreeGb = autoDraft.min_free_space_gb ?? serverCfg?.min_free_space_gb ?? 20
  const autoWeeklyLimit = autoDraft.weekly_limit ?? serverCfg?.weekly_limit ?? 3
  const autoMinVotes = autoDraft.min_votes ?? serverCfg?.min_votes ?? 500
  const autoReleasedOnly = autoDraft.released_only ?? serverCfg?.released_only ?? true

  const setAutoEnabled = (enabled: boolean) => setAutoDraft((prev) => ({ ...prev, enabled }))
  const setAutoMinMatch = (min_match: number) => setAutoDraft((prev) => ({ ...prev, min_match }))
  const setAutoMinFreeGb = (min_free_space_gb: number) => setAutoDraft((prev) => ({ ...prev, min_free_space_gb }))
  const setAutoWeeklyLimit = (weekly_limit: number) => setAutoDraft((prev) => ({ ...prev, weekly_limit }))
  const setAutoMinVotes = (min_votes: number) => setAutoDraft((prev) => ({ ...prev, min_votes }))
  const setAutoReleasedOnly = (released_only: boolean) => setAutoDraft((prev) => ({ ...prev, released_only }))

  const currentData = missingQuery.data
  const isLoading = missingQuery.isLoading
  const error = missingQuery.error

  const autoData = autoDownloadQuery.data
  const rootFolders = autoData?.root_folders ?? currentData?.root_folders ?? []
  const minFreeFormatted = autoData?.min_free_space_formatted ?? currentData?.min_free_space_formatted ?? null
  const hasSufficientSpace = autoData?.has_sufficient_space ?? true

  const rawItems: RadarItem[] = currentData?.items ?? []
  const filteredItems = rawItems.filter((item) => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase().trim()
    return (
      item.title.toLowerCase().includes(q) ||
      item.original_title.toLowerCase().includes(q) ||
      item.original_language.toLowerCase().includes(q) ||
      item.genres.some((g) => g.toLowerCase().includes(q))
    )
  })

  const unqueuedItems = filteredItems.filter((i) => i.radarr_status === 'to_request')
  const allUnqueuedSelected = unqueuedItems.length > 0 && unqueuedItems.every((i) => selectedIds.includes(i.tmdb_id))

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]))
  }

  const handleSelectAll = () => {
    if (selectedIds.length > 0) {
      setSelectedIds([])
    } else {
      setSelectedIds(unqueuedItems.map((i) => i.tmdb_id))
    }
  }

  const handleBatchQueue = async (ids: number[]) => {
    if (ids.length === 0) return
    try {
      const res = await queueMutation.mutateAsync({ tmdbIds: ids })
      setActionSuccess(`Queued ${res.requested_count} movie(s) into Radarr download queue!`)
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)))
    } catch {
      // Captured by mutation
    }
  }

  const handleSingleQueue = (item: RadarItem) => {
    void handleBatchQueue([item.tmdb_id])
  }

  const autoConfig = () => ({
    enabled: autoEnabled,
    min_match: Math.max(50, Math.min(100, autoMinMatch)),
    min_free_space_gb: Math.max(0, autoMinFreeGb),
    weekly_limit: Math.max(1, Math.min(100, autoWeeklyLimit)),
    min_votes: Math.max(0, autoMinVotes),
    released_only: autoReleasedOnly,
  })

  const handleSaveAutoDownload = async () => {
    try {
      await updateAutoDownload.mutateAsync(autoConfig())
      setActionSuccess(
        autoEnabled
          ? `Saved automatic downloader settings (≥ ${autoMinMatch}% match, ≥ ${autoMinFreeGb} GB free space).`
          : 'Saved automatic downloader settings (currently disabled).',
      )
    } catch {
      // Captured by mutation
    }
  }

  const handleRunAutoDownloadNow = async () => {
    try {
      await updateAutoDownload.mutateAsync(autoConfig())
      const res = await runAutoDownload.mutateAsync()
      setActionSuccess(`Auto-downloader run complete: ${res.detail}`)
    } catch {
      // Captured by mutation
    }
  }

  return (
    <View style={tw`gap-5`}>
      {/* Acquisition Radar Header & Summary Stats */}
      <View style={tw`gap-4 rounded-xl border border-white/10 bg-white/2 p-5`}>
        <View style={tw`gap-1`}>
          <View style={tw`flex-row items-center gap-2`}>
            <View style={tw`size-7 items-center justify-center rounded-lg bg-accent/20`}>
              <RadarIcon size={16} color={colors.accent} />
            </View>
            <T accessibilityRole="header" style={tw`text-lg font-semibold text-white`}>
              Acquisition Radar
            </T>
          </View>
          <T style={tw`text-sm text-white/60`}>
            Find high-match recommendations missing from your streaming services and queue them in Radarr automatically or on
            demand.
          </T>
        </View>

        <Grid cols={{ base: 1, sm: minFreeFormatted ? 3 : 2 }} gap={12}>
          {minFreeFormatted && (
            <StatCard
              label="Remaining HDD Space"
              value={minFreeFormatted}
              box={hasSufficientSpace ? tw`border-emerald-500/20 bg-emerald-500/10` : tw`border-amber-500/30 bg-amber-500/15`}
              labelStyle={hasSufficientSpace ? tw`text-emerald-300/80` : tw`text-amber-300`}
              valueStyle={hasSufficientSpace ? tw`text-emerald-300` : tw`text-amber-200`}
            />
          )}
          <StatCard
            label="Missing from Streaming"
            value={rawItems.length}
            box={tw`border-white/10 bg-white/3`}
            labelStyle={tw`text-white/50`}
            valueStyle={tw`text-white`}
          />
          <StatCard
            label="To Request"
            value={unqueuedItems.length}
            box={tw`border-accent/20 bg-accent/10`}
            labelStyle={tw`text-accent-strong`}
            valueStyle={tw`text-accent`}
          />
        </Grid>
      </View>

      {/* Radarr Warning Banner if not configured */}
      {!radarrConfigured && (
        <View
          style={[
            tw`gap-3 rounded-xl border border-amber-500/20 bg-amber-500/10 p-4`,
            wide && tw`flex-row items-center justify-between`,
          ]}
        >
          <View style={tw`shrink flex-row items-center gap-3`}>
            <T style={tw`text-xl`}>⚠️</T>
            <View style={tw`shrink`}>
              <T style={tw`text-sm font-semibold text-amber-200`}>Radarr is not connected</T>
              <T style={tw`text-xs text-amber-200/70`}>
                {embedded
                  ? 'Connect your Radarr server above to enable automated downloads and remaining disk space checks.'
                  : 'Connect your Radarr instance in Settings to enable automated downloads and file status detection.'}
              </T>
            </View>
          </View>
          {!embedded && (
            <Tap
              accessibilityRole="link"
              onPress={() => navigate('/settings/integrations/radarr')}
              style={tw`shrink-0 self-start rounded-lg bg-amber-400 px-3 py-1.5`}
              activeStyle={tw`bg-amber-300`}
            >
              <T style={tw`text-xs font-semibold text-black`}>Connect Radarr →</T>
            </Tap>
          )}
        </View>
      )}

      {/* Automatic Background Downloader & Storage Guardrails */}
      <View style={tw`gap-4 rounded-xl border border-white/10 bg-white/2 p-5`}>
        <View style={[tw`gap-3`, wide && tw`flex-row items-start justify-between`]}>
          <View style={tw`min-w-0 shrink`}>
            <View style={tw`flex-row flex-wrap items-center gap-2`}>
              <T accessibilityRole="header" style={tw`text-base font-semibold text-white`}>
                Automatic Background Downloads
              </T>
              <View
                style={[
                  tw`rounded-full px-2.5 py-0.5`,
                  autoEnabled ? tw`border border-emerald-500/25 bg-emerald-500/15` : tw`bg-white/10`,
                ]}
              >
                <T style={[tw`text-[11px] font-medium`, autoEnabled ? tw`text-emerald-300` : tw`text-white/55`]}>
                  {autoEnabled ? `Active · ≥ ${autoMinMatch}% Match` : 'Off'}
                </T>
              </View>
              {autoData && (
                <View style={tw`rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5`}>
                  <T style={tw`text-[11px] text-white/65`}>
                    {autoData.downloads_this_week} / {autoWeeklyLimit} this week
                  </T>
                </View>
              )}
            </View>
            <T style={tw`mt-1 text-xs leading-relaxed text-white/55`}>
              Autonomously queues top unstreamable recommendations in Radarr after feed updates, guarded by match score,
              remaining HDD space, weekly cap, and vote floor.
            </T>
          </View>

          <Checkbox
            checked={autoEnabled}
            onChange={setAutoEnabled}
            label="Enable auto-downloads"
            labelStyle={tw`text-xs font-medium text-white`}
            style={tw`shrink-0 self-start rounded-lg border border-white/10 bg-black/25 px-3 py-2`}
          />
        </View>

        {/* Root Folder Free Disk Space Indicator */}
        <DiskSpaceSummary rootFolders={rootFolders} minFreeGb={autoMinFreeGb} />

        {/* 2-Column Controls Grid */}
        <Grid cols={{ base: 1, sm: 2 }} gap={14}>
          <NumberControl label="Auto-Download Match %" hint="50–100%" unit="% min" value={autoMinMatch} onChange={setAutoMinMatch} />
          <NumberControl label="Min Remaining HDD Space" hint="0 = no floor" unit="GB free" value={autoMinFreeGb} onChange={setAutoMinFreeGb} />
          <NumberControl label="Weekly Download Cap" hint="Rolling 7 days" unit="movies / week" value={autoWeeklyLimit} onChange={setAutoWeeklyLimit} />
          <NumberControl label="Minimum Vote Floor" hint="IMDb / TMDb" unit="votes" value={autoMinVotes} onChange={setAutoMinVotes} />
        </Grid>
        <Checkbox
          checked={autoReleasedOnly}
          onChange={setAutoReleasedOnly}
          style={[tw`gap-3 rounded-xl border border-white/10 px-3.5 py-3`, PANEL]}
          label={
            <T style={tw`shrink text-xs font-medium text-white`}>
              Released only{'  '}
              <T style={tw`text-xs font-normal text-white/55`}>
                Require official physical or digital release (avoids CAM/telesync rips)
              </T>
            </T>
          }
        />

        {(updateAutoDownload.error || runAutoDownload.error) && (
          <ErrorText>{errorMessage(updateAutoDownload.error ?? runAutoDownload.error)}</ErrorText>
        )}

        <View style={[tw`gap-3 border-t border-white/10 pt-3`, wide && tw`flex-row items-center justify-between`]}>
          <View style={tw`shrink`}>
            {autoData?.last_run ? (
              <T style={tw`text-xs text-white/50`}>
                Last run: <T style={tw`text-xs font-bold text-white/75`}>{autoData.last_run.detail}</T>
              </T>
            ) : (
              <T style={tw`text-xs text-white/50`}>Has not run automatically yet.</T>
            )}
          </View>

          <View style={tw`shrink-0 flex-row flex-wrap items-center gap-2`}>
            <Button
              variant="ghost"
              disabled={updateAutoDownload.isPending || runAutoDownload.isPending || !radarrConfigured}
              onPress={() => void handleRunAutoDownloadNow()}
              style={tw`px-3 py-1.5`}
              textStyle={tw`text-xs`}
            >
              {runAutoDownload.isPending ? 'Running…' : 'Run Auto-Downloader Now'}
            </Button>
            <Button
              variant="primary"
              disabled={updateAutoDownload.isPending}
              onPress={() => void handleSaveAutoDownload()}
              style={tw`px-3 py-1.5`}
              textStyle={tw`text-xs`}
            >
              {updateAutoDownload.isPending ? 'Saving…' : 'Save Auto-Download Settings'}
            </Button>
          </View>
        </View>
      </View>

      {/* Action Success Alert */}
      {actionSuccess && (
        <View style={tw`flex-row items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/15 p-4`}>
          <View style={tw`shrink flex-row items-center gap-2`}>
            <T style={tw`text-sm text-emerald-200`}>✓</T>
            <T style={tw`shrink text-sm text-emerald-200`}>{actionSuccess}</T>
          </View>
          <Tap onPress={() => setActionSuccess(null)} style={tw`rounded`}>
            <T style={tw`text-xs text-emerald-300`}>Dismiss</T>
          </Tap>
        </View>
      )}

      {error && <ErrorText>{errorMessage(error)}</ErrorText>}

      {/* Filter and Batch Action Bar */}
      <View style={tw`gap-3 rounded-xl border border-white/10 bg-white/2 p-4`}>
        <View style={tw`flex-row flex-wrap items-center gap-3`}>
          {/* Minimum Match Selector */}
          <View style={tw`flex-row items-center gap-2`}>
            <T style={tw`text-xs text-white/50`}>Min Match:</T>
            <Select
              label="Min Match"
              value={minMatchMissing}
              options={MIN_MATCH_OPTIONS}
              onChange={setMinMatchMissing}
              style={tw`border-white/10 bg-[#12161f] px-2.5 py-1.5`}
              textStyle={tw`text-xs text-white`}
            />
          </View>

          {/* Scope Toggle for Missing from Streaming */}
          <View style={tw`flex-row items-center gap-2`}>
            <T style={tw`text-xs text-white/50`}>Scope:</T>
            <Select
              label="Scope"
              value={scope}
              options={SCOPE_OPTIONS}
              onChange={setScope}
              style={tw`border-white/10 bg-[#12161f] px-2.5 py-1.5`}
              textStyle={tw`text-xs text-white`}
            />
          </View>

          {/* Search Box */}
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Filter title or language..."
            placeholderTextColor="rgba(255,255,255,0.4)"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            style={[
              tw`min-w-[180px] flex-1 rounded-lg border border-white/10 bg-[#12161f] px-3 py-1.5 text-xs text-white`,
              searchFocused && tw`border-accent`,
            ]}
          />
        </View>

        {/* Batch Queue Controls */}
        {unqueuedItems.length > 0 && (
          <View style={tw`flex-row flex-wrap items-center justify-end gap-2 border-t border-white/5 pt-3`}>
            <Button variant="ghost" onPress={handleSelectAll} style={tw`px-3 py-1.5`} textStyle={tw`text-xs`}>
              {selectedIds.length > 0
                ? allUnqueuedSelected
                  ? 'Deselect All'
                  : 'Clear Selection'
                : `Select All To Queue (${unqueuedItems.length})`}
            </Button>

            {selectedIds.length > 0 ? (
              <Button
                variant="primary"
                disabled={queueMutation.isPending || !radarrConfigured}
                onPress={() => void handleBatchQueue(selectedIds)}
                style={tw`gap-1.5 px-3 py-1.5`}
              >
                <DownloadIcon size={14} color="#000" />
                <T style={tw`text-xs font-semibold text-black`}>
                  {queueMutation.isPending ? 'Queueing…' : `Queue Selected (${selectedIds.length})`}
                </T>
              </Button>
            ) : (
              <Tap
                disabled={queueMutation.isPending || !radarrConfigured}
                onPress={() => void handleBatchQueue(unqueuedItems.map((i) => i.tmdb_id))}
                style={tw`flex-row items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5`}
                activeStyle={tw`bg-white/10`}
              >
                <DownloadIcon size={14} color="#ffffff" />
                <T style={tw`text-xs font-semibold text-white`}>{`Queue All Missing (${unqueuedItems.length})`}</T>
              </Tap>
            )}
          </View>
        )}
      </View>

      {/* Loading placeholders */}
      {isLoading && (
        <Grid cols={{ base: 1, md: 2 }} gap={16}>
          {[1, 2, 3, 4].map((n) => (
            <View key={n} style={tw`h-44 rounded-xl border border-white/5 bg-white/2`} />
          ))}
        </Grid>
      )}

      {/* Empty State */}
      {!isLoading && filteredItems.length === 0 && (
        <View style={tw`items-center justify-center rounded-2xl border border-dashed border-white/10 p-12`}>
          <T style={tw`text-3xl`}>🎯</T>
          <T style={tw`mt-3 text-center text-base font-medium text-white`}>No missing unstreamable recommendations found</T>
          <T style={tw`mt-1 max-w-sm text-center text-xs text-white/50`}>
            All of your high-match movies are either available to stream on your active subscriptions or already in your
            Jellyfin library.
          </T>
        </View>
      )}

      {/* Movie Cards Grid */}
      {!isLoading && filteredItems.length > 0 && (
        <Grid cols={{ base: 1, md: 2 }} gap={16}>
          {filteredItems.map((item) => {
            const isSelected = selectedIds.includes(item.tmdb_id)
            const isToQueue = item.radarr_status === 'to_request'
            const isDownloaded = item.radarr_status === 'downloaded'
            const isDownloading = item.radarr_status === 'downloading'
            const facts = [
              item.release_date || item.year ? String(formatReleaseDate(item.release_date, item.year)) : null,
              item.status ? `· ${item.status}` : null,
              item.original_language ? item.original_language.toUpperCase() : null,
              item.runtime ? `${item.runtime}m` : null,
            ].filter((f): f is string => f !== null)

            return (
              <View
                key={item.tmdb_id}
                style={[
                  tw`relative justify-between overflow-hidden rounded-xl border`,
                  isSelected ? tw`border-accent/40 bg-accent/5` : [tw`border-white/10`, { backgroundColor: 'rgba(14,18,26,0.8)' }],
                ]}
              >
                <View style={tw`flex-row gap-3.5 p-3.5`}>
                  {/* Poster Thumbnail */}
                  <Tap
                    onPress={() => setOpenedTitleId(item.tmdb_id)}
                    accessibilityLabel={item.title}
                    style={tw`relative shrink-0 overflow-hidden rounded-lg`}
                  >
                    <Poster path={item.poster_path} title={item.title} style={tw`h-28 w-20`} />
                  </Tap>

                  {/* Select Checkbox */}
                  {isToQueue && (
                    <View style={tw`absolute top-2.5 left-2.5 z-10`}>
                      <Checkbox checked={isSelected} onChange={() => toggleSelect(item.tmdb_id)} />
                    </View>
                  )}

                  {/* Movie Info */}
                  <View style={tw`min-w-0 flex-1 justify-between`}>
                    <View>
                      <Tap onPress={() => setOpenedTitleId(item.tmdb_id)} style={tw`min-w-0 self-start rounded`}>
                        <T numberOfLines={1} style={tw`text-sm font-semibold text-white`}>
                          {item.title}
                        </T>
                      </Tap>

                      {facts.length > 0 && (
                        <View style={tw`mt-0.5 flex-row flex-wrap items-center gap-1.5`}>
                          {facts.map((f) => (
                            <T key={f} style={tw`text-[11px] text-white/50`}>
                              {f}
                            </T>
                          ))}
                        </View>
                      )}

                      {/* Taste Reason */}
                      {item.reasons.length > 0 && (
                        <T numberOfLines={2} style={tw`mt-1.5 text-[11px] leading-tight text-accent-strong`}>
                          💡 {item.reasons[0]}
                        </T>
                      )}

                      {/* Genre Chips */}
                      {item.genres.length > 0 && <Chips genres={item.genres} moods={[]} max={2} style={tw`mt-1.5`} />}
                    </View>

                    {/* Match & IMDb Badges Row */}
                    <View style={tw`mt-2 flex-row flex-wrap items-center gap-2`}>
                      <MatchBadge match={item.match_pct} style={{ transform: [{ scale: 0.9 }], transformOrigin: 'left' }} />
                      {item.imdb && (
                        <ImdbBadge
                          imdb={{ id: item.imdb.id, rating: item.imdb.rating, votes: item.imdb.votes }}
                          style={{ transform: [{ scale: 0.9 }], transformOrigin: 'left' }}
                        />
                      )}
                    </View>
                  </View>
                </View>

                {/* Footer Status and Quick Action Bar */}
                <View
                  style={[
                    tw`flex-row items-center justify-between border-t border-white/5 px-3.5 py-2`,
                    { backgroundColor: 'rgba(255,255,255,0.015)' },
                  ]}
                >
                  {/* Status Indicator */}
                  {isDownloaded ? (
                    <View style={tw`rounded-full bg-emerald-500/15 px-2 py-0.5`}>
                      <T style={tw`text-[10px] font-medium text-emerald-300`}>✓ Downloaded</T>
                    </View>
                  ) : isDownloading ? (
                    <View style={tw`rounded-full bg-amber-500/15 px-2 py-0.5`}>
                      <T style={tw`text-[10px] font-medium text-amber-300`}>⏳ Downloading</T>
                    </View>
                  ) : (
                    <View style={tw`rounded-full bg-white/10 px-2 py-0.5`}>
                      <T style={tw`text-[10px] font-medium text-white/50`}>Not in Radarr</T>
                    </View>
                  )}

                  {/* Action Buttons */}
                  <View style={tw`flex-row items-center gap-1.5`}>
                    {isToQueue ? (
                      <Tap
                        disabled={queueMutation.isPending || !radarrConfigured}
                        onPress={() => handleSingleQueue(item)}
                        style={tw`flex-row items-center gap-1 rounded-lg bg-accent/20 px-2.5 py-1`}
                        activeStyle={tw`bg-accent/30`}
                      >
                        <DownloadIcon size={12} color={colors.accentStrong} />
                        <T style={tw`text-[11px] font-medium text-accent-strong`}>Download</T>
                      </Tap>
                    ) : item.radarr_url ? (
                      <Tap accessibilityRole="link" onPress={() => void openUrl(item.radarr_url!)} style={tw`rounded`}>
                        <T style={tw`text-[11px] text-white/45`}>Radarr ↗</T>
                      </Tap>
                    ) : null}
                  </View>
                </View>
              </View>
            )
          })}
        </Grid>
      )}

      {/* Film Detail Modal */}
      <TitleDialog tmdbId={openedTitleId} onClose={() => setOpenedTitleId(null)} />
    </View>
  )
}
