import type { OutlierTitle, Reaction } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View, useWindowDimensions } from 'react-native'
import { api, errorMessage, refreshAfterReaction } from './api'
import { languageName } from './intl'
import { ReactionBadge, ReactionIcon } from './RateDialog'
import { TagIcon } from './TagIcon'
import { tw } from './tw'
import { Button, Dialog, ErrorText, Poster, Spinner, T, Tap } from './ui'

const MAX_TAGS = 3

export default function OutlierReviewDialog({
  isOpen,
  onClose,
  onSelectFilm,
}: {
  isOpen: boolean
  onClose: () => void
  onSelectFilm?: (tmdbId: number) => void
}) {
  const queryClient = useQueryClient()

  const handleClose = () => {
    queryClient.invalidateQueries({ queryKey: ['outlier-ratings'] })
    queryClient.invalidateQueries({ queryKey: ['ratings'] })
    queryClient.invalidateQueries({ queryKey: ['taste-summary'] })
    queryClient.invalidateQueries({ queryKey: ['persona'] })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
    onClose()
  }

  return (
    <Dialog visible={isOpen} onClose={handleClose} maxWidth={608} label="Review Outliers">
      {isOpen && <OutlierReviewContent onClose={handleClose} onSelectFilm={onSelectFilm} />}
    </Dialog>
  )
}

function OutlierReviewContent({
  onClose,
  onSelectFilm,
}: {
  onClose: () => void
  onSelectFilm?: (tmdbId: number) => void
}) {
  const outliersQuery = useQuery({
    queryKey: ['outlier-ratings'],
    queryFn: async () => (await api.GET('/api/v1/ratings/outliers')).data,
    refetchOnWindowFocus: false,
  })

  if (outliersQuery.isLoading) {
    return (
      <View style={tw`items-center justify-center p-12`}>
        <Spinner size="large" />
        <T style={tw`mt-4 text-center text-sm text-white/60`}>Scanning for taste deviations and outliers…</T>
      </View>
    )
  }

  const initialItems = outliersQuery.data?.items ?? []
  const totalCount = outliersQuery.data?.total ?? initialItems.length

  if (initialItems.length === 0) {
    return (
      <View style={tw`items-center p-8`}>
        <T style={tw`text-4xl`}>🎉</T>
        <T accessibilityRole="header" style={tw`mt-3 text-center text-lg font-semibold text-white`}>
          No Taste Outliers Found
        </T>
        <T style={tw`mt-2 max-w-sm text-center text-sm text-white/60`}>
          Your ratings align closely with our recommender’s predictions, and all your top favorites have clear feedback!
        </T>
        <View style={tw`mt-6`}>
          <Button onPress={onClose}>Done</Button>
        </View>
      </View>
    )
  }

  return (
    <OutlierReviewSession
      initialItems={initialItems}
      totalCount={totalCount}
      onClose={onClose}
      onSelectFilm={onSelectFilm}
    />
  )
}

function OutlierReviewSession({
  initialItems,
  totalCount,
  onClose,
  onSelectFilm,
}: {
  initialItems: OutlierTitle[]
  totalCount: number
  onClose: () => void
  onSelectFilm?: (tmdbId: number) => void
}) {
  const [items, setItems] = useState<OutlierTitle[]>(initialItems)
  const [index, setIndex] = useState(0)

  const current: OutlierTitle | undefined = items[index]

  const handleItemUpdated = (tmdbId: number, reaction: Reaction, tags: string[]) => {
    setItems((prev) => prev.map((it) => (it.tmdb_id === tmdbId ? { ...it, reaction, tags } : it)))
  }

  const handleNext = () => {
    if (index < items.length - 1) {
      setIndex((i) => i + 1)
    } else {
      onClose()
    }
  }

  const handlePrev = () => {
    if (index > 0) setIndex((i) => i - 1)
  }

  if (!current) return null

  return (
    <View style={tw`p-5 sm:p-6`}>
      {/* Header */}
      <View style={tw`flex-row items-center justify-between gap-3 border-b border-white/10 pb-4`}>
        <View style={tw`shrink`}>
          <View style={tw`flex-row flex-wrap items-center gap-2`}>
            <T style={tw`text-base font-bold text-white`}>Review Outliers</T>
            <View style={tw`rounded-full bg-accent/20 px-2.5 py-0.5`}>
              <T style={tw`text-xs font-semibold text-accent-strong`}>
                {index + 1} of {items.length}
              </T>
            </View>
            {totalCount > items.length && (
              <View style={tw`rounded-full bg-white/10 px-2 py-0.5`}>
                <T style={tw`text-xs text-white/60`}>
                  Top {items.length} of {totalCount} total
                </T>
              </View>
            )}
          </View>
          <T style={tw`mt-0.5 text-xs text-white/50`}>
            {totalCount > items.length
              ? `Reviewing the top ${items.length} most divergent ratings in this batch.`
              : 'Ratings that differed widely from what our recommender calculated.'}
          </T>
        </View>
        <Tap onPress={onClose} accessibilityLabel="Close" style={tw`rounded-lg p-1.5`} activeStyle={tw`bg-white/10`}>
          <T style={tw`text-white/50`}>✕</T>
        </Tap>
      </View>

      <OutlierCard
        key={current.tmdb_id}
        item={current}
        index={index}
        total={items.length}
        totalCount={totalCount}
        onPrev={handlePrev}
        onNext={handleNext}
        onItemUpdated={handleItemUpdated}
        onSelectFilm={onSelectFilm}
      />
    </View>
  )
}

function getExpectedReaction(item: OutlierTitle): Reaction {
  if (item.outlier_type === 'predicted_dislike_user_liked') {
    return item.predicted_match >= 35 ? 'okay' : 'disliked'
  }
  if (item.outlier_type === 'predicted_like_user_disliked') {
    return item.predicted_match >= 80 ? 'loved' : 'liked'
  }
  if (item.outlier_type === 'loved_rewatch') {
    return item.predicted_match < 40 ? 'disliked' : item.predicted_match < 60 ? 'okay' : 'liked'
  }
  return item.predicted_match >= 80
    ? 'loved'
    : item.predicted_match >= 60
      ? 'liked'
      : item.predicted_match >= 35
        ? 'okay'
        : 'disliked'
}

/** <strong> inside the banner's sentences. */
function B({ children }: { children: string }) {
  return <T style={tw`text-sm font-bold text-white/90`}>{children}</T>
}

/** One answer button in the question banner; active styles follow the web's per-answer colours. */
function ChoiceButton({
  reaction,
  active,
  tone,
  label,
  onPress,
}: {
  reaction: Reaction
  active: boolean
  tone: 'accent' | 'emerald' | 'red'
  label: string
  onPress: () => void
}) {
  const activeBox = tone === 'accent' ? tw`bg-accent/20` : tone === 'emerald' ? tw`bg-emerald-500/20` : tw`bg-red-500/20`
  const activeText = tone === 'accent' ? tw`text-accent` : tone === 'emerald' ? tw`text-emerald-300` : tw`text-red-300`
  const activeColor = tone === 'accent' ? '#f5a524' : tone === 'emerald' ? '#6ee7b7' : '#fca5a5'
  return (
    <Button
      variant={active ? 'primary' : 'ghost'}
      onPress={onPress}
      style={[tw`shrink py-2`, active ? activeBox : tw`bg-white/5`]}
    >
      <ReactionIcon reaction={reaction} size={14} color={active ? activeColor : 'rgba(255,255,255,0.8)'} />
      <T style={[tw`shrink text-xs`, active ? [activeText, tw`font-semibold`] : tw`font-semibold text-white/80`]}>{label}</T>
    </Button>
  )
}

function OutlierCard({
  item,
  index,
  total,
  totalCount,
  onPrev,
  onNext,
  onItemUpdated,
  onSelectFilm,
}: {
  item: OutlierTitle
  index: number
  total: number
  totalCount: number
  onPrev: () => void
  onNext: () => void
  onItemUpdated: (tmdbId: number, reaction: Reaction, tags: string[]) => void
  onSelectFilm?: (tmdbId: number) => void
}) {
  const queryClient = useQueryClient()
  const wide = useWindowDimensions().width >= 640
  const expected = getExpectedReaction(item)
  const [activeReaction, setActiveReaction] = useState<Reaction>((item.reaction as Reaction) || 'liked')
  const [activeTags, setActiveTags] = useState<string[]>(item.tags || [])
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [isConfirmed, setIsConfirmed] = useState(false)
  const [isCleared, setIsCleared] = useState(false)

  const showOriginal = item.original_title && item.original_title !== item.title
  const isPositive = activeReaction !== 'disliked'

  const clearRatingMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/api/v1/titles/{tmdb_id}/clear-rating', {
        params: { path: { tmdb_id: item.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: () => {
      refreshAfterReaction(queryClient, item.tmdb_id)
      setIsCleared(true)
      setIsConfirmed(true)
      setStatusMessage('Rating cleared! Kept as watched.')
      setTimeout(() => setStatusMessage(null), 3000)
    },
  })

  const confirmMutation = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/api/v1/ratings/outliers/{tmdb_id}/confirm', {
        params: { path: { tmdb_id: item.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
    },
  })

  const saveMutation = useMutation({
    mutationFn: async ({ reaction, tags }: { reaction: Reaction; tags: string[] }) => {
      const { data, error } = await api.PUT('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: item.tmdb_id } },
        body: { reaction, watched: true, tags, note: item.note ?? '' },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (_, vars) => {
      // Refresh general ratings cache, but avoid invalidating outlier-ratings during active review session
      refreshAfterReaction(queryClient, item.tmdb_id)
      onItemUpdated(item.tmdb_id, vars.reaction, vars.tags)
    },
  })

  const handleSetReaction = (reaction: Reaction) => {
    setActiveReaction(reaction)
    saveMutation.mutate({ reaction, tags: activeTags })
  }

  const handleConfirmOpinion = (reaction: Reaction, message = 'Opinion confirmed!') => {
    setIsConfirmed(true)
    setStatusMessage(message)
    setTimeout(() => setStatusMessage(null), 3000)
    confirmMutation.mutate()
    handleSetReaction(reaction)
  }

  const handleToggleTag = (tagId: string) => {
    const next = activeTags.includes(tagId)
      ? activeTags.filter((t) => t !== tagId)
      : activeTags.length < MAX_TAGS
        ? [...activeTags, tagId]
        : activeTags
    setActiveTags(next)
    saveMutation.mutate({ reaction: activeReaction, tags: next })
    confirmMutation.mutate()
    setIsConfirmed(true)
    setStatusMessage('Saved tags!')
    setTimeout(() => setStatusMessage(null), 2500)
  }

  const confirmedPill = isConfirmed && (
    <View style={tw`flex-row items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5`}>
      <T style={tw`text-xs font-medium text-emerald-300`}>✓</T>
      <T style={tw`text-xs font-medium text-emerald-300`}>Confirmed</T>
    </View>
  )

  const clearRow = (
    <View style={tw`mt-3.5 flex-row flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5`}>
      <T style={tw`text-xs text-white/50`}>Don't remember this movie?</T>
      <Tap
        onPress={() => clearRatingMutation.mutate()}
        disabled={clearRatingMutation.isPending || isCleared}
        style={tw`rounded`}
      >
        {({ focused, pressed }) => (
          <T
            style={[
              tw`text-xs font-medium underline`,
              focused || pressed ? tw`text-rose-300` : tw`text-white/70`,
              { textDecorationColor: 'rgba(255,255,255,0.2)' },
            ]}
          >
            {isCleared ? '✓ Rating cleared (kept watched)' : 'Clear rating, keep as watched'}
          </T>
        )}
      </Tap>
    </View>
  )

  return (
    <>
      {/* Movie info card */}
      <View style={tw`mt-4 flex-row gap-4 rounded-xl border border-white/10 bg-white/2 p-4`}>
        <View style={tw`w-16 shrink-0 sm:w-20`}>
          <Tap onPress={() => onSelectFilm?.(item.tmdb_id)} style={tw`w-full rounded-lg`}>
            <Poster path={item.poster_path} title={item.title} />
          </Tap>
        </View>
        <View style={tw`min-w-0 flex-1`}>
          <View style={tw`flex-row flex-wrap items-start justify-between gap-2`}>
            <View style={tw`min-w-0 shrink`}>
              <Tap onPress={() => onSelectFilm?.(item.tmdb_id)} style={tw`self-start rounded`}>
                {({ focused, pressed }) => (
                  <T numberOfLines={1} style={[tw`font-semibold text-white`, (focused || pressed) && tw`text-accent`]}>
                    {item.title}
                  </T>
                )}
              </Tap>
              <T style={tw`text-xs text-white/50`}>
                {[item.year, showOriginal ? item.original_title : languageName(item.original_language)]
                  .filter(Boolean)
                  .join(' · ')}
              </T>
            </View>
            {statusMessage && (
              <View style={tw`flex-row items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5`}>
                <T style={tw`text-xs font-medium text-emerald-300`}>✓</T>
                <T style={tw`text-xs font-medium text-emerald-300`}>{statusMessage}</T>
              </View>
            )}
          </View>

          {item.genres.length > 0 && (
            <T numberOfLines={1} style={tw`mt-1 text-xs text-white/40`}>
              {item.genres.join(', ')}
            </T>
          )}

          {/* Comparison */}
          <View
            style={tw`mt-3 flex-row flex-wrap items-center gap-x-3.5 gap-y-1.5 self-start rounded-lg border border-white/10 bg-white/5 px-3 py-1.5`}
          >
            <View style={tw`flex-row items-center gap-1.5`}>
              <T style={tw`text-xs text-white/50`}>Expected:</T>
              <ReactionBadge reaction={expected} size="xs" />
            </View>
            {wide && (
              <T accessibilityElementsHidden importantForAccessibility="no" style={tw`text-xs text-white/20`}>
                ·
              </T>
            )}
            <View style={tw`flex-row items-center gap-1.5`}>
              <T style={tw`text-xs text-white/50`}>Your rating:</T>
              {isCleared ? (
                <T style={tw`text-xs text-white/50 italic`}>Cleared (Kept watched)</T>
              ) : (
                <ReactionBadge reaction={activeReaction} size="xs" />
              )}
            </View>
          </View>
        </View>
      </View>

      {/* Question Context Banner */}
      <View style={tw`mt-4`}>
        {item.outlier_type === 'loved_rewatch' ? (
          <View style={tw`rounded-xl border border-accent/30 bg-accent/10 p-4`}>
            <View style={tw`flex-row items-center justify-between`}>
              <T style={tw`text-sm font-semibold text-accent-strong`}>❤️ Rewatch check</T>
              {confirmedPill}
            </View>
            <T style={tw`mt-1 text-sm text-white/90`}>
              You marked this movie <B>Loved</B>, but our recommender expected a <B>{`${item.predicted_match}% match`}</B>.
            </T>
            <T style={tw`mt-2 text-sm font-medium text-white`}>Would you really watch this movie again?</T>
            <View style={tw`mt-3 flex-row flex-wrap gap-2.5`}>
              <ChoiceButton
                reaction="liked"
                active={activeReaction === 'liked'}
                tone="accent"
                label="No, once was enough (Change to Liked)"
                onPress={() => handleConfirmOpinion('liked', 'Rating changed to Liked!')}
              />
              <ChoiceButton
                reaction="loved"
                active={activeReaction === 'loved'}
                tone="emerald"
                label="Yes, I'd watch it again! (Keep Loved)"
                onPress={() => handleConfirmOpinion('loved', 'Opinion confirmed! Kept Loved.')}
              />
            </View>
            {clearRow}
          </View>
        ) : item.outlier_type === 'predicted_dislike_user_liked' ? (
          <View style={tw`rounded-xl border border-amber-500/30 bg-amber-500/10 p-4`}>
            <View style={tw`flex-row items-center justify-between`}>
              <T style={tw`text-sm font-semibold text-amber-300`}>⚡ Unexpected favorite</T>
              {confirmedPill}
            </View>
            <T style={tw`mt-1 text-sm text-white/90`}>
              Our recommender thought this wouldn't suit your taste (predicted <B>{`${item.predicted_match}% match`}</B>), but
              your rating is <B>Liked</B>.
            </T>
            <T style={tw`mt-2 text-sm font-medium text-white`}>
              Did you genuinely enjoy it, or should it be a Disliked movie?
            </T>
            <View style={tw`mt-3 flex-row flex-wrap gap-2.5`}>
              <ChoiceButton
                reaction="disliked"
                active={activeReaction === 'disliked'}
                tone="red"
                label="Actually, didn't like it (Lower to Didn't like)"
                onPress={() => handleConfirmOpinion('disliked', 'Lowered to Didn’t like!')}
              />
              <ChoiceButton
                reaction="liked"
                active={activeReaction === 'liked'}
                tone="accent"
                label="I genuinely liked it (Keep Liked)"
                onPress={() => handleConfirmOpinion('liked', 'Opinion confirmed! Kept Liked.')}
              />
            </View>
            {clearRow}
          </View>
        ) : (
          <View style={tw`rounded-xl border border-rose-500/30 bg-rose-500/10 p-4`}>
            <View style={tw`flex-row items-center justify-between`}>
              <T style={tw`text-sm font-semibold text-rose-300`}>💔 Unexpected dislike</T>
              {confirmedPill}
            </View>
            <T style={tw`mt-1 text-sm text-white/90`}>
              Based on your taste in similar movies, we predicted a strong <B>{`${item.predicted_match}% match`}</B>, but you
              disliked it.
            </T>
            <T style={tw`mt-2 text-sm font-medium text-white`}>Tell us what went wrong so we know what to avoid:</T>
            <View style={tw`mt-3 flex-row flex-wrap gap-2.5`}>
              <ChoiceButton
                reaction="disliked"
                active={activeReaction === 'disliked'}
                tone="red"
                label="Confirm Didn't like (select reasons below)"
                onPress={() => handleConfirmOpinion('disliked', 'Opinion confirmed! Kept Didn’t like.')}
              />
              <ChoiceButton
                reaction="liked"
                active={activeReaction === 'liked'}
                tone="accent"
                label="I actually liked it (Raise to Liked)"
                onPress={() => handleConfirmOpinion('liked', 'Raised to Liked!')}
              />
            </View>
            {clearRow}
          </View>
        )}
      </View>

      {/* Tags section */}
      {isCleared ? (
        <View style={tw`mt-5 items-center rounded-xl border border-white/10 bg-white/2 p-4`}>
          <T style={tw`text-center text-xs text-white/60`}>
            Rating removed from taste modeling. Film remains marked as watched in your library.
          </T>
        </View>
      ) : (
        <View style={tw`mt-5 gap-4 rounded-xl border border-white/10 bg-white/2 p-4`}>
          <View style={tw`flex-row items-center justify-between gap-2`}>
            <T style={tw`shrink text-xs font-semibold tracking-wider text-white/70 uppercase`}>
              What worked &amp; what didn’t?
            </T>
            <T style={tw`text-xs text-white/40`}>
              {activeTags.length} of {MAX_TAGS} selected
            </T>
          </View>

          {(isPositive
            ? [
                { positive: true, title: '+ What worked', options: item.liked_tags },
                { positive: false, title: '− What didn’t work', options: item.disliked_tags },
              ]
            : [
                { positive: false, title: '− What didn’t work', options: item.disliked_tags },
                { positive: true, title: '+ What worked', options: item.liked_tags },
              ]
          ).map((group) => (
            <View key={group.title}>
              <T style={tw`text-[11px] font-medium text-white/55`}>{group.title}</T>
              <View style={tw`mt-2 flex-row flex-wrap gap-2`}>
                {group.options.map((tag) => {
                  const selected = activeTags.includes(tag.id)
                  const disabled = !selected && activeTags.length >= MAX_TAGS
                  return (
                    <Tap
                      key={tag.id}
                      onPress={() => handleToggleTag(tag.id)}
                      disabled={disabled}
                      accessibilityState={{ selected, disabled }}
                      style={[
                        tw`flex-row items-center gap-1.5 rounded-full border px-2.5 py-1`,
                        selected
                          ? group.positive
                            ? tw`border-emerald-500/60 bg-emerald-500/20`
                            : tw`border-rose-500/60 bg-rose-500/20`
                          : tw`border-white/10 bg-white/5`,
                        disabled && tw`opacity-35`,
                      ]}
                      activeStyle={!selected && (group.positive ? tw`border-emerald-500/30` : tw`border-rose-500/30`)}
                    >
                      <TagIcon
                        tagId={tag.id}
                        size={14}
                        color={
                          selected
                            ? group.positive
                              ? '#a7f3d0'
                              : '#fecdd3'
                            : group.positive
                              ? 'rgba(52,211,153,0.8)'
                              : 'rgba(251,113,133,0.8)'
                        }
                      />
                      <T
                        style={[
                          tw`text-xs`,
                          selected
                            ? group.positive
                              ? tw`font-medium text-emerald-200`
                              : tw`font-medium text-rose-200`
                            : tw`text-white/70`,
                        ]}
                      >
                        {tag.label}
                      </T>
                    </Tap>
                  )
                })}
              </View>
            </View>
          ))}
        </View>
      )}

      {saveMutation.error && <ErrorText style={tw`mt-3`}>{saveMutation.error.message}</ErrorText>}

      {/* Navigation Footer */}
      <View style={tw`mt-6 flex-row flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4`}>
        <View style={tw`flex-row items-center gap-2`}>
          <Button variant="ghost" onPress={onPrev} disabled={index === 0} style={tw`py-1.5`} textStyle={tw`text-xs`}>
            ← Previous
          </Button>
          <Button variant="ghost" onPress={onNext} style={tw`py-1.5`} textStyle={tw`text-xs text-white/60`}>
            Skip
          </Button>
        </View>

        <View style={tw`flex-row items-center gap-2`}>
          <Button onPress={onNext} style={tw`py-1.5`} textStyle={tw`text-xs`}>
            {index < total - 1
              ? 'Next Outlier →'
              : totalCount > total
                ? `Finish Batch (${total} of ${totalCount})`
                : 'Finish & Close'}
          </Button>
        </View>
      </View>
    </>
  )
}
