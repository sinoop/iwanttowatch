import type { Reaction } from '@iwanttowatch/api-client'
import { useEffect, useMemo, useState } from 'react'
import {
  REACTIONS,
  useBatchMarkForDeclutter,
  useBatchRadarrDownload,
  useBatchReaction,
  useBatchShortlist,
  useDeclutterMarked,
  useServerSettings,
} from './api'
import { ReactionIcon } from './RateDialog'

export function SelectModeButton({
  selecting,
  count = 0,
  onToggle,
  className = '',
}: {
  selecting: boolean
  count?: number
  onToggle: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selecting}
      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
        selecting
          ? 'border-accent/60 bg-accent/15 text-accent-strong hover:bg-accent/25'
          : 'border-white/15 bg-white/[0.04] text-white/75 hover:border-white/30 hover:bg-white/10 hover:text-white'
      } ${className}`}
      title={selecting ? 'Exit multi-select mode' : 'Select multiple films for quick actions'}
    >
      <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
        <rect x="2" y="2" width="12" height="12" rx="2.5" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M5.2 8.2l2 2 3.8-4.2" />
      </svg>
      <span>{selecting ? (count > 0 ? `Done (${count})` : 'Done') : 'Select'}</span>
    </button>
  )
}

export function SelectionCheckboxOverlay({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute top-2 left-2 z-20 flex size-6 items-center justify-center rounded-full border-2 shadow-md transition-all ${
        selected
          ? 'border-accent bg-accent text-black scale-105'
          : 'border-white/80 bg-black/65 text-transparent backdrop-blur-xs'
      }`}
    >
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 8.5l3 3 6-6.5" />
      </svg>
    </span>
  )
}

const REACTION_BUTTON_COLORS: Record<Reaction, string> = {
  loved: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25',
  liked: 'border-amber-400/35 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25',
  okay: 'border-sky-400/35 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25',
  disliked: 'border-rose-400/35 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25',
}

export function MultiSelectBar({
  selecting,
  selectedIds,
  allVisibleSelected,
  allShortlisted = false,
  shortlistScope = 'user',
  isChild = false,
  onToggleSelectAll,
  onClear,
  onClose,
  sticky = false,
}: {
  selecting: boolean
  selectedIds: number[]
  allVisibleSelected: boolean
  allShortlisted?: boolean
  shortlistScope?: 'user' | 'group'
  isChild?: boolean
  onToggleSelectAll: () => void
  onClear: () => void
  onClose: () => void
  /** Use sticky positioning inside scrollable dialogs instead of fixed viewport positioning. */
  sticky?: boolean
}) {
  if (!selecting) return null
  return (
    <MultiSelectBarInner
      selectedIds={selectedIds}
      allVisibleSelected={allVisibleSelected}
      allShortlisted={allShortlisted}
      shortlistScope={shortlistScope}
      isChild={isChild}
      onToggleSelectAll={onToggleSelectAll}
      onClear={onClear}
      onClose={onClose}
      sticky={sticky}
    />
  )
}

function MultiSelectBarInner({
  selectedIds,
  allVisibleSelected,
  allShortlisted,
  shortlistScope,
  isChild,
  onToggleSelectAll,
  onClear,
  onClose,
  sticky,
}: {
  selectedIds: number[]
  allVisibleSelected: boolean
  allShortlisted: boolean
  shortlistScope: 'user' | 'group'
  isChild: boolean
  onToggleSelectAll: () => void
  onClear: () => void
  onClose: () => void
  sticky: boolean
}) {
  const [rateOpen, setRateOpen] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const settings = useServerSettings()
  const radarrConfigured = Boolean(settings.data?.radarr.configured) && !isChild
  const markedIds = useDeclutterMarked(!isChild)

  const batchReaction = useBatchReaction()
  const batchShortlist = useBatchShortlist()
  const batchMark = useBatchMarkForDeclutter()
  const batchRadarr = useBatchRadarrDownload()

  const busy =
    batchReaction.isPending ||
    batchShortlist.isPending ||
    batchMark.isPending ||
    batchRadarr.isPending

  const allMarked = useMemo(() => {
    if (selectedIds.length === 0 || !markedIds.data) return false
    return selectedIds.every((id) => markedIds.data.has(id))
  }, [selectedIds, markedIds.data])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const count = selectedIds.length
  const filmWord = (n: number) => (n === 1 ? 'film' : 'films')

  const handleRate = (reaction: Reaction) => {
    if (count === 0) return
    setRateOpen(false)
    setNotice(null)
    const label = REACTIONS.find((r) => r.value === reaction)?.ratedLabel ?? reaction
    batchReaction.mutate(
      { tmdbIds: selectedIds, reaction, watched: true },
      {
        onSuccess: (res) => {
          const msg =
            res.failed_count > 0
              ? `Rated ${res.updated_count} ${filmWord(res.updated_count)} as ${label} (${res.failed_count} failed)`
              : `Rated ${res.updated_count} ${filmWord(res.updated_count)} as ${label}`
          setNotice({ kind: res.failed_count > 0 ? 'error' : 'ok', text: msg })
          onClear()
        },
        onError: (err) => setNotice({ kind: 'error', text: err.message }),
      },
    )
  }

  const handleShortlist = () => {
    if (count === 0) return
    setRateOpen(false)
    setNotice(null)
    const save = !allShortlisted
    batchShortlist.mutate(
      { tmdbIds: selectedIds, save, scope: shortlistScope },
      {
        onSuccess: (res) => {
          const target = shortlistScope === 'group' ? 'group shortlist' : 'shortlist'
          const verb = save ? 'Added' : 'Removed'
          const prep = save ? 'to' : 'from'
          const msg =
            res.failed_count > 0
              ? `${verb} ${res.updated_count} ${filmWord(res.updated_count)} ${prep} ${target} (${res.failed_count} failed)`
              : `${verb} ${res.updated_count} ${filmWord(res.updated_count)} ${prep} ${target}`
          setNotice({ kind: res.failed_count > 0 ? 'error' : 'ok', text: msg })
          onClear()
        },
        onError: (err) => setNotice({ kind: 'error', text: err.message }),
      },
    )
  }

  const handleMarkForDeletion = () => {
    if (count === 0) return
    setRateOpen(false)
    setNotice(null)
    const marked = !allMarked
    batchMark.mutate(
      { tmdbIds: selectedIds, marked },
      {
        onSuccess: () => {
          setNotice({
            kind: 'ok',
            text: marked
              ? `Marked ${count} ${filmWord(count)} for deletion in Declutter`
              : `Unmarked ${count} ${filmWord(count)} for deletion`,
          })
          onClear()
        },
        onError: (err) => setNotice({ kind: 'error', text: err.message }),
      },
    )
  }

  const handleRadarr = () => {
    if (count === 0) return
    setRateOpen(false)
    setNotice(null)
    batchRadarr.mutate(
      { tmdbIds: selectedIds },
      {
        onSuccess: (res) => {
          const msg =
            res.failed_count > 0
              ? `Queued ${res.queued_count} ${filmWord(res.queued_count)} in Radarr (${res.failed_count} failed)`
              : `Queued ${res.queued_count} ${filmWord(res.queued_count)} in Radarr`
          setNotice({ kind: res.failed_count > 0 ? 'error' : 'ok', text: msg })
          onClear()
        },
        onError: (err) => setNotice({ kind: 'error', text: err.message }),
      },
    )
  }

  const containerClass = sticky
    ? 'sticky bottom-3 z-30 mx-auto mt-4 w-full max-w-2xl px-2'
    : 'fixed bottom-4 left-1/2 z-40 w-[calc(100%-1.5rem)] max-w-3xl -translate-x-1/2'

  return (
    <div className={containerClass} role="region" aria-label="Bulk actions">
      {notice && (
        <div
          role="status"
          className={`mb-2 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium shadow-lg backdrop-blur-md ${
            notice.kind === 'error'
              ? 'border-rose-500/40 bg-rose-950/90 text-rose-200'
              : 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="cursor-pointer text-white/60 hover:text-white"
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}

      {rateOpen && count > 0 && (
        <div className="mb-2 flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-white/15 bg-[#12151f]/95 p-2.5 shadow-2xl backdrop-blur-md">
          <span className="px-1 text-xs font-medium text-white/60">Rate {count} {filmWord(count)}:</span>
          {REACTIONS.slice()
            .reverse()
            .map((r) => (
              <button
                key={r.value}
                type="button"
                disabled={busy}
                onClick={() => handleRate(r.value)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${REACTION_BUTTON_COLORS[r.value]}`}
              >
                <ReactionIcon reaction={r.value} className="size-3.5" />
                <span>{r.ratedLabel}</span>
              </button>
            ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/15 bg-[#12151f]/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-xs font-bold text-accent-strong">
            {count} selected
          </span>
          <button
            type="button"
            onClick={onToggleSelectAll}
            disabled={busy}
            className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            {allVisibleSelected ? 'Deselect all' : 'Select all'}
          </button>
          {count > 0 && (
            <button
              type="button"
              onClick={onClear}
              disabled={busy}
              className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              Clear
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Rate */}
          <button
            type="button"
            disabled={count === 0 || busy}
            onClick={() => setRateOpen((o) => !o)}
            aria-expanded={rateOpen}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              rateOpen
                ? 'border-accent/60 bg-accent/20 text-accent-strong'
                : 'border-white/15 bg-white/8 text-white hover:bg-white/15'
            }`}
          >
            <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.8z"
              />
            </svg>
            <span>{batchReaction.isPending ? 'Rating…' : 'Rate'}</span>
          </button>

          {/* Shortlist */}
          <button
            type="button"
            disabled={count === 0 || busy}
            onClick={handleShortlist}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/12 px-2.5 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <svg
              viewBox="0 0 16 16"
              className="size-3.5"
              fill={allShortlisted ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth={1.7}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 2.5h9v11.5L8 11l-4.5 3V2.5z" />
            </svg>
            <span>
              {batchShortlist.isPending
                ? 'Saving…'
                : allShortlisted
                  ? 'Unshortlist'
                  : 'Shortlist'}
            </span>
          </button>

          {/* Mark for deletion */}
          {!isChild && (
            <button
              type="button"
              disabled={count === 0 || busy}
              onClick={handleMarkForDeletion}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/12 px-2.5 py-1.5 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M2.5 4.5h11M6 4.5V3a1 1 0 011-1h2a1 1 0 011 1v1.5m-6.5 0l.7 8.5a1 1 0 001 .9h4.6a1 1 0 001-.9l.7-8.5"
                />
              </svg>
              <span>
                {batchMark.isPending
                  ? 'Marking…'
                  : allMarked
                    ? 'Unmark deletion'
                    : 'Mark for deletion'}
              </span>
            </button>
          )}

          {/* Download in Radarr */}
          {radarrConfigured && (
            <button
              type="button"
              disabled={count === 0 || busy}
              onClick={handleRadarr}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 py-1.5 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 2.5v7.5m0 0l-3-3m3 3l3-3M2.5 12.5h11" />
              </svg>
              <span>{batchRadarr.isPending ? 'Queuing…' : 'Radarr'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="ml-0.5 flex size-7 cursor-pointer items-center justify-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white"
            aria-label="Exit multi-select mode"
            title="Exit selection mode (Esc)"
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  )
}
