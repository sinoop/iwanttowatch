import type { DeclutterCandidateItem } from '@iwanttowatch/api-client'
import { useState } from 'react'
import { Link } from 'react-router'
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
import TitleDialog from '../TitleDialog'
import { Button, ErrorText, Poster } from '../ui'

const CATEGORY_OPTIONS = [
  { id: 'marked', label: 'Marked for Deletion', color: 'text-red-300 bg-red-500/15 border-red-500/30' },
  { id: 'low_quality', label: 'Low Quality (<720p / CAM)', color: 'text-orange-400 bg-orange-500/10 border-orange-500/20' },
  { id: 'unplayable', label: 'Unplayable in Jellyfin', color: 'text-purple-400 bg-purple-500/10 border-purple-500/20' },
  { id: 'disliked', label: 'Watched & Disliked', color: 'text-rose-400 bg-rose-500/10 border-rose-500/20' },
  { id: 'abandoned', label: 'Abandoned Play', color: 'text-amber-400 bg-amber-500/10 border-amber-500/20' },
  { id: 'redundant_streamable', label: 'Streaming Redundant', color: 'text-indigo-400 bg-indigo-500/10 border-indigo-500/20' },
  { id: 'low_match', label: 'Low Taste Match', color: 'text-sky-400 bg-sky-500/10 border-sky-500/20' },
  { id: 'low_interest', label: 'Low Interest', color: 'text-slate-300 bg-slate-500/10 border-slate-500/20' },
] as const

export function DeclutterSettings() {
  const settings = useServerSettings()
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
  const jellyfinConfigured =
    Boolean(settings.data?.jellyfin?.url) || (data?.jellyfin_configured ?? false)

  const isLowQualityItem = (item: DeclutterCandidateItem) =>
    item.category === 'low_quality' || (item.categories?.includes('low_quality') ?? false)
  const nonProtected = items.filter((i) => !i.is_protected).map((i) => i.tmdb_id)
  const markedIds = items.filter((i) => i.is_marked).map((i) => i.tmdb_id)
  const lowQualityIds = items.filter(isLowQualityItem).map((i) => i.tmdb_id)
  const allSafeSelected =
    nonProtected.length > 0 && nonProtected.every((id) => selectedIds.includes(id))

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
    setSelectedIds((prev) =>
      prev.includes(tmdbId) ? prev.filter((id) => id !== tmdbId) : [...prev, tmdbId],
    )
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
        res.updated_profile_count > 0
          ? ` (updated quality profile on ${res.updated_profile_count})`
          : ''
      setActionSuccess(
        `Triggered Radarr upgrade search for ${res.upgraded_count} movie(s)${profileNote}.`,
      )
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
      setActionSuccess(
        `Reclaimed ${res.freed_formatted} by removing ${res.deleted_count} movie(s) from Radarr and disk!`,
      )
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
        currentlyIgnored
          ? 'Movie restored to declutter analysis.'
          : 'Movie whitelisted. It will not be suggested for deletion.',
      )
    } catch (err) {
      console.error(err)
    }
  }

  return (
    <div className="space-y-6">
      {/* Reclaim KPI Banner */}
      <section className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.04] to-transparent p-6 shadow-xl backdrop-blur-sm">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-lg bg-accent/20 text-accent font-bold text-sm">
                🧹
              </span>
              <h2 className="text-xl font-bold text-white tracking-tight">Declutter Assistant</h2>
            </div>
            <p className="mt-1.5 max-w-xl text-sm text-white/60 leading-relaxed">
              Identifies movies in your Jellyfin and Radarr storage that you disliked, abandoned, or haven't watched,
              unplayable or missing media files, as well as films now streaming on your subscriptions. Guarded by multi-user household taste protection.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 sm:flex-col sm:items-end sm:gap-2">
            <div className="rounded-xl border border-accent/20 bg-accent/10 px-4 py-2.5 text-right">
              <span className="block text-xs font-medium uppercase tracking-wider text-accent-strong">
                Space Reclaimable
              </span>
              <span className="text-2xl font-black text-white sm:text-3xl">
                {data?.reclaimable_formatted ?? '0 B'}
              </span>
            </div>
            {data && data.protected_count > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300 border border-amber-500/30">
                🛡️ {data.protected_count} household protected
              </span>
            )}
          </div>
        </div>

        {!radarrConfigured && (
          <div className="mt-6 flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
            <span>
              Radarr is not connected. Connect Radarr to measure exact file sizes on disk and trigger automated file deletions.
            </span>
            <Link
              to="/settings/integrations/radarr"
              className="ml-4 shrink-0 rounded-lg bg-amber-500/20 px-3 py-1.5 font-semibold text-amber-100 hover:bg-amber-500/30"
            >
              Connect Radarr →
            </Link>
          </div>
        )}

        {!jellyfinConfigured && radarrConfigured && (
          <div className="mt-4 flex items-center justify-between rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-4 text-xs text-indigo-200">
            <span>
              Jellyfin is not connected. Connect Jellyfin to detect unplayable or missing media files and sync playback history.
            </span>
            <Link
              to="/settings/integrations/jellyfin"
              className="ml-4 shrink-0 rounded-lg bg-indigo-500/20 px-3 py-1.5 font-semibold text-indigo-100 hover:bg-indigo-500/30"
            >
              Connect Jellyfin →
            </Link>
          </div>
        )}
      </section>

      {/* Success / Error Banners */}
      {actionSuccess && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">
          <span>✓ {actionSuccess}</span>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-xs text-emerald-300 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}
      {actionError && (
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <span>⚠️ {actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs text-rose-300 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Category Filter & Whitelist Options */}
      <div className="space-y-3 rounded-xl border border-white/10 bg-white/[0.02] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-white/50">
              Filter by category:
            </span>
            {selectedCategories.length >= 2 && (
              <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#12161f] p-0.5 text-xs">
                <span className="px-2 text-[11px] font-medium text-white/40">Combine:</span>
                <button
                  type="button"
                  onClick={() => setCategoriesMode('all')}
                  className={`cursor-pointer rounded-md px-2 py-0.5 text-xs font-semibold transition ${
                    categoriesMode === 'all'
                      ? 'bg-accent text-white shadow-sm'
                      : 'text-white/60 hover:text-white'
                  }`}
                  title="Show movies matching ALL of the selected categories (AND)"
                >
                  ALL (AND)
                </button>
                <button
                  type="button"
                  onClick={() => setCategoriesMode('any')}
                  className={`cursor-pointer rounded-md px-2 py-0.5 text-xs font-semibold transition ${
                    categoriesMode === 'any'
                      ? 'bg-accent text-white shadow-sm'
                      : 'text-white/60 hover:text-white'
                  }`}
                  title="Show movies matching ANY of the selected categories (OR)"
                >
                  ANY (OR)
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="declutter-whitelist-filter" className="font-medium text-white/50">
              Whitelist:
            </label>
            <select
              id="declutter-whitelist-filter"
              value={whitelistFilter}
              onChange={(e) => {
                setWhitelistFilter(e.target.value as DeclutterWhitelistFilter)
                setSelectedIds([])
              }}
              className="cursor-pointer rounded-lg border border-white/10 bg-[#12161f] px-3 py-1.5 text-xs font-semibold text-white transition focus:border-accent focus:outline-none"
            >
              <option value="hide" className="bg-[#151922] text-white">
                Actionable only (hide whitelisted)
              </option>
              <option value="only" className="bg-[#151922] text-white">
                Whitelisted only {whitelistedCount > 0 ? `(${whitelistedCount}${whitelistedBytes && whitelistedBytes !== '0 B' ? ` · ${whitelistedBytes}` : ''})` : ''}
              </option>
              <option value="all" className="bg-[#151922] text-white">
                Include whitelisted
              </option>
            </select>
          </div>
        </div>

        {/* Combinable Category Chips */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => toggleCategory('all')}
            className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-medium transition ${
              selectedCategories.length === 0
                ? 'border-accent/40 bg-accent/20 text-accent font-semibold shadow-sm'
                : 'border-white/10 bg-white/[0.03] text-white/70 hover:bg-white/[0.08] hover:border-white/20'
            }`}
          >
            <span>All Categories</span>
            <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px] font-mono text-white/70">
              {data?.total_candidates ?? 0}
            </span>
          </button>

          {CATEGORY_OPTIONS.map((cat) => {
            const isSelected = selectedCategories.includes(cat.id)
            const count = data?.categories_summary[cat.id]?.count ?? 0
            const formattedBytes = data?.categories_summary[cat.id]?.formatted
            const sizeSuffix =
              formattedBytes && formattedBytes !== '0 B' ? ` · ${formattedBytes}` : ''

            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => toggleCategory(cat.id)}
                className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  isSelected
                    ? `${cat.color} ring-1 ring-white/20 font-semibold shadow-sm brightness-110`
                    : 'border-white/10 bg-white/[0.03] text-white/70 hover:bg-white/[0.08] hover:border-white/20'
                }`}
                title={`Toggle ${cat.label}${sizeSuffix}`}
              >
                {isSelected && <span className="text-[11px]">✓</span>}
                <span>{cat.label}</span>
                <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px] font-mono text-white/70">
                  {count}
                </span>
              </button>
            )
          })}
        </div>

        {/* Active Filter Tags */}
        {(selectedCategories.length > 0 || whitelistFilter !== 'hide') && (
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/5 text-xs text-white/60">
            <span className="text-[11px] text-white/40 font-medium">Active:</span>
            {selectedCategories.map((catId) => {
              const meta = CATEGORY_OPTIONS.find((c) => c.id === catId)
              return (
                <span
                  key={catId}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                    meta?.color ?? 'text-white/70 border-white/10 bg-white/5'
                  }`}
                >
                  <span>{meta?.label ?? catId}</span>
                  <button
                    type="button"
                    onClick={() => toggleCategory(catId)}
                    className="cursor-pointer text-white/40 hover:text-white"
                    title={`Remove ${meta?.label ?? catId} filter`}
                    aria-label={`Remove ${meta?.label ?? catId} filter`}
                  >
                    ✕
                  </button>
                </span>
              )
            })}
            {whitelistFilter !== 'hide' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <span>{whitelistFilter === 'only' ? '🛡️ Whitelisted only' : '🛡️ Including whitelisted'}</span>
                <button
                  type="button"
                  onClick={() => setWhitelistFilter('hide')}
                  className="cursor-pointer text-white/40 hover:text-white"
                  title="Reset to actionable only"
                  aria-label="Reset to actionable only"
                >
                  ✕
                </button>
              </span>
            )}
            {selectedCategories.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedCategories([])
                  setSelectedIds([])
                }}
                className="cursor-pointer text-[11px] text-white/40 hover:text-white underline underline-offset-2 ml-1"
              >
                Clear categories
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bulk Action Bar */}
      {items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
          <div className="flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={allSafeSelected}
              onChange={handleSelectAll}
              disabled={nonProtected.length === 0}
              className="size-4 rounded border-white/20 bg-black/40 text-accent focus:ring-accent/40"
              title={allSafeSelected ? 'Clear selection' : 'Select all safe (unprotected) candidates'}
            />
            <span className="text-white/80">
              {selectedIds.length > 0 ? (
                <>
                  <strong className="text-white">{selectedIds.length}</strong> selected (
                  <span className="text-accent font-semibold">{selectedFormatted}</span>)
                  {selectedItems.some((i) => i.is_protected) && (
                    <span className="ml-2 inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300 border border-amber-500/30">
                      ⚠️ Includes protected
                    </span>
                  )}
                </>
              ) : (
                <>
                  Select safe candidates to clean{' '}
                  {items.some((i) => i.is_protected) && (
                    <span className="text-xs text-white/40">
                      ({nonProtected.length} safe, {items.length - nonProtected.length} protected excluded)
                    </span>
                  )}
                </>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lowQualityIds.length > 0 && (
              <Button
                variant="ghost"
                onClick={() => setSelectedIds(lowQualityIds)}
                className="px-3 py-1.5 text-xs text-orange-300 hover:bg-orange-500/15 hover:text-orange-100"
                title="Select all low-quality movies (including household-protected ones) to upgrade in Radarr"
              >
                Select low quality ({lowQualityIds.length})
              </Button>
            )}
            {markedIds.length > 0 && (
              <Button
                variant="ghost"
                onClick={() => setSelectedIds(markedIds)}
                className="px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/15 hover:text-red-100"
                title="Select every film household members marked for deletion from My Taste or a film's pop-up"
              >
                Select marked ({markedIds.length})
              </Button>
            )}
            {selectedIds.length > 0 && (
              <Button
                variant="ghost"
                onClick={() => setSelectedIds([])}
                className="px-3 py-1.5 text-xs text-white/60 hover:text-white"
              >
                Clear selection
              </Button>
            )}
            {selectedLowQualityIds.length > 0 && (
              <Button
                disabled={!radarrConfigured || upgradeMutation.isPending}
                onClick={() => void handleUpgrade(selectedLowQualityIds)}
                className="bg-sky-600 hover:bg-sky-700 text-white text-xs px-3.5 py-1.5 font-semibold"
                title="Monitor selected low-quality movies and trigger a Radarr search for higher-quality releases"
              >
                {upgradeMutation.isPending
                  ? 'Searching Radarr…'
                  : `Upgrade selected (${selectedLowQualityIds.length})`}
              </Button>
            )}
            <Button
              disabled={selectedIds.length === 0 || !radarrConfigured}
              onClick={() => setConfirmModalOpen(true)}
              className="bg-rose-500 hover:bg-rose-600 text-white text-xs px-3.5 py-1.5 font-semibold"
            >
              Clean selected ({selectedFormatted})
            </Button>
          </div>
        </div>
      )}

      {/* Candidate List */}
      {candidates.isPending ? (
        <div className="flex h-48 items-center justify-center text-sm text-white/50">
          Scanning library and analyzing taste signals…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 p-12 text-center text-sm text-white/60">
          <span className="block text-4xl mb-3">✨</span>
          <p className="font-semibold text-white">Your library is in great shape!</p>
          <p className="mt-1 text-white/50 max-w-md mx-auto">
            {whitelistFilter === 'only'
              ? 'No whitelisted movies found. Movies you choose to "Keep / Whitelist" will be preserved here and excluded from deletion suggestions.'
              : selectedCategories.length === 1 && selectedCategories[0] === 'marked'
                ? 'No films are marked for deletion. Anyone in the household can mark films with "Delete later" in a film\'s pop-up or the trash button on My Taste, and they show up here for you to review.'
                : selectedCategories.length > 1
                ? `No movies match the combined filter (${selectedCategories.map((c) => CATEGORY_OPTIONS.find((o) => o.id === c)?.label ?? c).join(categoriesMode === 'all' ? ' + ' : ' or ')}).`
                : selectedCategories.length === 1 && selectedCategories[0] === 'low_quality'
                  ? 'No low quality or CAM releases found. Movies in your library meet quality standards (≥ 720p, non-CAM).'
                  : selectedCategories.length === 1 && selectedCategories[0] === 'unplayable'
                    ? 'No unplayable or missing items found. All downloaded movies in Radarr are recognized and playable in Jellyfin.'
                    : 'No prune candidates found for this selection. Movies in your library have positive taste affinity or are cherished by household members.'}
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-1 lg:grid-cols-2">
          {items.map((item) => {
            const isSelected = selectedIds.includes(item.tmdb_id)
            const itemCategories =
              item.categories && item.categories.length > 0 ? item.categories : [item.category]

            return (
              <div
                key={item.tmdb_id}
                className={`relative flex gap-3.5 sm:gap-4 rounded-xl border p-3.5 sm:p-4 transition-all overflow-hidden ${
                  item.is_protected
                    ? 'border-amber-500/30 bg-amber-500/[0.03]'
                    : isSelected
                      ? 'border-accent/40 bg-accent/[0.04]'
                      : 'border-white/10 bg-white/[0.02] hover:border-white/20'
                }`}
              >
                {/* Poster with overlay checkbox */}
                <div className="relative shrink-0 w-16 sm:w-20 self-start">
                  <button
                    type="button"
                    onClick={() => setOpenedTitleId(item.tmdb_id)}
                    className="group block w-full text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
                    aria-label={`View details for ${item.title}`}
                  >
                    <Poster
                      path={item.poster_path}
                      title={item.title}
                      className="transition-shadow group-hover:ring-2 group-hover:ring-accent"
                    />
                  </button>
                  <label
                    className="absolute top-1.5 left-1.5 z-10 flex items-center justify-center size-5 rounded bg-black/80 backdrop-blur-sm border border-white/30 cursor-pointer hover:border-white/60 transition-colors shadow-sm"
                    title={isSelected ? 'Deselect movie' : 'Select movie'}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(item.tmdb_id)}
                      className="size-3.5 rounded border-white/20 bg-black/60 text-accent focus:ring-accent/40"
                    />
                  </label>
                </div>

                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div className="min-w-0">
                    {/* Top meta row: Category pill on the left, Reclaimable Size on the right */}
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        {itemCategories.map((catId) => {
                          const catMeta = CATEGORY_OPTIONS.find((t) => t.id === catId)
                          if (!catMeta) return null
                          return (
                            <span
                              key={catId}
                              className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-semibold truncate ${catMeta.color}`}
                            >
                              {catMeta.label}
                            </span>
                          )
                        })}
                        {item.is_ignored && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 shrink-0">
                            <span>🛡️</span>
                            <span>Whitelisted</span>
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-bold text-accent font-mono">
                        {item.size_formatted}
                      </span>
                    </div>

                    {/* Movie Title: full width, readable, wraps cleanly without clipping */}
                    <h3 className="font-bold text-white text-base leading-snug break-words">
                      <button
                        type="button"
                        onClick={() => setOpenedTitleId(item.tmdb_id)}
                        className="cursor-pointer text-left hover:text-accent transition-colors focus-visible:outline-none focus-visible:underline"
                        title={item.title}
                      >
                        {item.title}
                      </button>
                    </h3>

                    {/* Subtitle details: Year, Language, IMDb badge, Match % */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-xs text-white/50">
                      {item.year && <span>{item.year}</span>}
                      {item.original_language && (
                        <span className="uppercase font-medium">{item.original_language}</span>
                      )}
                      {item.imdb_rating && (
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-400">
                          ★ {item.imdb_rating.toFixed(1)}
                        </span>
                      )}
                      {item.match_pct !== null && (
                        <span className="text-white/70">Match {item.match_pct}%</span>
                      )}
                    </div>

                    {/* Reasons list */}
                    <div className="mt-2.5 space-y-1">
                      {item.reasons.map((reason, idx) => (
                        <p key={idx} className="flex items-start gap-1.5 text-xs text-white/70 leading-relaxed">
                          <span className="text-rose-400 font-bold shrink-0 mt-0.5">•</span>
                          <span className="break-words">{reason}</span>
                        </p>
                      ))}
                    </div>

                    {/* Household Protection Guardrail */}
                    {item.is_protected && (
                      <div className="mt-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">
                        <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                          <span>🛡️</span>
                          <span>Household Protected</span>
                        </div>
                        <ul className="mt-1 list-disc pl-4 text-[11px] text-amber-100/80 space-y-0.5">
                          {item.protection_reasons.map((pr, idx) => (
                            <li key={idx} className="break-words">{pr}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleToggleIgnore(item.tmdb_id, item.is_ignored)}
                        className="text-white/50 underline-offset-2 hover:text-white hover:underline transition-colors"
                      >
                        {item.is_ignored ? 'Un-whitelist' : 'Keep / Whitelist'}
                      </button>
                      {item.is_marked && (
                        <button
                          type="button"
                          disabled={markMutation.isPending}
                          onClick={() =>
                            markMutation.mutate({ tmdbId: item.tmdb_id, marked: false, forEveryone: true })
                          }
                          title={`Turn down the request from ${item.marked_by?.join(', ')}`}
                          className="text-white/50 underline-offset-2 hover:text-white hover:underline transition-colors"
                        >
                          Unmark
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {isLowQualityItem(item) && (
                        <Button
                          variant="ghost"
                          disabled={!radarrConfigured || upgradeMutation.isPending}
                          onClick={() => void handleUpgrade([item.tmdb_id])}
                          className="px-2.5 py-1 text-xs text-sky-300 hover:bg-sky-500/15 hover:text-sky-100"
                          title="Ensure monitored in Radarr and search for a higher-quality release"
                        >
                          {upgradedIds.includes(item.tmdb_id)
                            ? '✓ Upgrade queued'
                            : 'Upgrade in Radarr'}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        disabled={!radarrConfigured || deleteMutation.isPending}
                        onClick={() => handleSingleDelete(item)}
                        className="px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/15 hover:text-rose-100"
                      >
                        Delete from Radarr
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#121216] p-6 shadow-2xl">
            <div className="flex items-center gap-3 text-rose-400">
              <span className="flex size-9 items-center justify-center rounded-xl bg-rose-500/20 text-lg">
                ⚠️
              </span>
              <div>
                <h3 className="text-lg font-bold text-white">Confirm Storage Deletion</h3>
                <p className="text-xs text-white/50">
                  Permanently prune selected media from your server
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-rose-500/20 bg-rose-500/10 p-3.5 text-xs text-rose-200 leading-relaxed">
              You are about to remove <strong>{selectedItems.length} movie(s)</strong> and reclaim{' '}
              <strong className="text-white">{selectedFormatted}</strong> of disk space.
            </div>

            {selectedItems.some((i) => i.is_protected) && (
              <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                ⚠️ <strong>Warning:</strong> One or more selected titles are protected because another household
                member shortlisted, favorited, or has a high match for them!
              </div>
            )}

            <div className="mt-4 max-h-48 overflow-y-auto rounded-lg border border-white/10 bg-black/40 p-3 text-xs space-y-1.5 scrollbar-thin">
              {selectedItems.map((item) => (
                <div key={item.tmdb_id} className="flex items-center justify-between gap-2 text-white/80">
                  <span className="truncate">
                    {item.title} {item.year ? `(${item.year})` : ''}
                  </span>
                  <span className="shrink-0 text-white/50 font-mono text-[11px]">
                    {item.size_formatted}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-2 border-t border-white/10 pt-4 text-xs text-white/70">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteFiles}
                  onChange={(e) => setDeleteFiles(e.target.checked)}
                  className="size-4 rounded border-white/20 bg-black/40 text-rose-500 focus:ring-rose-500/40"
                />
                <span>Delete physical movie files from disk (reclaims storage)</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={addImportExclusion}
                  onChange={(e) => setAddImportExclusion(e.target.checked)}
                  className="size-4 rounded border-white/20 bg-black/40 text-accent focus:ring-accent/40"
                />
                <span>Add to Radarr import exclusion list (prevents re-downloading)</span>
              </label>
            </div>

            {deleteMutation.error && (
              <div className="mt-3">
                <ErrorText>{errorMessage(deleteMutation.error)}</ErrorText>
              </div>
            )}

            <div className="mt-6 flex items-center justify-end gap-3 border-t border-white/10 pt-4">
              <Button
                variant="ghost"
                onClick={() => setConfirmModalOpen(false)}
                disabled={deleteMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                onClick={handleBatchDelete}
                disabled={deleteMutation.isPending}
                className="bg-rose-600 hover:bg-rose-700 text-white font-bold px-4 py-2"
              >
                {deleteMutation.isPending ? 'Deleting…' : `Permanently Delete (${selectedFormatted})`}
              </Button>
            </div>
          </div>
        </div>
      )}
      <TitleDialog tmdbId={openedTitleId} onClose={() => setOpenedTitleId(null)} />
    </div>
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
