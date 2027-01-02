import type { Reaction, TitleReaction } from '@iwanttowatch/api-client'
import { useEffect, useRef, useState } from 'react'
import { useReaction, type MediaType } from './api'
import { TagIcon } from './TagIcon'
import { Button, ErrorText, Poster } from './ui'

const MAX_TAGS = 5
const PRIMARY_MAX = 3
const CAVEAT_MAX = 2
const MAX_NOTE = 200

type TagOption = TitleReaction['liked_tags'][number]
type TagAspectOption = TitleReaction['tag_aspects'][number]

/** Rating dialog: Watched, Didn't like, Liked, Loved, then tags and note. */
export default function RateDialog({ tmdbId, onClose }: { tmdbId: number | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (tmdbId !== null) dialog.current?.showModal()
    else dialog.current?.close()
  }, [tmdbId])

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && dialog.current.close()}
      aria-label="Rate this film"
      className="m-auto max-h-[90vh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-white/10 bg-[#11141b] p-0 text-[#e7e9ee] shadow-2xl backdrop:bg-black/70"
    >
      {tmdbId !== null && <RateForm key={tmdbId} tmdbId={tmdbId} onDone={() => dialog.current?.close()} />}
    </dialog>
  )
}

function RateForm({ tmdbId, onDone }: { tmdbId: number; onDone: () => void }) {
  const { film, error, remove } = useReaction(tmdbId)
  if (error) {
    return (
      <div className="space-y-4 p-6">
        <ErrorText>{error.message}</ErrorText>
        <Button variant="ghost" onClick={onDone}>
          Close
        </Button>
      </div>
    )
  }
  if (!film) return <p className="p-6 text-sm text-white/50">Loading…</p>

  return (
    <div className="p-5 sm:p-6">
      <div className="flex gap-4">
        <div className="w-16 shrink-0">
          <Poster path={film.poster_path} title={film.title} />
        </div>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{film.title}</h2>
          <p className="text-sm text-white/50">{film.year}</p>
          <p className="mt-2 text-sm text-white/70">How was it?</p>
        </div>
      </div>

      <div className="mt-4">
        <RatingHeaderDock tmdbId={tmdbId} showHint />
        <SentimentTagsCard tmdbId={tmdbId} className="mt-3" />
      </div>

      {remove.error && (
        <div className="mt-4">
          <ErrorText>{remove.error.message}</ErrorText>
        </div>
      )}

      <div className="mt-6 flex items-center justify-between gap-3">
        {film.reaction || film.watched ? (
          <Button
            variant="ghost"
            onClick={() => remove.mutate(undefined, { onSuccess: onDone })}
            disabled={remove.isPending}
          >
            Remove rating
          </Button>
        ) : (
          <span />
        )}
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  )
}

/** One tag the user can pick for why they liked, or didn't like, a film. */
export function TagChip({
  tag,
  selected,
  disabled,
  isCaveat = false,
  onClick,
}: {
  tag: TagOption
  selected: boolean
  disabled: boolean
  isCaveat?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-35 ${
        selected
          ? isCaveat
            ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
            : 'border-accent bg-accent/15 text-accent-strong'
          : 'border-white/10 bg-white/5 text-white/65 hover:border-white/25 hover:text-white'
      }`}
    >
      <TagIcon tagId={tag.id} className="size-3.5" />
      <span>{tag.label}</span>
    </button>
  )
}

const RATING_OPTIONS: Array<{
  value: Reaction | 'watched'
  label: string
  ratedLabel: string
  hint: string
  activeClass: string
  hoverClass: string
  pillClass: string
}> = [
  {
    value: 'watched',
    label: 'Watched',
    ratedLabel: 'Watched',
    hint: 'Mark as seen without rating',
    activeClass: 'border-sky-500 bg-sky-500/25 text-sky-300 ring-1 ring-sky-500/50',
    hoverClass: 'hover:border-sky-500/50 hover:bg-sky-500/10 hover:text-sky-300',
    pillClass: 'border-sky-500/30 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25',
  },
  {
    value: 'disliked',
    label: 'Didn’t like',
    ratedLabel: 'Didn’t like',
    hint: 'Not for me — wouldn’t watch again',
    activeClass: 'border-rose-500 bg-rose-500/25 text-rose-300 ring-1 ring-rose-500/50',
    hoverClass: 'hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-300',
    pillClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25',
  },
  {
    value: 'okay',
    label: 'Okay',
    ratedLabel: 'One-time watch',
    hint: 'Fine once — wouldn’t watch again',
    activeClass: 'border-slate-400 bg-slate-400/25 text-slate-200 ring-1 ring-slate-400/50',
    hoverClass: 'hover:border-slate-400/50 hover:bg-slate-400/10 hover:text-slate-200',
    pillClass: 'border-slate-400/30 bg-slate-400/15 text-slate-200 hover:bg-slate-400/25',
  },
  {
    value: 'liked',
    label: 'Liked',
    ratedLabel: 'Watch once more',
    hint: 'Good — could watch once more',
    activeClass: 'border-amber-500 bg-amber-500/25 text-amber-300 ring-1 ring-amber-500/50',
    hoverClass: 'hover:border-amber-500/50 hover:bg-amber-500/10 hover:text-amber-300',
    pillClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25',
  },
  {
    value: 'loved',
    label: 'Loved',
    ratedLabel: 'Rewatch anytime',
    hint: 'Could rewatch again and never get bored',
    activeClass: 'border-emerald-500 bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-500/50',
    hoverClass: 'hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-300',
    pillClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25',
  },
]

/**
 * Compact rating dock for the header:
 * - Unrated: shows 5 small icon buttons: Watched, Didn't like, Okay, Liked, Loved.
 * - Rated/Watched: collapses to a single color-coded pill with the concise post-rating label.
 *   Clicking it expands to all 5 choices and a clear button.
 */
export function RatingHeaderDock({
  tmdbId,
  className = '',
  showHint = false,
  onChanged,
  mediaType = 'movie',
}: {
  tmdbId: number
  className?: string
  showHint?: boolean
  onChanged?: () => void
  mediaType?: MediaType
}) {
  const { film, save, remove } = useReaction(tmdbId, mediaType)
  const [isExpanded, setIsExpanded] = useState(false)
  const [hovered, setHovered] = useState<Reaction | 'watched' | null>(null)
  const dockRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!isExpanded) return
    const handleClickOutside = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setIsExpanded(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isExpanded])

  const currentValue: Reaction | 'watched' | null =
    film?.reaction ?? (film?.watched ? 'watched' : null)

  const handleSelect = (choice: Reaction | 'watched') => {
    if (choice === currentValue) {
      // Toggle off / unrate
      remove.mutate()
      onChanged?.()
      setIsExpanded(false)
      return
    }
    if (choice === 'watched') {
      save.mutate({ reaction: null, watched: true, tags: [], note: '' })
    } else {
      save.mutate({
        reaction: choice,
        watched: true,
        tags: film?.tags ?? [],
        note: film?.note ?? '',
      })
    }
    onChanged?.()
    setIsExpanded(false)
  }

  // Collapsed state: single color-coded pill
  if (currentValue !== null && !isExpanded) {
    const activeOpt = RATING_OPTIONS.find((o) => o.value === currentValue) ?? RATING_OPTIONS[0]
    return (
      <div className={`inline-flex flex-col items-start gap-1 ${className}`}>
        <button
          type="button"
          onClick={() => setIsExpanded(true)}
          title={`${activeOpt.label} — ${activeOpt.hint}. Click to change or remove.`}
          aria-label={`Rated: ${activeOpt.ratedLabel}. Click to change or remove.`}
          className={`group inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-sm transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${activeOpt.pillClass}`}
        >
          <ReactionIcon reaction={activeOpt.value} className="size-3.5" />
          <span>{activeOpt.ratedLabel}</span>
          <svg
            viewBox="0 0 20 20"
            fill="currentColor"
            className="size-3 text-white/50 transition-transform group-hover:text-white"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
              clipRule="evenodd"
            />
          </svg>
        </button>
        {showHint && <p className="text-xs text-white/50">{activeOpt.hint}</p>}
      </div>
    )
  }

  const hintOpt = RATING_OPTIONS.find((o) => o.value === (hovered ?? currentValue))

  // Expanded dock or unrated state: 5 small icon buttons
  return (
    <div ref={dockRef} className={`inline-flex flex-col items-start gap-1.5 ${className}`}>
      <div
        className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#161a23] p-1 shadow-md"
        role="radiogroup"
        aria-label="Rate or mark as watched"
      >
        {RATING_OPTIONS.map((opt) => {
          const selected = currentValue === opt.value
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={!film}
              title={`${opt.label} — ${opt.hint}`}
              aria-label={`${opt.label}: ${opt.hint}`}
              onMouseEnter={() => setHovered(opt.value)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(opt.value)}
              onBlur={() => setHovered(null)}
              onClick={() => handleSelect(opt.value)}
              className={`flex size-7 items-center justify-center rounded-full border transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent sm:size-8 ${
                selected
                  ? `${opt.activeClass}`
                  : `border-transparent text-white/60 ${opt.hoverClass}`
              }`}
            >
              <ReactionIcon reaction={opt.value} className="size-4" />
            </button>
          )
        })}
        {currentValue !== null && (
          <button
            type="button"
            onClick={() => {
              remove.mutate()
              setIsExpanded(false)
            }}
            title="Remove rating"
            aria-label="Remove rating"
            className="flex size-7 items-center justify-center rounded-full text-white/40 transition-colors hover:bg-rose-500/15 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-rose-500 sm:size-8"
          >
            <svg viewBox="0 0 20 20" fill="currentColor" className="size-3.5" aria-hidden="true">
              <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
            </svg>
          </button>
        )}
      </div>
      {showHint && (
        <p className="text-xs text-white/55">
          {hintOpt ? (
            <>
              <span className="font-medium text-white/80">{hintOpt.label}</span> — {hintOpt.hint}
            </>
          ) : (
            'Pick a reaction: Didn’t like, Okay (one-time), Liked (once more), or Loved (rewatch anytime).'
          )}
        </p>
      )}
    </div>
  )
}

/**
 * Split Sentiment Card: "− The Bad" & "+ The Good".
 * Shows top ~5 applicable tags per side, with toggle to show all available tags.
 */
const CATEGORY_LABELS: Record<TagAspectOption['category'], string> = {
  story: 'Story & writing',
  performances: 'Characters & acting',
  craft: 'Craft',
  feel: 'How it felt',
}

function aspectState(aspect: TagAspectOption, chosen: string[]): 'good' | 'bad' | null {
  if (chosen.includes(aspect.good_id)) return 'good'
  if (chosen.includes(aspect.bad_id)) return 'bad'
  if (aspect.extra_bad_ids?.some((id) => chosen.includes(id))) return 'bad'
  return null
}

function CheckMarkIcon({ className = 'size-3' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  )
}

function CrossMarkIcon({ className = 'size-3' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
    </svg>
  )
}

/**
 * Unified tag picker: each aspect is a single Action Dock chip ([ icon Label | ✓ ✕ ]).
 * Shows the film's top suggested aspects (plus any already picked), with the rest behind
 * "More tags", grouped by category.
 */
function UnifiedTagPicker({
  aspects,
  chosen,
  defaultSide,
  goodLimit,
  badLimit,
  goodCount,
  badCount,
  onSelect,
}: {
  aspects: TagAspectOption[]
  chosen: string[]
  defaultSide: 'good' | 'bad'
  goodLimit: number
  badLimit: number
  goodCount: number
  badCount: number
  onSelect: (aspect: TagAspectOption, side: 'good' | 'bad') => void
}) {
  const [expanded, setExpanded] = useState(false)
  const full = chosen.length >= MAX_TAGS

  // While expanded, an aspect picked from "More" stays in its category instead of jumping up.
  const shown = aspects.filter((a) => a.group === 'suggested' || (!expanded && aspectState(a, chosen) !== null))
  const more = aspects.filter((a) => !shown.includes(a))

  const activeItems = aspects
    .map((aspect) => {
      const side = aspectState(aspect, chosen)
      if (!side) return null
      return {
        aspect,
        side,
        label: side === 'good' ? aspect.good_label : aspect.bad_label,
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const renderChip = (aspect: TagAspectOption) => {
    const state = aspectState(aspect, chosen)
    const isGood = state === 'good'
    const isBad = state === 'bad'
    // Flipping an already-selected aspect does not increase total tags, only the target side's count.
    const canGood = isGood || (goodCount < goodLimit && (isBad || !full))
    const canBad = isBad || (badCount < badLimit && (isGood || !full))

    const labelSide: 'good' | 'bad' = state ?? defaultSide
    const canLabel = labelSide === 'good' ? canGood : canBad
    const shell = isGood
      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-100'
      : isBad
        ? 'border-rose-500/60 bg-rose-500/15 text-rose-100'
        : `bg-white/[0.04] text-white/80 hover:border-white/20 ${
            aspect.fits ? 'border-dashed border-sky-400/60' : 'border-white/10'
          }`
    const iconColor = isGood ? 'text-emerald-300' : isBad ? 'text-rose-300' : 'text-sky-300/70'

    return (
      <div
        key={aspect.id}
        title={aspect.fits ? 'Suggested from this film’s genres and keywords' : undefined}
        className={`inline-flex items-center gap-1.5 rounded-full border py-0.5 pr-1 pl-2.5 text-xs transition-colors ${shell}`}
      >
        <button
          type="button"
          disabled={!canLabel}
          onClick={() => onSelect(aspect, labelSide)}
          title={state ? `Remove ${state === 'good' ? aspect.good_label : aspect.bad_label}` : defaultSide === 'good' ? aspect.good_label : aspect.bad_label}
          className={`inline-flex items-center gap-1.5 py-0.5 text-left focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 ${
            state ? 'font-medium' : ''
          }`}
        >
          <TagIcon tagId={aspect.good_id} className={`size-3.5 shrink-0 ${iconColor}`} />
          <span>{aspect.label}</span>
        </button>
        <span className="h-3.5 w-px bg-white/10" aria-hidden="true" />
        <span className="inline-flex items-center gap-0.5 rounded-full bg-black/25 p-0.5">
          <button
            type="button"
            aria-label={aspect.good_label}
            aria-pressed={isGood}
            disabled={!canGood}
            title={aspect.good_label}
            onClick={() => onSelect(aspect, 'good')}
            className={`inline-flex size-5 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400/70 disabled:cursor-not-allowed disabled:opacity-25 ${
              isGood
                ? 'bg-emerald-400 text-slate-950 shadow-sm'
                : 'text-emerald-300/75 hover:bg-emerald-500/25 hover:text-emerald-200'
            }`}
          >
            <CheckMarkIcon />
          </button>
          <button
            type="button"
            aria-label={aspect.bad_label}
            aria-pressed={isBad}
            disabled={!canBad}
            title={aspect.bad_label}
            onClick={() => onSelect(aspect, 'bad')}
            className={`inline-flex size-5 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-rose-400/70 disabled:cursor-not-allowed disabled:opacity-25 ${
              isBad
                ? 'bg-rose-400 text-slate-950 shadow-sm'
                : 'text-rose-300/75 hover:bg-rose-500/25 hover:text-rose-200'
            }`}
          >
            <CrossMarkIcon />
          </button>
        </span>
      </div>
    )
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-white/90">What stood out</span>
          <span className="text-white/30">·</span>
          <span className="tabular-nums text-emerald-300/90">
            ✓ {goodCount}/{goodLimit}
          </span>
          <span className="tabular-nums text-rose-300/90">
            ✕ {badCount}/{badLimit}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {activeItems.length > 0 ? (
            activeItems.map(({ aspect, side, label }) => (
              <button
                key={`${aspect.id}-${side}`}
                type="button"
                onClick={() => onSelect(aspect, side)}
                title={`Remove ${label}`}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                  side === 'good'
                    ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    : 'border-rose-500/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                }`}
              >
                <span>{side === 'good' ? '+' : '−'}</span>
                <span>{label}</span>
              </button>
            ))
          ) : (
            <span className="text-[11px] text-white/35">
              Pick up to {goodLimit} good &amp; {badLimit} bad
            </span>
          )}
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5">{shown.map(renderChip)}</div>

      {expanded &&
        (Object.keys(CATEGORY_LABELS) as TagAspectOption['category'][]).map((category) => {
          const items = more.filter((a) => a.category === category)
          if (items.length === 0) return null
          return (
            <div key={category} className="mt-3">
              <div className="text-[11px] font-medium tracking-wide text-white/40 uppercase">
                {CATEGORY_LABELS[category]}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">{items.map(renderChip)}</div>
            </div>
          )
        })}

      {more.length > 0 || expanded ? (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="mt-2.5 text-xs text-white/50 transition-colors hover:text-white"
        >
          {expanded ? 'Fewer tags ▴' : `More tags (${more.length}) ▾`}
        </button>
      ) : null}
    </div>
  )
}

export function SentimentTagsCard({
  tmdbId,
  className = '',
  onChanged,
  mediaType = 'movie',
}: {
  tmdbId: number
  className?: string
  onChanged?: () => void
  mediaType?: MediaType
}) {
  const { film, error, save } = useReaction(tmdbId, mediaType)
  const [note, setNote] = useState<string | null>(null)
  const [showNote, setShowNote] = useState(false)

  if (!film?.reaction) return null

  const draft = note ?? film.note ?? ''
  const isPositiveReaction = film.reaction !== 'disliked'
  const goodLimit = isPositiveReaction ? PRIMARY_MAX : CAVEAT_MAX
  const badLimit = isPositiveReaction ? CAVEAT_MAX : PRIMARY_MAX
  const aspects = film.tag_aspects
  const hasFits = aspects.some((a) => a.fits)

  const goodIds = new Set(film.liked_tags.map((t) => t.id))
  const badIds = new Set(film.disliked_tags.map((t) => t.id))
  const goodCount = film.tags.filter((id) => goodIds.has(id)).length
  const badCount = film.tags.filter((id) => badIds.has(id)).length

  const selectAspect = (aspect: TagAspectOption, side: 'good' | 'bad') => {
    if (!film.reaction) return
    const current = aspectState(aspect, film.tags)
    const removeIds = new Set([aspect.good_id, aspect.bad_id, ...(aspect.extra_bad_ids ?? [])])
    const base = film.tags.filter((id) => !removeIds.has(id))
    const newTags = current === side ? base : [...base, side === 'good' ? aspect.good_id : aspect.bad_id]
    save.mutate({ reaction: film.reaction, tags: newTags, note: draft })
    onChanged?.()
  }

  const saveNoteText = () => {
    if (film.reaction && draft.trim() !== (film.note ?? '')) {
      save.mutate({ reaction: film.reaction, tags: film.tags, note: draft })
      onChanged?.()
    }
  }

  const isNoteOpen = showNote || Boolean(film.note)

  return (
    <div className={`rounded-xl border border-white/10 bg-white/[0.02] p-4 ${className}`}>
      <UnifiedTagPicker
        aspects={aspects}
        chosen={film.tags}
        defaultSide={isPositiveReaction ? 'good' : 'bad'}
        goodLimit={goodLimit}
        badLimit={badLimit}
        goodCount={goodCount}
        badCount={badCount}
        onSelect={selectAspect}
      />

      {/* Bottom bar: note and the legend for suggestions that fit the film */}
      <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-white/5 pt-2.5 text-xs">
        {!isNoteOpen ? (
          <button
            type="button"
            onClick={() => setShowNote(true)}
            className="font-medium text-white/60 transition-colors hover:text-white"
          >
            + Add a note
          </button>
        ) : (
          <span className="font-medium text-white/40">Your note</span>
        )}

        {hasFits && (
          <span className="flex items-center gap-1.5 text-white/45">
            <span className="h-3 w-5 rounded-full border border-dashed border-sky-400/70" aria-hidden="true" />
            Suggested from this film’s genres and keywords
          </span>
        )}
      </div>

      {/* Note input if open */}
      {isNoteOpen && (
        <div className="mt-2.5">
          <textarea
            value={draft}
            onChange={(e) => setNote(e.target.value)}
            onBlur={saveNoteText}
            maxLength={MAX_NOTE}
            rows={2}
            placeholder={isPositiveReaction ? 'What made it work for you?' : 'What put you off?'}
            className="block w-full resize-none rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-white/30 focus:border-accent/60 focus:outline-none"
          />
          <div className="mt-1 flex justify-between text-[11px] text-white/40">
            <span>Helps the AI understand your taste</span>
            <span>
              {draft.length}/{MAX_NOTE}
            </span>
          </div>
        </div>
      )}

      {error && <div className="mt-2 text-xs text-rose-400">{error.message}</div>}
    </div>
  )
}

/** RatePicker combined component for backwards compatibility. */
export function RatePicker({
  tmdbId,
  className = '',
}: {
  tmdbId: number
  compact?: boolean
  className?: string
  onRemoved?: () => void
}) {
  return (
    <div className={className}>
      <RatingHeaderDock tmdbId={tmdbId} />
      <SentimentTagsCard tmdbId={tmdbId} className="mt-3" />
    </div>
  )
}

/** A film's most common tags as quick taps, for right after rating it. */
export function QuickTags({
  tmdbId,
  onChange,
  mediaType = 'movie',
}: {
  tmdbId: number
  onChange?: () => void
  mediaType?: MediaType
}) {
  const { film, save } = useReaction(tmdbId, mediaType)
  if (!film?.reaction) return null
  const positive = film.reaction !== 'disliked'
  const tags = (positive ? film.liked_tags : film.disliked_tags).filter((t) => t.group === 'suggested')
  const toggle = (tag: string) => {
    const chosen = film.tags.includes(tag) ? film.tags.filter((t) => t !== tag) : [...film.tags, tag]
    save.mutate({ reaction: film.reaction!, tags: chosen, note: film.note ?? '' })
    onChange?.()
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-white/50">{positive ? 'What stood out?' : 'What didn’t work?'}</span>
        {tags.map((tag) => {
          const selected = film.tags.includes(tag.id)
          return (
            <TagChip
              key={tag.id}
              tag={tag}
              selected={selected}
              disabled={!selected && film.tags.length >= MAX_TAGS}
              onClick={() => toggle(tag.id)}
            />
          )
        })}
      </div>
      {save.error && (
        <div className="mt-2">
          <ErrorText>{save.error.message}</ErrorText>
        </div>
      )}
    </div>
  )
}

const THUMB_UP =
  'M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z'
const HEART =
  'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z'

/** Eye (watched), Thumb down (disliked), Neutral face (okay), Thumb up (liked), or Heart (loved). */
export function ReactionIcon({ reaction, className = '' }: { reaction: Reaction | 'watched'; className?: string }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  if (reaction === 'watched') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" {...stroke} />
        <circle cx="12" cy="12" r="3" {...stroke} />
      </svg>
    )
  }
  if (reaction === 'okay') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <circle cx="12" cy="12" r="9" {...stroke} />
        <line x1="9" y1="15" x2="15" y2="15" {...stroke} />
        <line x1="9" y1="9.5" x2="9.01" y2="9.5" {...stroke} />
        <line x1="15" y1="9.5" x2="15.01" y2="9.5" {...stroke} />
      </svg>
    )
  }
  if (reaction === 'loved') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <path d={HEART} {...stroke} />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={THUMB_UP} {...stroke} transform={reaction === 'disliked' ? 'rotate(180 12 12)' : undefined} />
    </svg>
  )
}

/** Standard pill badge for a 4-way personal rating reaction (plus watched). */
export function ReactionBadge({
  reaction,
  label,
  className = '',
  size = 'sm',
}: {
  reaction: Reaction | 'watched'
  label?: string
  className?: string
  size?: 'xs' | 'sm'
}) {
  const styles: Record<Reaction | 'watched', { badge: string; defaultLabel: string; hint: string }> = {
    loved: {
      badge: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-300',
      defaultLabel: 'Rewatch anytime',
      hint: 'Could rewatch again and never get bored',
    },
    liked: {
      badge: 'border-amber-500/20 bg-amber-500/10 text-amber-300',
      defaultLabel: 'Watch once more',
      hint: 'Good — could watch once more',
    },
    okay: {
      badge: 'border-slate-400/25 bg-slate-400/10 text-slate-200',
      defaultLabel: 'One-time watch',
      hint: 'Fine once — wouldn’t watch again',
    },
    disliked: {
      badge: 'border-rose-500/20 bg-rose-500/10 text-rose-300',
      defaultLabel: 'Didn’t like',
      hint: 'Not for me — wouldn’t watch again',
    },
    watched: {
      badge: 'border-sky-500/20 bg-sky-500/10 text-sky-300',
      defaultLabel: 'Watched',
      hint: 'Marked as watched',
    },
  }
  const config = styles[reaction]
  const text = label !== undefined ? label : config.defaultLabel
  const iconSize = size === 'xs' ? 'size-3' : 'size-3.5'
  const padding = size === 'xs' ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-0.5 text-xs'

  return (
    <span
      title={config.hint}
      className={`inline-flex items-center gap-1.5 rounded-md border font-medium ${config.badge} ${padding} ${className}`}
    >
      <ReactionIcon reaction={reaction} className={iconSize} />
      {text ? <span>{text}</span> : null}
    </span>
  )
}
