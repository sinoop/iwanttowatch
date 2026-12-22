import type { DeclutterCandidateItem } from '@iwanttowatch/api-client'
import { useState, type ReactNode } from 'react'
import { ScrollView, View, useWindowDimensions } from 'react-native'
import {
  errorMessage,
  useDeclutterCandidates,
  useDeleteDeclutterCandidates,
  useIgnoreDeclutterCandidate,
  useMarkForDeclutter,
  useServerSettings,
  useUpgradeDeclutterCandidates,
  type DeclutterCategoriesMode,
  type DeclutterWhitelistFilter,
} from '../api'
import { useNavigate } from '../nav'
import TitleDialog from '../TitleDialog'
import { tw } from '../tw'
import { Button, Checkbox, Dialog, ErrorText, Grid, Poster, Select, T, Tap } from '../ui'
import { GradientFill, mono } from './SettingsLayout'

const CATEGORY_OPTIONS = [
  { id: 'marked', label: 'Marked for Deletion', box: tw`border-red-500/30 bg-red-500/15`, text: tw`text-red-300` },
  { id: 'low_quality', label: 'Low Quality (<720p / CAM)', box: tw`border-orange-500/20 bg-orange-500/10`, text: tw`text-orange-400` },
  { id: 'unplayable', label: 'Unplayable in Jellyfin', box: tw`border-purple-500/20 bg-purple-500/10`, text: tw`text-purple-400` },
  { id: 'disliked', label: 'Watched & Disliked', box: tw`border-rose-500/20 bg-rose-500/10`, text: tw`text-rose-400` },
  { id: 'abandoned', label: 'Abandoned Play', box: tw`border-amber-500/20 bg-amber-500/10`, text: tw`text-amber-400` },
  { id: 'redundant_streamable', label: 'Streaming Redundant', box: tw`border-indigo-500/20 bg-indigo-500/10`, text: tw`text-indigo-400` },
  { id: 'low_match', label: 'Low Taste Match', box: tw`border-sky-500/20 bg-sky-500/10`, text: tw`text-sky-400` },
  { id: 'low_interest', label: 'Low Interest', box: tw`border-slate-500/20 bg-slate-500/10`, text: tw`text-slate-300` },
] as const

function CountChip({ children }: { children: ReactNode }) {
  return (
    <View style={tw`rounded-full bg-black/40 px-1.5`}>
      <T style={[tw`text-[10px] text-white/70`, mono]}>{children}</T>
    </View>
  )
}

function Banner({
  box,
  text,
  button,
  buttonText,
  message,
  link,
  to,
}: {
  box: object
  text: object
  button: object
  buttonText: object
  message: string
  link: string
  to: string
}) {
  const navigate = useNavigate()
  return (
    <View style={[tw`flex-row items-center justify-between rounded-xl border p-4`, box]}>
      <T style={[tw`shrink text-xs`, text]}>{message}</T>
      <Tap accessibilityRole="link" onPress={() => navigate(to)} style={[tw`ml-4 shrink-0 rounded-lg px-3 py-1.5`, button]}>
        <T style={[tw`text-xs font-semibold`, buttonText]}>{link}</T>
      </Tap>
    </View>
  )
}

export function DeclutterSettings() {
  const settings = useServerSettings()
  const width = useWindowDimensions().width
  const sm = width >= 640
  const [selectedCategories, setSelectedCategories] = useState<string[]>([])
  const [categoriesMode, setCategoriesMode] = useState<DeclutterCategoriesMode>('all')
  const [whitelistFilter, setWhitelistFilter] = useState<DeclutterWhitelistFilter>('hide')
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [confirmModalOpen, setConfirmModalOpen] = useState(false)
  const [deleteFiles, setDeleteFiles] = useState(true)
  const [addImportExclusion, setAddImportExclusion] = useState(false)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [upgradedIds, setUpgradedIds] = useState<number[]>([])
  const [openedTitleId, setOpenedTitleId] = useState<number | null>(null)

  const candidates = useDeclutterCandidates(
    selectedCategories.length > 0 ? selectedCategories : undefined,
    whitelistFilter,
    categoriesMode,
  )
  const deleteMutation = useDeleteDeclutterCandidates()
  const upgradeMutation = useUpgradeDeclutterCandidates()
  const ignoreMutation = useIgnoreDeclutterCandidate()
  const markMutation = useMarkForDeclutter()

  const data = candidates.data
  const items = (data?.items ?? []).filter((item) => item.size_bytes > 0)
  const whitelistedCount = data?.categories_summary?.whitelisted?.count ?? 0
  const whitelistedBytes = data?.categories_summary?.whitelisted?.formatted ?? null
  const radarrConfigured = settings.data?.radarr.configured ?? false
  const jellyfinConfigured = Boolean(settings.data?.jellyfin?.url) || (data?.jellyfin_configured ?? false)

  const isLowQualityItem = (item: DeclutterCandidateItem) =>
    item.category === 'low_quality' || (item.categories?.includes('low_quality') ?? false)
  const nonProtected = items.filter((i) => !i.is_protected).map((i) => i.tmdb_id)
  const markedIds = items.filter((i) => i.is_marked).map((i) => i.tmdb_id)
  const lowQualityIds = items.filter(isLowQualityItem).map((i) => i.tmdb_id)
  const allSafeSelected = nonProtected.length > 0 && nonProtected.every((id) => selectedIds.includes(id))

  const toggleCategory = (catId: string) => {
    setSelectedCategories((prev) => {
      if (catId === 'all') return []
      if (prev.includes(catId)) {
        return prev.filter((id) => id !== catId)
      } else {
        return [...prev, catId]
      }
    })
    setSelectedIds([])
  }

  const toggleSelect = (tmdbId: number) => {
    setSelectedIds((prev) => (prev.includes(tmdbId) ? prev.filter((id) => id !== tmdbId) : [...prev, tmdbId]))
  }

  const handleSelectAll = () => {
    if (selectedIds.length > 0) {
      setSelectedIds([])
    } else {
      // Strictly select ONLY safe, non-protected items. Protected items must be explicitly checked individually.
      setSelectedIds(nonProtected)
    }
  }

  const selectedItems = items.filter((i) => selectedIds.includes(i.tmdb_id))
  const selectedLowQualityIds = selectedItems.filter(isLowQualityItem).map((i) => i.tmdb_id)
  const selectedBytes = selectedItems.reduce((acc, curr) => acc + curr.size_bytes, 0)
  const selectedFormatted = data ? formatBytes(selectedBytes) : '0 B'

  const handleUpgrade = async (tmdbIds: number[]) => {
    if (tmdbIds.length === 0) return
    setActionError(null)
    try {
      const res = await upgradeMutation.mutateAsync({ tmdbIds })
      const profileNote =
        res.updated_profile_count > 0 ? ` (updated quality profile on ${res.updated_profile_count})` : ''
      setActionSuccess(`Triggered Radarr upgrade search for ${res.upgraded_count} movie(s)${profileNote}.`)
      setUpgradedIds((prev) => Array.from(new Set([...prev, ...tmdbIds])))
      setSelectedIds((prev) => prev.filter((id) => !tmdbIds.includes(id)))
      if (res.errors.length > 0) {
        setActionError(res.errors.join(' · '))
      }
    } catch (err) {
      setActionError(errorMessage(err))
    }
  }

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0) return
    try {
      const res = await deleteMutation.mutateAsync({
        tmdbIds: selectedIds,
        deleteFiles,
        addImportExclusion,
      })
      setActionSuccess(`Reclaimed ${res.freed_formatted} by removing ${res.deleted_count} movie(s) from Radarr and disk!`)
      setSelectedIds([])
      setConfirmModalOpen(false)
    } catch {
      // Error is captured in mutation
    }
  }

  const handleSingleDelete = (item: DeclutterCandidateItem) => {
    setSelectedIds([item.tmdb_id])
    setConfirmModalOpen(true)
  }

  const handleToggleIgnore = async (tmdbId: number, currentlyIgnored: boolean) => {
    try {
      await ignoreMutation.mutateAsync({ tmdbId, ignored: !currentlyIgnored })
      setActionSuccess(
        currentlyIgnored ? 'Movie restored to declutter analysis.' : 'Movie whitelisted. It will not be suggested for deletion.',
      )
    } catch (err) {
      console.error(err)
    }
  }

  const whitelistOptions: { value: DeclutterWhitelistFilter; label: string }[] = [
    { value: 'hide', label: 'Actionable only (hide whitelisted)' },
    {
      value: 'only',
      label: `Whitelisted only ${
        whitelistedCount > 0
          ? `(${whitelistedCount}${whitelistedBytes && whitelistedBytes !== '0 B' ? ` · ${whitelistedBytes}` : ''})`
          : ''
      }`,
    },
    { value: 'all', label: 'Include whitelisted' },
  ]

  const emptyMessage =
    whitelistFilter === 'only'
      ? 'No whitelisted movies found. Movies you choose to "Keep / Whitelist" will be preserved here and excluded from deletion suggestions.'
      : selectedCategories.length === 1 && selectedCategories[0] === 'marked'
        ? 'No films are marked for deletion. Anyone in the household can mark films with "Delete later" in a film\'s pop-up or the trash button on My Taste, and they show up here for you to review.'
        : selectedCategories.length > 1
          ? `No movies match the combined filter (${selectedCategories
              .map((c) => CATEGORY_OPTIONS.find((o) => o.id === c)?.label ?? c)
              .join(categoriesMode === 'all' ? ' + ' : ' or ')}).`
          : selectedCategories.length === 1 && selectedCategories[0] === 'low_quality'
            ? 'No low quality or CAM releases found. Movies in your library meet quality standards (≥ 720p, non-CAM).'
            : selectedCategories.length === 1 && selectedCategories[0] === 'unplayable'
              ? 'No unplayable or missing items found. All downloaded movies in Radarr are recognized and playable in Jellyfin.'
              : 'No prune candidates found for this selection. Movies in your library have positive taste affinity or are cherished by household members.'

  const chipBase = tw`flex-row items-center gap-1.5 rounded-lg border py-1`
  const chipOff = tw`border-white/10 bg-white/3`

  return (
    <View style={tw`gap-6`}>
      {/* Reclaim KPI Banner */}
      <View style={tw`relative overflow-hidden rounded-2xl border border-white/10 p-6`}>
        <GradientFill from="#ffffff" opacity={0.04} />
        <View style={[tw`gap-6`, sm && tw`flex-row items-center justify-between`]}>
          <View style={tw`shrink`}>
            <View style={tw`flex-row items-center gap-2`}>
              <View style={tw`size-7 items-center justify-center rounded-lg bg-accent/20`}>
                <T style={tw`text-sm font-bold text-accent`}>🧹</T>
              </View>
              <T accessibilityRole="header" style={tw`text-xl font-bold tracking-tight text-white`}>
                Declutter Assistant
              </T>
            </View>
            <T style={tw`mt-1.5 max-w-xl text-sm leading-relaxed text-white/60`}>
              Identifies movies in your Jellyfin and Radarr storage that you disliked, abandoned, or haven't watched,
              unplayable or missing media files, as well as films now streaming on your subscriptions. Guarded by multi-user
              household taste protection.
            </T>
          </View>

          <View style={[tw`flex-row flex-wrap items-center gap-4`, sm && tw`flex-col items-end gap-2`]}>
            <View style={tw`items-end rounded-xl border border-accent/20 bg-accent/10 px-4 py-2.5`}>
              <T style={tw`text-xs font-medium tracking-wider text-accent-strong uppercase`}>Space Reclaimable</T>
              <T style={[tw`font-black text-white`, sm ? tw`text-3xl` : tw`text-2xl`]}>{data?.reclaimable_formatted ?? '0 B'}</T>
            </View>
            {data && data.protected_count > 0 && (
              <View style={tw`rounded-full border border-amber-500/30 bg-amber-500/15 px-3 py-1`}>
                <T style={tw`text-xs font-semibold text-amber-300`}>🛡️ {data.protected_count} household protected</T>
              </View>
            )}
          </View>
        </View>

        {!radarrConfigured && (
          <View style={tw`mt-6`}>
            <Banner
              box={tw`border-amber-500/30 bg-amber-500/10`}
              text={tw`text-amber-200`}
              button={tw`bg-amber-500/20`}
              buttonText={tw`text-amber-100`}
              message="Radarr is not connected. Connect Radarr to measure exact file sizes on disk and trigger automated file deletions."
              link="Connect Radarr →"
              to="/settings/integrations/radarr"
            />
          </View>
        )}

        {!jellyfinConfigured && radarrConfigured && (
          <View style={tw`mt-4`}>
            <Banner
              box={tw`border-indigo-500/30 bg-indigo-500/10`}
              text={tw`text-indigo-200`}
              button={tw`bg-indigo-500/20`}
              buttonText={tw`text-indigo-100`}
              message="Jellyfin is not connected. Connect Jellyfin to detect unplayable or missing media files and sync playback history."
              link="Connect Jellyfin →"
              to="/settings/integrations/jellyfin"
            />
          </View>
        )}
      </View>

      {/* Success / Error Banners */}
      {actionSuccess && (
        <View style={tw`flex-row items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4`}>
          <T style={tw`shrink text-sm text-emerald-200`}>✓ {actionSuccess}</T>
          <Tap onPress={() => setActionSuccess(null)} style={tw`rounded`}>
            <T style={tw`text-xs text-emerald-300`}>Dismiss</T>
          </Tap>
        </View>
      )}
      {actionError && (
        <View style={tw`flex-row items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4`}>
          <T style={tw`shrink text-sm text-rose-200`}>⚠️ {actionError}</T>
          <Tap onPress={() => setActionError(null)} style={tw`rounded`}>
            <T style={tw`text-xs text-rose-300`}>Dismiss</T>
          </Tap>
        </View>
      )}

      {/* Category Filter & Whitelist Options */}
      <View style={tw`gap-3 rounded-xl border border-white/10 bg-white/2 p-3.5`}>
        <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
          <View style={tw`flex-row flex-wrap items-center gap-2`}>
            <T style={tw`text-xs font-semibold tracking-wider text-white/50 uppercase`}>Filter by category:</T>
            {selectedCategories.length >= 2 && (
              <View style={tw`flex-row items-center rounded-lg border border-white/10 bg-[#12161f] p-0.5`}>
                <T style={tw`px-2 text-[11px] font-medium text-white/40`}>Combine:</T>
                {(['all', 'any'] as const).map((mode) => {
                  const active = categoriesMode === mode
                  return (
                    <Tap
                      key={mode}
                      onPress={() => setCategoriesMode(mode)}
                      accessibilityState={{ selected: active }}
                      accessibilityHint={
                        mode === 'all'
                          ? 'Show movies matching ALL of the selected categories (AND)'
                          : 'Show movies matching ANY of the selected categories (OR)'
                      }
                      style={[tw`rounded-md px-2 py-0.5`, active && tw`bg-accent`]}
                    >
                      <T style={[tw`text-xs font-semibold`, active ? tw`text-white` : tw`text-white/60`]}>
                        {mode === 'all' ? 'ALL (AND)' : 'ANY (OR)'}
                      </T>
                    </Tap>
                  )
                })}
              </View>
            )}
          </View>

          <View style={tw`flex-row items-center gap-2`}>
            <T style={tw`text-xs font-medium text-white/50`}>Whitelist:</T>
            <Select
              label="Whitelist"
              value={whitelistFilter}
              options={whitelistOptions}
              onChange={(value) => {
                setWhitelistFilter(value)
                setSelectedIds([])
              }}
              style={tw`border-white/10 bg-[#12161f] px-3 py-1.5`}
              textStyle={tw`text-xs font-semibold text-white`}
            />
          </View>
        </View>

        {/* Combinable Category Chips */}
        <View style={[tw`flex-row flex-wrap items-center pt-0.5`, sm ? tw`gap-2` : tw`gap-1.5`]}>
          <Tap
            onPress={() => toggleCategory('all')}
            accessibilityState={{ selected: selectedCategories.length === 0 }}
            style={[chipBase, tw`px-3`, selectedCategories.length === 0 ? tw`border-accent/40 bg-accent/20` : chipOff]}
            activeStyle={selectedCategories.length !== 0 && tw`border-white/20 bg-white/8`}
          >
            <T style={[tw`text-xs`, selectedCategories.length === 0 ? tw`font-semibold text-accent` : tw`font-medium text-white/70`]}>
              All Categories
            </T>
            <CountChip>{data?.total_candidates ?? 0}</CountChip>
          </Tap>

          {CATEGORY_OPTIONS.map((cat) => {
            const isSelected = selectedCategories.includes(cat.id)
            const count = data?.categories_summary[cat.id]?.count ?? 0
            const formattedBytes = data?.categories_summary[cat.id]?.formatted
            const sizeSuffix = formattedBytes && formattedBytes !== '0 B' ? ` · ${formattedBytes}` : ''

            return (
              <Tap
                key={cat.id}
                onPress={() => toggleCategory(cat.id)}
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`Toggle ${cat.label}${sizeSuffix}`}
                style={[chipBase, tw`px-2.5`, isSelected ? cat.box : chipOff]}
                activeStyle={!isSelected && tw`border-white/20 bg-white/8`}
              >
                {isSelected && <T style={[tw`text-[11px]`, cat.text]}>✓</T>}
                <T style={[tw`text-xs`, isSelected ? [tw`font-semibold`, cat.text] : tw`font-medium text-white/70`]}>{cat.label}</T>
                <CountChip>{count}</CountChip>
              </Tap>
            )
          })}
        </View>

        {/* Active Filter Tags */}
        {(selectedCategories.length > 0 || whitelistFilter !== 'hide') && (
          <View style={tw`flex-row flex-wrap items-center gap-2 border-t border-white/5 pt-1`}>
            <T style={tw`text-[11px] font-medium text-white/40`}>Active:</T>
            {selectedCategories.map((catId) => {
              const meta = CATEGORY_OPTIONS.find((c) => c.id === catId)
              const label = meta?.label ?? catId
              return (
                <View
                  key={catId}
                  style={[tw`flex-row items-center gap-1.5 rounded-full border px-2.5 py-0.5`, meta?.box ?? tw`border-white/10 bg-white/5`]}
                >
                  <T style={[tw`text-[11px] font-medium`, meta?.text ?? tw`text-white/70`]}>{label}</T>
                  <Tap onPress={() => toggleCategory(catId)} accessibilityLabel={`Remove ${label} filter`} style={tw`rounded`}>
                    <T style={tw`text-[11px] text-white/40`}>✕</T>
                  </Tap>
                </View>
              )
            })}
            {whitelistFilter !== 'hide' && (
              <View style={tw`flex-row items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5`}>
                <T style={tw`text-[11px] font-medium text-emerald-300`}>
                  {whitelistFilter === 'only' ? '🛡️ Whitelisted only' : '🛡️ Including whitelisted'}
                </T>
                <Tap onPress={() => setWhitelistFilter('hide')} accessibilityLabel="Reset to actionable only" style={tw`rounded`}>
                  <T style={tw`text-[11px] text-white/40`}>✕</T>
                </Tap>
              </View>
            )}
            {selectedCategories.length > 0 && (
              <Tap
                onPress={() => {
                  setSelectedCategories([])
                  setSelectedIds([])
                }}
                style={tw`ml-1 rounded`}
              >
                <T style={tw`text-[11px] text-white/40 underline`}>Clear categories</T>
              </Tap>
            )}
          </View>
        )}
      </View>

      {/* Bulk Action Bar */}
      {items.length > 0 && (
        <View style={tw`flex-row flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/2 px-4 py-3`}>
          <View style={tw`shrink flex-row items-center gap-3`}>
            <Checkbox checked={allSafeSelected} onChange={handleSelectAll} disabled={nonProtected.length === 0} />
            <View style={tw`shrink flex-row flex-wrap items-center`}>
              {selectedIds.length > 0 ? (
                <>
                  <T style={tw`text-sm text-white/80`}>
                    <T style={tw`text-sm font-bold text-white`}>{selectedIds.length}</T> selected (
                    <T style={tw`text-sm font-semibold text-accent`}>{selectedFormatted}</T>)
                  </T>
                  {selectedItems.some((i) => i.is_protected) && (
                    <View style={tw`ml-2 rounded border border-amber-500/30 bg-amber-500/15 px-2 py-0.5`}>
                      <T style={tw`text-xs text-amber-300`}>⚠️ Includes protected</T>
                    </View>
                  )}
                </>
              ) : (
                <T style={tw`text-sm text-white/80`}>
                  Select safe candidates to clean{' '}
                  {items.some((i) => i.is_protected) && (
                    <T style={tw`text-xs text-white/40`}>
                      ({nonProtected.length} safe, {items.length - nonProtected.length} protected excluded)
                    </T>
                  )}
                </T>
              )}
            </View>
          </View>

          <View style={tw`flex-row flex-wrap items-center gap-2`}>
            {lowQualityIds.length > 0 && (
              <Button
                variant="ghost"
                onPress={() => setSelectedIds(lowQualityIds)}
                style={tw`px-3 py-1.5`}
                textStyle={tw`text-xs text-orange-300`}
                accessibilityHint="Select all low-quality movies (including household-protected ones) to upgrade in Radarr"
              >
                {`Select low quality (${lowQualityIds.length})`}
              </Button>
            )}
            {markedIds.length > 0 && (
              <Button
                variant="ghost"
                onPress={() => setSelectedIds(markedIds)}
                style={tw`px-3 py-1.5`}
                textStyle={tw`text-xs text-red-300`}
                accessibilityHint="Select every film household members marked for deletion from My Taste or a film's pop-up"
              >
                {`Select marked (${markedIds.length})`}
              </Button>
            )}
            {selectedIds.length > 0 && (
              <Button variant="ghost" onPress={() => setSelectedIds([])} style={tw`px-3 py-1.5`} textStyle={tw`text-xs text-white/60`}>
                Clear selection
              </Button>
            )}
            {selectedLowQualityIds.length > 0 && (
              <Tap
                disabled={!radarrConfigured || upgradeMutation.isPending}
                onPress={() => void handleUpgrade(selectedLowQualityIds)}
                style={tw`rounded-lg bg-sky-600 px-3.5 py-1.5`}
                activeStyle={tw`bg-sky-700`}
              >
                <T style={tw`text-xs font-semibold text-white`}>
                  {upgradeMutation.isPending ? 'Searching Radarr…' : `Upgrade selected (${selectedLowQualityIds.length})`}
                </T>
              </Tap>
            )}
            <Tap
              disabled={selectedIds.length === 0 || !radarrConfigured}
              onPress={() => setConfirmModalOpen(true)}
              style={tw`rounded-lg bg-rose-500 px-3.5 py-1.5`}
              activeStyle={tw`bg-rose-600`}
            >
              <T style={tw`text-xs font-semibold text-white`}>{`Clean selected (${selectedFormatted})`}</T>
            </Tap>
          </View>
        </View>
      )}

      {/* Candidate List */}
      {candidates.isPending ? (
        <View style={tw`h-48 items-center justify-center`}>
          <T style={tw`text-sm text-white/50`}>Scanning library and analyzing taste signals…</T>
        </View>
      ) : items.length === 0 ? (
        <View style={tw`items-center rounded-2xl border border-dashed border-white/15 p-12`}>
          <T style={tw`mb-3 text-4xl`}>✨</T>
          <T style={tw`text-center text-sm font-semibold text-white`}>Your library is in great shape!</T>
          <T style={tw`mt-1 max-w-md text-center text-sm text-white/50`}>{emptyMessage}</T>
        </View>
      ) : (
        <Grid cols={{ base: 1, lg: 2 }} gap={16}>
          {items.map((item) => {
            const isSelected = selectedIds.includes(item.tmdb_id)
            const itemCategories = item.categories && item.categories.length > 0 ? item.categories : [item.category]

            return (
              <View
                key={item.tmdb_id}
                style={[
                  tw`relative flex-row overflow-hidden rounded-xl border`,
                  sm ? tw`gap-4 p-4` : tw`gap-3.5 p-3.5`,
                  item.is_protected
                    ? tw`border-amber-500/30 bg-amber-500/3`
                    : isSelected
                      ? tw`border-accent/40 bg-accent/4`
                      : tw`border-white/10 bg-white/2`,
                ]}
              >
                {/* Poster with overlay checkbox */}
                <View style={[tw`relative shrink-0 self-start`, sm ? tw`w-20` : tw`w-16`]}>
                  <Tap
                    onPress={() => setOpenedTitleId(item.tmdb_id)}
                    accessibilityLabel={`View details for ${item.title}`}
                    style={tw`w-full rounded-lg`}
                  >
                    <Poster path={item.poster_path} title={item.title} />
                  </Tap>
                  <Tap
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    accessibilityLabel={isSelected ? 'Deselect movie' : 'Select movie'}
                    onPress={() => toggleSelect(item.tmdb_id)}
                    style={tw`absolute top-1.5 left-1.5 z-10 size-5 items-center justify-center rounded border border-white/30 bg-black/80`}
                  >
                    <View
                      style={[
                        tw`size-3.5 items-center justify-center rounded border`,
                        isSelected ? tw`border-accent bg-accent` : tw`border-white/20 bg-black/60`,
                      ]}
                    >
                      {isSelected && <T style={tw`text-[9px] font-bold text-black`}>✓</T>}
                    </View>
                  </Tap>
                </View>

                <View style={tw`min-w-0 flex-1 justify-between`}>
                  <View style={tw`min-w-0`}>
                    {/* Top meta row: Category pill on the left, Reclaimable Size on the right */}
                    <View style={tw`mb-1 flex-row items-center justify-between gap-2`}>
                      <View style={tw`min-w-0 shrink flex-row flex-wrap items-center gap-1.5`}>
                        {itemCategories.map((catId) => {
                          const catMeta = CATEGORY_OPTIONS.find((t) => t.id === catId)
                          if (!catMeta) return null
                          return (
                            <View key={catId} style={[tw`rounded-md border px-2 py-0.5`, catMeta.box]}>
                              <T numberOfLines={1} style={[tw`text-[10px] font-semibold`, catMeta.text]}>
                                {catMeta.label}
                              </T>
                            </View>
                          )
                        })}
                        {item.is_ignored && (
                          <View style={tw`shrink-0 flex-row items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5`}>
                            <T style={tw`text-[10px] font-semibold text-emerald-300`}>🛡️</T>
                            <T style={tw`text-[10px] font-semibold text-emerald-300`}>Whitelisted</T>
                          </View>
                        )}
                      </View>
                      <T style={[tw`shrink-0 text-xs font-bold text-accent`, mono]}>{item.size_formatted}</T>
                    </View>

                    {/* Movie Title */}
                    <Tap onPress={() => setOpenedTitleId(item.tmdb_id)} style={tw`self-start rounded`}>
                      <T accessibilityRole="header" style={tw`text-base leading-snug font-bold text-white`}>
                        {item.title}
                      </T>
                    </Tap>

                    {/* Subtitle details: Year, Language, IMDb badge, Match % */}
                    <View style={tw`mt-1 flex-row flex-wrap items-center gap-x-2 gap-y-0.5`}>
                      {item.year && <T style={tw`text-xs text-white/50`}>{item.year}</T>}
                      {item.original_language && (
                        <T style={tw`text-xs font-medium text-white/50 uppercase`}>{item.original_language}</T>
                      )}
                      {item.imdb_rating && (
                        <T style={tw`text-xs font-semibold text-amber-400`}>★ {item.imdb_rating.toFixed(1)}</T>
                      )}
                      {item.match_pct !== null && <T style={tw`text-xs text-white/70`}>Match {item.match_pct}%</T>}
                    </View>

                    {/* Reasons list */}
                    <View style={tw`mt-2.5 gap-1`}>
                      {item.reasons.map((reason, idx) => (
                        <View key={idx} style={tw`flex-row items-start gap-1.5`}>
                          <T style={tw`mt-0.5 shrink-0 text-xs font-bold text-rose-400`}>•</T>
                          <T style={tw`shrink text-xs leading-relaxed text-white/70`}>{reason}</T>
                        </View>
                      ))}
                    </View>

                    {/* Household Protection Guardrail */}
                    {item.is_protected && (
                      <View style={tw`mt-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2`}>
                        <View style={tw`flex-row items-center gap-1.5`}>
                          <T style={tw`text-xs font-semibold text-amber-300`}>🛡️</T>
                          <T style={tw`text-xs font-semibold text-amber-300`}>Household Protected</T>
                        </View>
                        <View style={tw`mt-1 gap-0.5`}>
                          {item.protection_reasons.map((pr, idx) => (
                            <View key={idx} style={tw`flex-row`}>
                              <T style={tw`w-4 text-[11px] text-amber-100/80`}>•</T>
                              <T style={tw`shrink text-[11px] text-amber-100/80`}>{pr}</T>
                            </View>
                          ))}
                        </View>
                      </View>
                    )}
                  </View>

                  {/* Actions */}
                  <View style={tw`mt-4 flex-row flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3`}>
                    <View style={tw`flex-row items-center gap-3`}>
                      <Tap onPress={() => void handleToggleIgnore(item.tmdb_id, item.is_ignored)} style={tw`rounded`}>
                        <T style={tw`text-xs text-white/50`}>{item.is_ignored ? 'Un-whitelist' : 'Keep / Whitelist'}</T>
                      </Tap>
                      {item.is_marked && (
                        <Tap
                          disabled={markMutation.isPending}
                          onPress={() => markMutation.mutate({ tmdbId: item.tmdb_id, marked: false, forEveryone: true })}
                          accessibilityHint={`Turn down the request from ${item.marked_by?.join(', ')}`}
                          style={tw`rounded`}
                        >
                          <T style={tw`text-xs text-white/50`}>Unmark</T>
                        </Tap>
                      )}
                    </View>

                    <View style={tw`flex-row items-center gap-2`}>
                      {isLowQualityItem(item) && (
                        <Button
                          variant="ghost"
                          disabled={!radarrConfigured || upgradeMutation.isPending}
                          onPress={() => void handleUpgrade([item.tmdb_id])}
                          style={tw`px-2.5 py-1`}
                          textStyle={tw`text-xs text-sky-300`}
                          accessibilityHint="Ensure monitored in Radarr and search for a higher-quality release"
                        >
                          {upgradedIds.includes(item.tmdb_id) ? '✓ Upgrade queued' : 'Upgrade in Radarr'}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        disabled={!radarrConfigured || deleteMutation.isPending}
                        onPress={() => handleSingleDelete(item)}
                        style={tw`px-2.5 py-1`}
                        textStyle={tw`text-xs text-rose-300`}
                      >
                        Delete from Radarr
                      </Button>
                    </View>
                  </View>
                </View>
              </View>
            )
          })}
        </Grid>
      )}

      {/* Confirmation Modal */}
      <Dialog visible={confirmModalOpen} onClose={() => setConfirmModalOpen(false)} maxWidth={512} label="Confirm Storage Deletion">
        <View style={tw`bg-[#121216] p-6`}>
          <View style={tw`flex-row items-center gap-3`}>
            <View style={tw`size-9 items-center justify-center rounded-xl bg-rose-500/20`}>
              <T style={tw`text-lg`}>⚠️</T>
            </View>
            <View style={tw`shrink`}>
              <T accessibilityRole="header" style={tw`text-lg font-bold text-white`}>
                Confirm Storage Deletion
              </T>
              <T style={tw`text-xs text-white/50`}>Permanently prune selected media from your server</T>
            </View>
          </View>

          <View style={tw`mt-4 rounded-xl border border-rose-500/20 bg-rose-500/10 p-3.5`}>
            <T style={tw`text-xs leading-relaxed text-rose-200`}>
              You are about to remove <T style={tw`text-xs font-bold text-rose-200`}>{selectedItems.length} movie(s)</T> and
              reclaim <T style={tw`text-xs font-bold text-white`}>{selectedFormatted}</T> of disk space.
            </T>
          </View>

          {selectedItems.some((i) => i.is_protected) && (
            <View style={tw`mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3`}>
              <T style={tw`text-xs text-amber-200`}>
                ⚠️ <T style={tw`text-xs font-bold text-amber-200`}>Warning:</T> One or more selected titles are protected
                because another household member shortlisted, favorited, or has a high match for them!
              </T>
            </View>
          )}

          <ScrollView
            style={tw`mt-4 max-h-48 rounded-lg border border-white/10 bg-black/40`}
            contentContainerStyle={tw`gap-1.5 p-3`}
            nestedScrollEnabled
          >
            {selectedItems.map((item) => (
              <View key={item.tmdb_id} style={tw`flex-row items-center justify-between gap-2`}>
                <T numberOfLines={1} style={tw`shrink text-xs text-white/80`}>
                  {item.title} {item.year ? `(${item.year})` : ''}
                </T>
                <T style={[tw`shrink-0 text-[11px] text-white/50`, mono]}>{item.size_formatted}</T>
              </View>
            ))}
          </ScrollView>

          <View style={tw`mt-4 gap-2 border-t border-white/10 pt-4`}>
            <Checkbox
              checked={deleteFiles}
              onChange={setDeleteFiles}
              label="Delete physical movie files from disk (reclaims storage)"
              labelStyle={tw`shrink text-xs text-white/70`}
            />
            <Checkbox
              checked={addImportExclusion}
              onChange={setAddImportExclusion}
              label="Add to Radarr import exclusion list (prevents re-downloading)"
              labelStyle={tw`shrink text-xs text-white/70`}
            />
          </View>

          {deleteMutation.error && <ErrorText style={tw`mt-3`}>{errorMessage(deleteMutation.error)}</ErrorText>}

          <View style={tw`mt-6 flex-row flex-wrap items-center justify-end gap-3 border-t border-white/10 pt-4`}>
            <Button variant="ghost" onPress={() => setConfirmModalOpen(false)} disabled={deleteMutation.isPending}>
              Cancel
            </Button>
            <Tap
              onPress={() => void handleBatchDelete()}
              disabled={deleteMutation.isPending}
              style={tw`rounded-lg bg-rose-600 px-4 py-2`}
              activeStyle={tw`bg-rose-700`}
            >
              <T style={tw`text-sm font-bold text-white`}>
                {deleteMutation.isPending ? 'Deleting…' : `Permanently Delete (${selectedFormatted})`}
              </T>
            </Tap>
          </View>
        </View>
      </Dialog>
      <TitleDialog tmdbId={openedTitleId} onClose={() => setOpenedTitleId(null)} />
    </View>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  const gb = mb / 1024
  return `${gb.toFixed(1)} GB`
}
