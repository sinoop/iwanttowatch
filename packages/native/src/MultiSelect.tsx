import type { Reaction } from '@iwanttowatch/api-client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import Svg, { Path, Rect } from 'react-native-svg'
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
import { tw } from './tw'
import { T, Tap } from './ui'

export function useMultiSelect(visibleIds: number[]) {
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())

  const exitSelection = useCallback(() => {
    setSelecting(false)
    setSelected(new Set())
  }, [])

  const toggleSelecting = useCallback(() => {
    setSelecting((prev) => {
      if (prev) {
        setSelected(new Set())
        return false
      }
      return true
    })
  }, [])

  const toggleItem = useCallback((tmdbId: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(tmdbId)) next.delete(tmdbId)
      else next.add(tmdbId)
      return next
    })
  }, [])

  const enterAndSelect = useCallback((tmdbId: number) => {
    setSelecting(true)
    setSelected((prev) => {
      const next = new Set(prev)
      next.add(tmdbId)
      return next
    })
  }, [])

  const allVisibleSelected = useMemo(
    () => visibleIds.length > 0 && visibleIds.every((id) => selected.has(id)),
    [visibleIds, selected],
  )

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (visibleIds.length > 0 && visibleIds.every((id) => prev.has(id))) {
        const next = new Set(prev)
        for (const id of visibleIds) next.delete(id)
        return next
      }
      const next = new Set(prev)
      for (const id of visibleIds) next.add(id)
      return next
    })
  }, [visibleIds])

  const clearSelection = useCallback(() => {
    setSelected(new Set())
  }, [])

  const selectedIds = useMemo(() => Array.from(selected), [selected])

  return {
    selecting,
    selected,
    selectedIds,
    allVisibleSelected,
    toggleSelecting,
    exitSelection,
    toggleItem,
    enterAndSelect,
    toggleSelectAll,
    clearSelection,
  }
}

export function SelectModeButton({
  selecting,
  count = 0,
  onToggle,
}: {
  selecting: boolean
  count?: number
  onToggle: () => void
}) {
  return (
    <Tap
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={selecting ? 'Exit multi-select mode' : 'Select multiple films'}
      style={tw.style(
        'flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1.5',
        selecting ? 'border-accent/60 bg-accent/15' : 'border-white/15 bg-white/5',
      )}
    >
      <Svg width={14} height={14} viewBox="0 0 16 16" fill="none">
        <Rect
          x={2}
          y={2}
          width={12}
          height={12}
          rx={2.5}
          stroke={selecting ? '#fbbf24' : 'rgba(255,255,255,0.75)'}
          strokeWidth={1.7}
        />
        <Path
          d="M5.2 8.2l2 2 3.8-4.2"
          stroke={selecting ? '#fbbf24' : 'rgba(255,255,255,0.75)'}
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
      <T style={tw.style('text-xs font-medium', selecting ? 'text-accent-strong' : 'text-white/80')}>
        {selecting ? (count > 0 ? `Done (${count})` : 'Done') : 'Select'}
      </T>
    </Tap>
  )
}

export function SelectionCheckboxOverlay({ selected }: { selected: boolean }) {
  return (
    <View
      pointerEvents="none"
      style={tw.style(
        'absolute top-2 left-2 z-20 h-6 w-6 items-center justify-center rounded-full border-2',
        selected ? 'border-accent bg-accent' : 'border-white/80 bg-black/65',
      )}
    >
      {selected && (
        <Svg width={13} height={13} viewBox="0 0 16 16" fill="none">
          <Path
            d="M3.5 8.5l3 3 6-6.5"
            stroke="#000000"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      )}
    </View>
  )
}

const REACTION_COLORS: Record<Reaction, { border: string; bg: string; text: string }> = {
  loved: { border: 'border-emerald-400/40', bg: 'bg-emerald-500/15', text: 'text-emerald-300' },
  liked: { border: 'border-amber-400/40', bg: 'bg-amber-500/15', text: 'text-amber-300' },
  okay: { border: 'border-sky-400/40', bg: 'bg-sky-500/15', text: 'text-sky-300' },
  disliked: { border: 'border-rose-400/40', bg: 'bg-rose-500/15', text: 'text-rose-300' },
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
}: {
  selectedIds: number[]
  allVisibleSelected: boolean
  allShortlisted: boolean
  shortlistScope: 'user' | 'group'
  isChild: boolean
  onToggleSelectAll: () => void
  onClear: () => void
  onClose: () => void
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
    const timer = setTimeout(() => setNotice(null), 4500)
    return () => clearTimeout(timer)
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

  return (
    <View style={tw`mt-3 mb-2 rounded-2xl border border-white/15 bg-[#12151f] p-3`}>
      {notice && (
        <View
          style={tw.style(
            'mb-2 flex-row items-center justify-between gap-2 rounded-xl border px-3 py-2',
            notice.kind === 'error'
              ? 'border-rose-500/40 bg-rose-950/90'
              : 'border-emerald-500/40 bg-emerald-950/90',
          )}
        >
          <T
            style={tw.style(
              'flex-1 text-xs font-medium',
              notice.kind === 'error' ? 'text-rose-200' : 'text-emerald-200',
            )}
          >
            {notice.text}
          </T>
          <Tap onPress={() => setNotice(null)} accessibilityLabel="Dismiss">
            <T style={tw`text-sm text-white/60`}>×</T>
          </Tap>
        </View>
      )}

      {rateOpen && count > 0 && (
        <View style={tw`mb-2.5 flex-row flex-wrap items-center gap-2 border-b border-white/10 pb-2.5`}>
          {REACTIONS.slice()
            .reverse()
            .map((r) => {
              const colors = REACTION_COLORS[r.value]
              return (
                <Tap
                  key={r.value}
                  disabled={busy}
                  onPress={() => handleRate(r.value)}
                  style={tw.style(
                    'flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1.5',
                    colors.border,
                    colors.bg,
                    busy && 'opacity-50',
                  )}
                >
                  <ReactionIcon reaction={r.value} size={14} />
                  <T style={tw.style('text-xs font-semibold', colors.text)}>{r.ratedLabel}</T>
                </Tap>
              )
            })}
        </View>
      )}

      <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
        <View style={tw`flex-row items-center gap-2`}>
          <View style={tw`rounded-full bg-accent/20 px-2.5 py-0.5`}>
            <T style={tw`text-xs font-bold text-accent-strong`}>{count} selected</T>
          </View>
          <Tap onPress={onToggleSelectAll} disabled={busy} style={tw`rounded-md px-2 py-1`}>
            <T style={tw`text-xs font-medium text-white/75`}>
              {allVisibleSelected ? 'Deselect all' : 'Select all'}
            </T>
          </Tap>
          {count > 0 && (
            <Tap onPress={onClear} disabled={busy} style={tw`rounded-md px-2 py-1`}>
              <T style={tw`text-xs font-medium text-white/55`}>Clear</T>
            </Tap>
          )}
        </View>

        <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
          <Tap
            disabled={count === 0 || busy}
            onPress={() => setRateOpen((o) => !o)}
            style={tw.style(
              'flex-row items-center gap-1 rounded-lg border px-2.5 py-1.5',
              rateOpen ? 'border-accent/60 bg-accent/20' : 'border-white/15 bg-white/10',
              (count === 0 || busy) && 'opacity-40',
            )}
          >
            <T style={tw.style('text-xs font-semibold', rateOpen ? 'text-accent-strong' : 'text-white')}>
              {batchReaction.isPending ? 'Rating…' : 'Rate'}
            </T>
          </Tap>

          <Tap
            disabled={count === 0 || busy}
            onPress={handleShortlist}
            style={tw.style(
              'flex-row items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/15 px-2.5 py-1.5',
              (count === 0 || busy) && 'opacity-40',
            )}
          >
            <T style={tw`text-xs font-semibold text-amber-200`}>
              {batchShortlist.isPending ? 'Saving…' : allShortlisted ? 'Unshortlist' : 'Shortlist'}
            </T>
          </Tap>

          {!isChild && (
            <Tap
              disabled={count === 0 || busy}
              onPress={handleMarkForDeletion}
              style={tw.style(
                'flex-row items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-1.5',
                (count === 0 || busy) && 'opacity-40',
              )}
            >
              <T style={tw`text-xs font-semibold text-rose-200`}>
                {batchMark.isPending ? 'Marking…' : allMarked ? 'Unmark deletion' : 'Mark for deletion'}
              </T>
            </Tap>
          )}

          {radarrConfigured && (
            <Tap
              disabled={count === 0 || busy}
              onPress={handleRadarr}
              style={tw.style(
                'flex-row items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1.5',
                (count === 0 || busy) && 'opacity-40',
              )}
            >
              <T style={tw`text-xs font-semibold text-sky-200`}>
                {batchRadarr.isPending ? 'Queuing…' : 'Radarr'}
              </T>
            </Tap>
          )}

          <Tap onPress={onClose} accessibilityLabel="Exit multi-select mode" style={tw`px-2 py-1`}>
            <T style={tw`text-xs font-bold text-white/60`}>✕</T>
          </Tap>
        </View>
      </View>
    </View>
  )
}
