import type { Reaction, TitleReaction } from '@iwanttowatch/api-client'
import { useState } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import Svg, { Circle, Line, Path } from 'react-native-svg'
import { useReaction } from './api'
import { TagIcon } from './TagIcon'
import { tw } from './tw'
import { Button, CHEVRON_DOWN, Dialog, ErrorText, Icon, Input, Poster, T, Tap } from './ui'

const MAX_TAGS = 5
const PRIMARY_MAX = 3
const CAVEAT_MAX = 2
const MAX_NOTE = 200

type TagOption = TitleReaction['liked_tags'][number]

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
}: {
  tmdbId: number
  style?: StyleProp<ViewStyle>
  showHint?: boolean
  onChanged?: () => void
}) {
  const { film, save, remove } = useReaction(tmdbId)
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

const CATEGORY_LABELS: Record<TagOption['category'], string> = {
  story: 'Story & writing',
  performances: 'Characters & acting',
  craft: 'Craft',
  feel: 'How it felt',
}

const TONE = {
  good: {
    heading: tw`text-emerald-300`,
    selected: tw`border-emerald-500/60 bg-emerald-500/20`,
    selectedText: tw`font-medium text-emerald-200`,
    icon: 'rgba(52,211,153,0.8)',
    iconSelected: '#a7f3d0',
  },
  bad: {
    heading: tw`text-rose-300`,
    selected: tw`border-rose-500/60 bg-rose-500/20`,
    selectedText: tw`font-medium text-rose-200`,
    icon: 'rgba(251,113,133,0.8)',
    iconSelected: '#fecdd3',
  },
} as const

/**
 * One side of the tag picker: the film's suggested tags (plus any already picked), and
 * the rest behind "More tags", grouped by category.
 */
function TagSection({
  tone,
  title,
  options,
  chosen,
  limit,
  full,
  onToggle,
}: {
  tone: keyof typeof TONE
  title: string
  options: TagOption[]
  chosen: string[]
  limit: number
  full: boolean
  onToggle: (tagId: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const styles = TONE[tone]
  const picked = options.filter((t) => chosen.includes(t.id)).length
  // While expanded, a tag picked from "More" stays in its category instead of jumping up.
  const shown = options.filter((t) => t.group === 'suggested' || (!expanded && chosen.includes(t.id)))
  const more = options.filter((t) => !shown.includes(t))

  const chip = (tag: TagOption) => {
    const selected = chosen.includes(tag.id)
    const disabled = !selected && (full || picked >= limit)
    return (
      <Tap
        key={tag.id}
        disabled={disabled}
        accessibilityState={{ selected, disabled }}
        onPress={() => onToggle(tag.id)}
        style={[
          tw`flex-row items-center gap-1.5 rounded-full border px-2.5 py-1`,
          // Unpicked suggestions that fit the film get a dashed sky border; the legend explains it.
          selected
            ? styles.selected
            : tag.fits
              ? tw`border-dashed border-sky-400/60 bg-white/5`
              : tw`border-white/10 bg-white/5`,
          disabled && tw`opacity-35`,
        ]}
      >
        <TagIcon tagId={tag.id} size={14} color={selected ? styles.iconSelected : styles.icon} />
        <T style={[tw`text-xs`, selected ? styles.selectedText : tw`text-white/70`]}>{tag.label}</T>
      </Tap>
    )
  }

  return (
    <View>
      <View style={tw`flex-row items-center justify-between border-b border-white/5 pb-1.5`}>
        <T style={[tw`text-xs font-semibold`, styles.heading]}>{title}</T>
        <T style={tw`text-[11px] text-white/40`}>{picked}/{limit}</T>
      </View>
      <View style={tw`mt-2.5 flex-row flex-wrap gap-1.5`}>{shown.map(chip)}</View>
      {expanded &&
        (Object.keys(CATEGORY_LABELS) as TagOption['category'][]).map((category) => {
          const tags = more.filter((t) => t.category === category)
          if (tags.length === 0) return null
          return (
            <View key={category} style={tw`mt-3`}>
              <T style={tw`text-[11px] font-medium uppercase tracking-wide text-white/40`}>{CATEGORY_LABELS[category]}</T>
              <View style={tw`mt-1.5 flex-row flex-wrap gap-1.5`}>{tags.map(chip)}</View>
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

/** Tags for a rated film: what worked and what didn't, the side matching the rating first. */
export function SentimentTagsCard({
  tmdbId,
  style,
  onChanged,
}: {
  tmdbId: number
  style?: StyleProp<ViewStyle>
  onChanged?: () => void
}) {
  const { film, error, save } = useReaction(tmdbId)
  const [note, setNote] = useState<string | null>(null)
  const [showNote, setShowNote] = useState(false)

  if (!film?.reaction) return null

  const draft = note ?? film.note ?? ''
  const isPositiveReaction = film.reaction !== 'disliked'
  // Liked or loved: what worked comes first, and what didn't is a caveat; disliked flips it.
  const primary = isPositiveReaction
    ? { tone: 'good' as const, title: '+ What worked', options: film.liked_tags }
    : { tone: 'bad' as const, title: '− What didn’t work', options: film.disliked_tags }
  const caveat = isPositiveReaction
    ? { tone: 'bad' as const, title: '− What didn’t work', options: film.disliked_tags }
    : { tone: 'good' as const, title: '+ What worked', options: film.liked_tags }
  const hasFits = [...film.liked_tags, ...film.disliked_tags].some((t) => t.fits)
  const full = film.tags.length >= MAX_TAGS

  const toggleTag = (tagId: string) => {
    if (!film.reaction) return
    const isSelected = film.tags.includes(tagId)
    const newTags = isSelected ? film.tags.filter((t) => t !== tagId) : [...film.tags, tagId]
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
      <TagSection {...primary} chosen={film.tags} limit={PRIMARY_MAX} full={full} onToggle={toggleTag} />

      <View style={tw`mt-4`}>
        <TagSection {...caveat} chosen={film.tags} limit={CAVEAT_MAX} full={full} onToggle={toggleTag} />
      </View>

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
export function QuickTags({ tmdbId, onChange }: { tmdbId: number; onChange?: () => void }) {
  const { film, save } = useReaction(tmdbId)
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
