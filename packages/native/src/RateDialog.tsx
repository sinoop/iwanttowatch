import type { Reaction, TitleReaction } from '@iwanttowatch/api-client'
import { useState } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import Svg, { Circle, Line, Path } from 'react-native-svg'
import { useReaction, type MediaType } from './api'
import { TagIcon } from './TagIcon'
import { tw } from './tw'
import { Button, CHEVRON_DOWN, Dialog, ErrorText, Icon, Input, Poster, T, Tap } from './ui'

const MAX_TAGS = 5
const PRIMARY_MAX = 3
const CAVEAT_MAX = 2
const MAX_NOTE = 200

type TagOption = TitleReaction['liked_tags'][number]
type TagAspectOption = TitleReaction['tag_aspects'][number]

/** Rating dialog: Watched, Didn't like, Okay, Liked, Loved, then tags and note. */
export default function RateDialog({ tmdbId, onClose }: { tmdbId: number | null; onClose: () => void }) {
  return (
    <Dialog visible={tmdbId !== null} onClose={onClose} maxWidth={512} label="Rate this film">
      {tmdbId !== null && <RateForm key={tmdbId} tmdbId={tmdbId} onDone={onClose} />}
    </Dialog>
  )
}

function RateForm({ tmdbId, onDone }: { tmdbId: number; onDone: () => void }) {
  const { film, error, remove } = useReaction(tmdbId)
  if (error) {
    return (
      <View style={tw`gap-4 p-6`}>
        <ErrorText>{error.message}</ErrorText>
        <Button variant="ghost" onPress={onDone}>
          Close
        </Button>
      </View>
    )
  }
  if (!film) return <T style={tw`p-6 text-sm text-white/50`}>Loading…</T>

  return (
    <View style={tw`p-5 sm:p-6`}>
      <View style={tw`flex-row gap-4`}>
        <View style={tw`w-16 shrink-0`}>
          <Poster path={film.poster_path} title={film.title} />
        </View>
        <View style={tw`min-w-0 flex-1`}>
          <T style={tw`text-lg font-semibold`}>{film.title}</T>
          <T style={tw`text-sm text-white/50`}>{film.year}</T>
          <T style={tw`mt-2 text-sm text-white/70`}>How was it?</T>
        </View>
      </View>

      <View style={tw`mt-4`}>
        <RatingHeaderDock tmdbId={tmdbId} showHint />
        <SentimentTagsCard tmdbId={tmdbId} style={tw`mt-3`} />
      </View>

      {remove.error && <ErrorText style={tw`mt-4`}>{remove.error.message}</ErrorText>}

      <View style={tw`mt-6 flex-row items-center justify-between gap-3`}>
        {film.reaction || film.watched ? (
          <Button
            variant="ghost"
            onPress={() => remove.mutate(undefined, { onSuccess: onDone })}
            disabled={remove.isPending}
          >
            Remove rating
          </Button>
        ) : (
          <View />
        )}
        <Button onPress={onDone}>Done</Button>
      </View>
    </View>
  )
}

/** One tag the user can pick for why they liked, or didn't like, a film. */
export function TagChip({
  tag,
  selected,
  disabled,
  isCaveat = false,
  onPress,
}: {
  tag: TagOption
  selected: boolean
  disabled: boolean
  isCaveat?: boolean
  onPress: () => void
}) {
  return (
    <Tap
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        tw`flex-row items-center gap-1.5 rounded-full border px-2.5 py-1`,
        selected
          ? isCaveat
            ? tw`border-amber-400/60 bg-amber-400/15`
            : tw`border-accent bg-accent/15`
          : tw`border-white/10 bg-white/5`,
        disabled && tw`opacity-35`,
      ]}
    >
      <TagIcon
        tagId={tag.id}
        size={14}
        color={selected ? (isCaveat ? '#fde68a' : '#ffb84d') : 'rgba(255,255,255,0.65)'}
      />
      <T style={[tw`text-xs`, selected ? (isCaveat ? tw`text-amber-200` : tw`text-accent-strong`) : tw`text-white/65`]}>
        {tag.label}
      </T>
    </Tap>
  )
}

const RATING_OPTIONS: Array<{
  value: Reaction | 'watched'
  label: string
  ratedLabel: string
  hint: string
  activeBox: StyleProp<ViewStyle>
  pillBox: StyleProp<ViewStyle>
  color: string
  textStyle: StyleProp<any>
}> = [
  {
    value: 'watched',
    label: 'Watched',
    ratedLabel: 'Watched',
    hint: 'Mark as seen without rating',
    activeBox: tw`border-sky-500 bg-sky-500/25`,
    pillBox: tw`border-sky-500/30 bg-sky-500/15`,
    color: '#7dd3fc',
    textStyle: tw`text-sky-300`,
  },
  {
    value: 'disliked',
    label: 'Didn’t like',
    ratedLabel: 'Didn’t like',
    hint: 'Not for me — wouldn’t watch again',
    activeBox: tw`border-rose-500 bg-rose-500/25`,
    pillBox: tw`border-rose-500/30 bg-rose-500/15`,
    color: '#fda4af',
    textStyle: tw`text-rose-300`,
  },
  {
    value: 'okay',
    label: 'Okay',
    ratedLabel: 'One-time watch',
    hint: 'Fine once — wouldn’t watch again',
    activeBox: tw`border-slate-400 bg-slate-400/25`,
    pillBox: tw`border-slate-400/30 bg-slate-400/15`,
    color: '#e2e8f0',
    textStyle: tw`text-slate-200`,
  },
  {
    value: 'liked',
    label: 'Liked',
    ratedLabel: 'Watch once more',
    hint: 'Good — could watch once more',
    activeBox: tw`border-amber-500 bg-amber-500/25`,
    pillBox: tw`border-amber-500/30 bg-amber-500/15`,
    color: '#fcd34d',
    textStyle: tw`text-amber-300`,
  },
  {
    value: 'loved',
    label: 'Loved',
    ratedLabel: 'Rewatch anytime',
    hint: 'Could rewatch again and never get bored',
    activeBox: tw`border-emerald-500 bg-emerald-500/25`,
    pillBox: tw`border-emerald-500/30 bg-emerald-500/15`,
    color: '#6ee7b7',
    textStyle: tw`text-emerald-300`,
  },
]

/** Compact rating dock: 5 icon buttons when unrated, collapsing to a single pill when rated. */
export function RatingHeaderDock({
  tmdbId,
  style,
  showHint = false,
  onChanged,
  mediaType = 'movie',
}: {
  tmdbId: number
  style?: StyleProp<ViewStyle>
  showHint?: boolean
  onChanged?: () => void
  mediaType?: MediaType
}) {
  const { film, save, remove } = useReaction(tmdbId, mediaType)
  const [isExpanded, setIsExpanded] = useState(false)

  const currentValue: Reaction | 'watched' | null =
    film?.reaction ?? (film?.watched ? 'watched' : null)

  const handleSelect = (choice: Reaction | 'watched') => {
    if (choice === currentValue) {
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

  if (currentValue !== null && !isExpanded) {
    const activeOpt = RATING_OPTIONS.find((o) => o.value === currentValue) ?? RATING_OPTIONS[0]
    return (
      <View style={[tw`gap-1 self-start`, style]}>
        <Tap
          onPress={() => setIsExpanded(true)}
          accessibilityLabel={`Rated: ${activeOpt.ratedLabel}. Tap to change or remove.`}
          style={[tw`flex-row items-center gap-1.5 self-start rounded-full border px-2.5 py-1`, activeOpt.pillBox]}
        >
          <ReactionIcon reaction={activeOpt.value} size={14} color={activeOpt.color} />
          <T style={[tw`text-xs font-semibold`, activeOpt.textStyle]}>{activeOpt.ratedLabel}</T>
          <Icon d={CHEVRON_DOWN} size={12} color="rgba(255,255,255,0.5)" />
        </Tap>
        {showHint && <T style={tw`text-xs text-white/50`}>{activeOpt.hint}</T>}
      </View>
    )
  }

  const activeOpt = RATING_OPTIONS.find((o) => o.value === currentValue)

  return (
    <View style={[tw`gap-1.5 self-start`, style]}>
      <View style={tw`flex-row items-center gap-1 self-start rounded-full border border-white/10 bg-[#161a23] p-1`}>
        {RATING_OPTIONS.map((opt) => {
          const selected = currentValue === opt.value
          return (
            <Tap
              key={opt.value}
              disabled={!film}
              accessibilityLabel={`${opt.label}: ${opt.hint}`}
              accessibilityState={{ selected }}
              onPress={() => handleSelect(opt.value)}
              style={[
                tw`size-8 items-center justify-center rounded-full border`,
                selected ? opt.activeBox : tw`border-transparent`,
              ]}
            >
              <ReactionIcon reaction={opt.value} size={16} color={selected ? opt.color : 'rgba(255,255,255,0.6)'} />
            </Tap>
          )
        })}
        {currentValue !== null && (
          <Tap
            accessibilityLabel="Remove rating"
            onPress={() => {
              remove.mutate()
              setIsExpanded(false)
            }}
            style={tw`size-8 items-center justify-center rounded-full`}
          >
            <Icon d="M18 6 6 18M6 6l12 12" size={14} color="rgba(255,255,255,0.4)" />
          </Tap>
        )}
      </View>
      {showHint && (
        <T style={tw`text-xs text-white/55`}>
          {activeOpt
            ? `${activeOpt.label} — ${activeOpt.hint}`
            : 'Didn’t like · Okay (one-time) · Liked (once more) · Loved (rewatch anytime)'}
        </T>
      )}
    </View>
  )
}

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

function CheckMarkIcon({ color, size = 12 }: { color: string; size?: number }) {
  return (
    <Svg viewBox="0 0 16 16" width={size} height={size} fill="none">
      <Path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

function CrossMarkIcon({ color, size = 12 }: { color: string; size?: number }) {
  return (
    <Svg viewBox="0 0 16 16" width={size} height={size} fill="none">
      <Path
        d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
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
    const canGood = isGood || (goodCount < goodLimit && (isBad || !full))
    const canBad = isBad || (badCount < badLimit && (isGood || !full))

    const labelSide: 'good' | 'bad' = state ?? defaultSide
    const canLabel = labelSide === 'good' ? canGood : canBad
    const iconColor = isGood ? '#6ee7b7' : isBad ? '#fda4af' : 'rgba(125,211,252,0.75)'

    return (
      <View
        key={aspect.id}
        style={[
          tw`flex-row items-center gap-1.5 rounded-full border py-0.5 pl-2.5 pr-1`,
          isGood
            ? tw`border-emerald-500/60 bg-emerald-500/15`
            : isBad
              ? tw`border-rose-500/60 bg-rose-500/15`
              : aspect.fits
                ? tw`border-dashed border-sky-400/60 bg-white/5`
                : tw`border-white/10 bg-white/5`,
        ]}
      >
        <Tap
          disabled={!canLabel}
          accessibilityLabel={aspect.label}
          onPress={() => onSelect(aspect, labelSide)}
          style={[tw`flex-row items-center gap-1.5 py-0.5`, !canLabel && tw`opacity-40`]}
        >
          <TagIcon tagId={aspect.good_id} size={14} color={iconColor} />
          <T
            style={[
              tw`text-xs`,
              isGood
                ? tw`font-medium text-emerald-100`
                : isBad
                  ? tw`font-medium text-rose-100`
                  : tw`text-white/80`,
            ]}
          >
            {aspect.label}
          </T>
        </Tap>
        <View style={tw`h-3.5 w-px bg-white/10`} />
        <View style={tw`flex-row items-center gap-0.5 rounded-full bg-black/25 p-0.5`}>
          <Tap
            disabled={!canGood}
            accessibilityLabel={aspect.good_label}
            accessibilityState={{ selected: isGood, disabled: !canGood }}
            onPress={() => onSelect(aspect, 'good')}
            style={[
              tw`h-5 w-5 items-center justify-center rounded-full`,
              isGood ? tw`bg-emerald-400` : tw`bg-transparent`,
              !canGood && tw`opacity-25`,
            ]}
          >
            <CheckMarkIcon color={isGood ? '#020617' : 'rgba(110,231,183,0.8)'} />
          </Tap>
          <Tap
            disabled={!canBad}
            accessibilityLabel={aspect.bad_label}
            accessibilityState={{ selected: isBad, disabled: !canBad }}
            onPress={() => onSelect(aspect, 'bad')}
            style={[
              tw`h-5 w-5 items-center justify-center rounded-full`,
              isBad ? tw`bg-rose-400` : tw`bg-transparent`,
              !canBad && tw`opacity-25`,
            ]}
          >
            <CrossMarkIcon color={isBad ? '#020617' : 'rgba(253,164,175,0.8)'} />
          </Tap>
        </View>
      </View>
    )
  }

  return (
    <View>
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2`}>
        <View style={tw`flex-row items-center gap-2`}>
          <T style={tw`text-xs font-semibold text-white/90`}>What stood out</T>
          <T style={tw`text-xs text-white/30`}>·</T>
          <T style={tw`text-xs text-emerald-300/90`}>
            ✓ {goodCount}/{goodLimit}
          </T>
          <T style={tw`text-xs text-rose-300/90`}>
            ✕ {badCount}/{badLimit}
          </T>
        </View>
        <View style={tw`flex-row flex-wrap items-center gap-1`}>
          {activeItems.length > 0 ? (
            activeItems.map(({ aspect, side, label }) => (
              <Tap
                key={`${aspect.id}-${side}`}
                accessibilityLabel={`Remove ${label}`}
                onPress={() => onSelect(aspect, side)}
                style={[
                  tw`flex-row items-center gap-1 rounded-full border px-2 py-0.5`,
                  side === 'good'
                    ? tw`border-emerald-500/35 bg-emerald-500/15`
                    : tw`border-rose-500/35 bg-rose-500/15`,
                ]}
              >
                <T style={[tw`text-[11px]`, side === 'good' ? tw`text-emerald-200` : tw`text-rose-200`]}>
                  {side === 'good' ? `+ ${label}` : `− ${label}`}
                </T>
              </Tap>
            ))
          ) : (
            <T style={tw`text-[11px] text-white/35`}>
              Pick up to {goodLimit} good &amp; {badLimit} bad
            </T>
          )}
        </View>
      </View>

      <View style={tw`mt-2.5 flex-row flex-wrap gap-1.5`}>{shown.map(renderChip)}</View>

      {expanded &&
        (Object.keys(CATEGORY_LABELS) as TagAspectOption['category'][]).map((category) => {
          const items = more.filter((a) => a.category === category)
          if (items.length === 0) return null
          return (
            <View key={category} style={tw`mt-3`}>
              <T style={tw`text-[11px] font-medium uppercase tracking-wide text-white/40`}>
                {CATEGORY_LABELS[category]}
              </T>
              <View style={tw`mt-1.5 flex-row flex-wrap gap-1.5`}>{items.map(renderChip)}</View>
            </View>
          )
        })}

      {(more.length > 0 || expanded) && (
        <Tap onPress={() => setExpanded(!expanded)} style={tw`mt-2.5 self-start`}>
          <T style={tw`text-xs text-white/50`}>{expanded ? 'Fewer tags ▴' : `More tags (${more.length}) ▾`}</T>
        </Tap>
      )}
    </View>
  )
}

/** Tags for a rated film: unified two-sided Action Dock chips. */
export function SentimentTagsCard({
  tmdbId,
  style,
  onChanged,
  mediaType = 'movie',
}: {
  tmdbId: number
  style?: StyleProp<ViewStyle>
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
    <View style={[tw`rounded-xl border border-white/10 bg-white/2 p-4`, style]}>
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

      <View style={tw`mt-3.5 flex-row items-center justify-between gap-3 border-t border-white/5 pt-2.5`}>
        {!isNoteOpen ? (
          <Tap onPress={() => setShowNote(true)}>
            <T style={tw`text-xs font-medium text-white/60`}>+ Add a note</T>
          </Tap>
        ) : (
          <T style={tw`text-xs font-medium text-white/40`}>Your note</T>
        )}

        {hasFits && (
          <View style={tw`flex-row items-center gap-1.5`}>
            <View style={tw`h-3 w-5 rounded-full border border-dashed border-sky-400/70`} />
            <T style={tw`text-xs text-white/45`}>Suggested from this film’s genres and keywords</T>
          </View>
        )}
      </View>

      {isNoteOpen && (
        <View style={tw`mt-2.5`}>
          <Input
            multiline
            value={draft}
            onChangeText={setNote}
            onBlur={saveNoteText}
            maxLength={MAX_NOTE}
            autoCapitalize="sentences"
            placeholder={isPositiveReaction ? 'What made it work for you?' : 'What put you off?'}
            style={tw`min-h-[60px] bg-white/5 text-xs`}
          />
          <View style={tw`mt-1 flex-row justify-between`}>
            <T style={tw`text-[11px] text-white/40`}>Helps the AI understand your taste</T>
            <T style={tw`text-[11px] text-white/40`}>{draft.length}/{MAX_NOTE}</T>
          </View>
        </View>
      )}

      {error && <T style={tw`mt-2 text-xs text-rose-400`}>{error.message}</T>}
    </View>
  )
}

export function RatePicker({ tmdbId, style }: { tmdbId: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      <RatingHeaderDock tmdbId={tmdbId} />
      <SentimentTagsCard tmdbId={tmdbId} style={tw`mt-3`} />
    </View>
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
    <View>
      <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
        <T style={tw`mr-1 text-xs text-white/50`}>{positive ? 'What stood out?' : 'What didn’t work?'}</T>
        {tags.map((tag) => {
          const selected = film.tags.includes(tag.id)
          return (
            <TagChip
              key={tag.id}
              tag={tag}
              selected={selected}
              disabled={!selected && film.tags.length >= MAX_TAGS}
              onPress={() => toggle(tag.id)}
            />
          )
        })}
      </View>
      {save.error && <ErrorText style={tw`mt-2`}>{save.error.message}</ErrorText>}
    </View>
  )
}

const THUMB_UP =
  'M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z'
const HEART =
  'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z'

export function ReactionIcon({
  reaction,
  size = 16,
  color = 'rgba(255,255,255,0.75)',
}: {
  reaction: Reaction | 'watched'
  size?: number
  color?: string
}) {
  if (reaction === 'watched') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <Path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
        <Circle cx="12" cy="12" r="3" />
      </Svg>
    )
  }
  if (reaction === 'okay') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <Circle cx="12" cy="12" r="9" />
        <Line x1="9" y1="15" x2="15" y2="15" />
        <Line x1="9" y1="9.5" x2="9.01" y2="9.5" />
        <Line x1="15" y1="9.5" x2="15.01" y2="9.5" />
      </Svg>
    )
  }
  if (reaction === 'loved') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <Path d={HEART} />
      </Svg>
    )
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d={THUMB_UP} transform={reaction === 'disliked' ? 'rotate(180 12 12)' : undefined} />
    </Svg>
  )
}

export function ReactionBadge({
  reaction,
  label,
  size = 'sm',
  style,
}: {
  reaction: Reaction | 'watched'
  label?: string
  size?: 'xs' | 'sm'
  style?: StyleProp<ViewStyle>
}) {
  const styles: Record<Reaction | 'watched', { box: StyleProp<ViewStyle>; text: StyleProp<any>; color: string; defaultLabel: string }> = {
    loved: {
      box: tw`border-emerald-500/20 bg-emerald-500/10`,
      text: tw`text-emerald-300`,
      color: '#6ee7b7',
      defaultLabel: 'Rewatch anytime',
    },
    liked: {
      box: tw`border-amber-500/20 bg-amber-500/10`,
      text: tw`text-amber-300`,
      color: '#fcd34d',
      defaultLabel: 'Watch once more',
    },
    okay: {
      box: tw`border-slate-400/25 bg-slate-400/10`,
      text: tw`text-slate-200`,
      color: '#e2e8f0',
      defaultLabel: 'One-time watch',
    },
    disliked: {
      box: tw`border-rose-500/20 bg-rose-500/10`,
      text: tw`text-rose-300`,
      color: '#fda4af',
      defaultLabel: 'Didn’t like',
    },
    watched: {
      box: tw`border-sky-500/20 bg-sky-500/10`,
      text: tw`text-sky-300`,
      color: '#7dd3fc',
      defaultLabel: 'Watched',
    },
  }
  const config = styles[reaction]
  const text = label !== undefined ? label : config.defaultLabel
  return (
    <View
      style={[
        tw`flex-row items-center gap-1.5 self-start rounded-md border`,
        config.box,
        size === 'xs' ? tw`px-1.5 py-0.5` : tw`px-2 py-0.5`,
        style,
      ]}
    >
      <ReactionIcon reaction={reaction} size={size === 'xs' ? 12 : 14} color={config.color} />
      {text ? <T style={[tw`font-medium`, size === 'xs' ? tw`text-[11px]` : tw`text-xs`, config.text]}>{text}</T> : null}
    </View>
  )
}
