import type { GroupItem } from '@iwanttowatch/api-client'
import { tallyPassAndPlay, type PassAndPlayChoice } from '@iwanttowatch/core'
import { useMemo, useState } from 'react'
import { View } from 'react-native'
import { languageName } from './intl'
import { WatchBadges } from './Streaming'
import { ImdbBadge, MatchBadge } from './TitleDialog'
import { tw } from './tw'
import { Button, CloseButton, Dialog, Input, Poster, T, Tap } from './ui'

type Phase = 'setup' | 'handoff' | 'voting' | 'results'

const ROUND_SIZES = [5, 8, 12] as const

/**
 * Single-device offline Pass-and-Play Watch Together modal.
 * Works identically in Local mode (no server) and Server mode:
 * blends with the active Watch Together picks (household / child profiles / uploaded taste cards),
 * hides each player's votes behind a handoff screen, and ranks the consensus winner.
 */
export function PassAndPlayDialog({
  visible,
  onClose,
  candidates,
  defaultPlayers,
  onOpenTitle,
}: {
  visible: boolean
  onClose: () => void
  candidates: GroupItem[]
  defaultPlayers: string[]
  onOpenTitle: (tmdbId: number) => void
}) {
  const initialPlayers = defaultPlayers.length >= 2 ? defaultPlayers.slice(0, 6) : [defaultPlayers[0] || 'Me', 'Friend 2']
  const [phase, setPhase] = useState<Phase>('setup')
  const [players, setPlayers] = useState<string[]>(initialPlayers)
  const [newPlayer, setNewPlayer] = useState('')
  const [roundSize, setRoundSize] = useState<number>(8)
  const [playerIndex, setPlayerIndex] = useState(0)
  const [filmIndex, setFilmIndex] = useState(0)
  const [votes, setVotes] = useState<Record<string, Record<number, PassAndPlayChoice>>>({})

  const effectiveSize = Math.min(roundSize, candidates.length)
  const deck = useMemo(() => candidates.slice(0, effectiveSize), [candidates, effectiveSize])

  const reset = () => {
    setPhase('setup')
    setPlayerIndex(0)
    setFilmIndex(0)
    setVotes({})
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  const cleanPlayers = players.map((p) => p.trim()).filter(Boolean)

  const addPlayer = () => {
    const trimmed = newPlayer.trim()
    if (!trimmed || cleanPlayers.length >= 6 || cleanPlayers.includes(trimmed)) return
    setPlayers([...players, trimmed])
    setNewPlayer('')
  }

  const removePlayer = (index: number) => {
    if (players.length <= 2) return
    setPlayers(players.filter((_, i) => i !== index))
  }

  const startSession = () => {
    if (cleanPlayers.length < 2 || deck.length === 0) return
    const emptyVotes: Record<string, Record<number, PassAndPlayChoice>> = {}
    for (const name of cleanPlayers) emptyVotes[name] = {}
    setVotes(emptyVotes)
    setPlayerIndex(0)
    setFilmIndex(0)
    setPhase('handoff')
  }

  const currentPlayer = cleanPlayers[playerIndex] ?? 'Player'
  const currentFilm = deck[filmIndex]

  const castVote = (choice: PassAndPlayChoice) => {
    if (!currentFilm) return
    const updated = {
      ...votes,
      [currentPlayer]: {
        ...(votes[currentPlayer] ?? {}),
        [currentFilm.tmdb_id]: choice,
      },
    }
    setVotes(updated)

    if (filmIndex + 1 < deck.length) {
      setFilmIndex(filmIndex + 1)
    } else if (playerIndex + 1 < cleanPlayers.length) {
      setPlayerIndex(playerIndex + 1)
      setFilmIndex(0)
      setPhase('handoff')
    } else {
      setPhase('results')
    }
  }

  const undoVote = () => {
    if (filmIndex <= 0) return
    const prevFilm = deck[filmIndex - 1]
    if (!prevFilm) return
    const playerVotes = { ...(votes[currentPlayer] ?? {}) }
    delete playerVotes[prevFilm.tmdb_id]
    setVotes({ ...votes, [currentPlayer]: playerVotes })
    setFilmIndex(filmIndex - 1)
  }

  const ranked = useMemo(
    () => (phase === 'results' ? tallyPassAndPlay(deck, votes) : []),
    [phase, deck, votes],
  )

  return (
    <Dialog visible={visible} onClose={handleClose} maxWidth={560} label="Pass & Play Watch Together">
      <View style={tw`p-5`}>
        <View style={tw`flex-row items-start justify-between gap-3`}>
          <View style={tw`flex-1`}>
            <T style={tw`text-xs font-medium tracking-wide text-accent uppercase`}>Pass & Play</T>
            <T accessibilityRole="header" style={tw`mt-0.5 text-lg font-semibold text-white`}>
              {phase === 'setup'
                ? 'Vote together on one phone'
                : phase === 'handoff'
                  ? `Pass to ${currentPlayer}`
                  : phase === 'voting'
                    ? `${currentPlayer}’s turn`
                    : 'Tonight’s consensus'}
            </T>
          </View>
          <CloseButton onPress={handleClose} />
        </View>

        {phase === 'setup' && (
          <View style={tw`mt-4 gap-5`}>
            <T style={tw`text-sm text-white/60`}>
              Take turns rating the top Watch Together films offline. Everyone’s picks stay private until the final reveal.
            </T>

            <View>
              <T style={tw`mb-2 text-sm font-medium text-white/80`}>
                Who’s watching? ({cleanPlayers.length}/6)
              </T>
              <View style={tw`flex-row flex-wrap gap-2`}>
                {players.map((name, idx) => (
                  <View
                    key={`${name}-${idx}`}
                    style={tw`flex-row items-center gap-1.5 rounded-full border border-white/15 bg-white/5 py-1 pr-2 pl-3`}
                  >
                    <T style={tw`text-sm text-white`}>{name}</T>
                    {players.length > 2 && (
                      <Tap
                        accessibilityLabel={`Remove ${name}`}
                        onPress={() => removePlayer(idx)}
                        style={tw`rounded-full px-1`}
                      >
                        <T style={tw`text-xs text-white/50`}>×</T>
                      </Tap>
                    )}
                  </View>
                ))}
              </View>
              {cleanPlayers.length < 6 && (
                <View style={tw`mt-3 flex-row gap-2`}>
                  <Input
                    value={newPlayer}
                    onChangeText={setNewPlayer}
                    placeholder="Add another person…"
                    onSubmitEditing={addPlayer}
                    style={tw`flex-1`}
                  />
                  <Button variant="ghost" style={tw`border border-white/10`} onPress={addPlayer}>
                    Add
                  </Button>
                </View>
              )}
            </View>

            <View>
              <T style={tw`mb-2 text-sm font-medium text-white/80`}>Films per round</T>
              <View style={tw`flex-row gap-2`}>
                {ROUND_SIZES.map((count) => {
                  const selected = roundSize === count
                  return (
                    <Tap
                      key={count}
                      accessibilityState={{ selected }}
                      onPress={() => setRoundSize(count)}
                      style={[
                        tw`rounded-lg border px-3.5 py-1.5`,
                        selected ? tw`border-accent bg-accent/15` : tw`border-white/10 bg-white/5`,
                      ]}
                    >
                      <T style={[tw`text-sm`, selected ? tw`font-semibold text-accent-strong` : tw`text-white/70`]}>
                        {Math.min(count, candidates.length)} films
                      </T>
                    </Tap>
                  )
                })}
              </View>
            </View>

            <Button
              style={tw`w-full`}
              disabled={cleanPlayers.length < 2 || deck.length === 0}
              onPress={startSession}
            >
              {deck.length === 0
                ? 'No candidate films available'
                : `Start with ${cleanPlayers.length} players (${deck.length} films)`}
            </Button>
          </View>
        )}

        {phase === 'handoff' && (
          <View style={tw`my-6 items-center gap-4 rounded-2xl border border-accent/25 bg-accent/5 p-6`}>
            <View style={tw`size-14 items-center justify-center rounded-full bg-accent/20`}>
              <T style={tw`text-2xl font-bold text-accent-strong`}>
                {currentPlayer.slice(0, 1).toUpperCase()}
              </T>
            </View>
            <T style={tw`text-center text-lg font-semibold text-white`}>
              Pass the device to {currentPlayer}
            </T>
            <T style={tw`text-center text-sm text-white/60`}>
              Player {playerIndex + 1} of {cleanPlayers.length} · Vote Yes, Maybe, or No on {deck.length} films.
              Other players’ votes are hidden.
            </T>
            <Button style={tw`mt-2 w-full`} onPress={() => setPhase('voting')}>
              {`I’m ${currentPlayer} — show films`}
            </Button>
          </View>
        )}

        {phase === 'voting' && currentFilm && (
          <View style={tw`mt-4 gap-4`}>
            <View style={tw`flex-row items-center justify-between`}>
              <T style={tw`text-xs font-medium text-white/55`}>
                Film {filmIndex + 1} of {deck.length}
              </T>
              {filmIndex > 0 && (
                <Tap onPress={undoVote} style={tw`px-2 py-0.5`}>
                  <T style={tw`text-xs text-accent`}>Undo previous</T>
                </Tap>
              )}
            </View>
            <View style={tw`h-1.5 w-full overflow-hidden rounded-full bg-white/10`}>
              <View
                style={[
                  tw`h-full rounded-full bg-accent`,
                  { width: `${Math.round(((filmIndex + 1) / deck.length) * 100)}%` },
                ]}
              />
            </View>

            <View style={tw`flex-row gap-4 rounded-xl border border-white/10 bg-white/3 p-3.5`}>
              <Poster path={currentFilm.poster_path} title={currentFilm.title} style={tw`w-24 rounded-lg`} />
              <View style={tw`min-w-0 flex-1 gap-1.5`}>
                <T style={tw`text-base font-semibold text-white`}>{currentFilm.title}</T>
                <T style={tw`text-xs text-white/55`}>
                  {[currentFilm.year, languageName(currentFilm.original_language), currentFilm.genres.slice(0, 2).join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                </T>
                <View style={tw`mt-0.5 flex-row flex-wrap items-center gap-1.5`}>
                  <MatchBadge match={currentFilm.match} />
                  {currentFilm.imdb && <ImdbBadge imdb={currentFilm.imdb} />}
                </View>
                <WatchBadges availability={currentFilm.availability} />
                {!!currentFilm.reasons?.[0] && (
                  <T numberOfLines={3} style={tw`mt-1 text-xs text-white/60`}>
                    {currentFilm.reasons[0]}
                  </T>
                )}
              </View>
            </View>

            <View style={tw`flex-row gap-2.5 pt-1`}>
              <Tap
                onPress={() => castVote('no')}
                style={tw`flex-1 items-center rounded-xl border border-red-400/35 bg-red-500/15 py-3.5`}
                activeStyle={tw`bg-red-500/30`}
              >
                <T style={tw`text-sm font-semibold text-red-200`}>✕ No</T>
              </Tap>
              <Tap
                onPress={() => castVote('maybe')}
                style={tw`flex-1 items-center rounded-xl border border-amber-400/35 bg-amber-500/15 py-3.5`}
                activeStyle={tw`bg-amber-500/30`}
              >
                <T style={tw`text-sm font-semibold text-amber-200`}>~ Maybe</T>
              </Tap>
              <Tap
                onPress={() => castVote('yes')}
                style={tw`flex-1 items-center rounded-xl border border-emerald-400/45 bg-emerald-500/20 py-3.5`}
                activeStyle={tw`bg-emerald-500/35`}
              >
                <T style={tw`text-sm font-semibold text-emerald-200`}>✓ Yes!</T>
              </Tap>
            </View>
          </View>
        )}

        {phase === 'results' && (
          <View style={tw`mt-4 gap-3`}>
            {ranked.map((entry, idx) => {
              const winner = idx === 0 && !entry.vetoed
              return (
                <Tap
                  key={entry.item.tmdb_id}
                  onPress={() => {
                    onOpenTitle(entry.item.tmdb_id)
                  }}
                  style={[
                    tw`flex-row gap-3 rounded-xl border p-3`,
                    winner
                      ? tw`border-accent/60 bg-accent/10`
                      : entry.vetoed
                        ? tw`border-white/5 bg-white/2 opacity-65`
                        : tw`border-white/10 bg-white/3`,
                  ]}
                >
                  <Poster path={entry.item.poster_path} title={entry.item.title} style={tw`w-14 rounded-lg`} />
                  <View style={tw`min-w-0 flex-1 gap-1`}>
                    <View style={tw`flex-row items-center justify-between gap-2`}>
                      <T numberOfLines={1} style={tw`flex-1 text-sm font-semibold text-white`}>
                        {winner ? `🏆 ${entry.item.title}` : `#${idx + 1} ${entry.item.title}`}
                      </T>
                      <MatchBadge match={entry.item.match} />
                    </View>
                    <View style={tw`flex-row flex-wrap gap-1.5`}>
                      {entry.yes.length > 0 && (
                        <View style={tw`rounded-md bg-emerald-500/15 px-2 py-0.5`}>
                          <T style={tw`text-[11px] text-emerald-300`}>✓ {entry.yes.join(', ')}</T>
                        </View>
                      )}
                      {entry.maybe.length > 0 && (
                        <View style={tw`rounded-md bg-amber-500/15 px-2 py-0.5`}>
                          <T style={tw`text-[11px] text-amber-300`}>~ {entry.maybe.join(', ')}</T>
                        </View>
                      )}
                      {entry.no.length > 0 && (
                        <View style={tw`rounded-md bg-red-500/15 px-2 py-0.5`}>
                          <T style={tw`text-[11px] text-red-300`}>✕ {entry.no.join(', ')}</T>
                        </View>
                      )}
                    </View>
                    <WatchBadges availability={entry.item.availability} />
                  </View>
                </Tap>
              )
            })}

            <View style={tw`mt-2 flex-row gap-2`}>
              <Button variant="ghost" style={tw`flex-1 border border-white/10`} onPress={reset}>
                Play again
              </Button>
              <Button style={tw`flex-1`} onPress={handleClose}>
                Done
              </Button>
            </View>
          </View>
        )}
      </View>
    </Dialog>
  )
}
