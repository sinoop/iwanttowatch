import type { Ballot, BallotFilm } from '@iwanttowatch/api-client'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { api, errorMessage, formatReleaseDate, useDebouncedSearch } from './api'
import { WatchBadges } from './Streaming'
import { tw } from './tw'
import { Button, ErrorText, Field, Grid, Input, Poster, T, Tap } from './ui'

type Choice = 'yes' | 'maybe' | 'no' | 'seen'

const CHOICES: { value: Choice; label: string }[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'maybe', label: 'Maybe' },
  { value: 'no', label: 'No' },
  { value: 'seen', label: 'Seen it' },
]

/** The page guests open from a vote link: no account, just a first name and a vote per film. */
export default function Vote({ token }: { token: string }) {
  const storageKey = `iwanttowatch-voter-${token}`
  const [voter, setVoter] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let cancelled = false
    void AsyncStorage.getItem(storageKey)
      .catch(() => null)
      .then((stored) => {
        if (cancelled) return
        setVoter(stored)
        setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [storageKey])
  const queryClient = useQueryClient()
  const key = ['vote', token, voter]
  const ballot = useQuery({
    queryKey: key,
    enabled: loaded,
    queryFn: async () => {
      const { data, error, response } = await api.GET('/api/v1/vote/{token}', {
        params: { path: { token }, header: { 'x-voter': voter } },
      })
      if (response.status === 404) return null
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const cast = useMutation({
    mutationFn: async ({ tmdbId, choice }: { tmdbId: number; choice: Choice }) => {
      const { error } = await api.PUT('/api/v1/vote/{token}/votes/{tmdb_id}', {
        params: { path: { token, tmdb_id: tmdbId }, header: { 'x-voter': voter } },
        body: { choice },
      })
      if (error) throw new Error(errorMessage(error))
    },
    // Show the vote at once; a failure reloads the ballot.
    onMutate: ({ tmdbId, choice }) =>
      queryClient.setQueryData<Ballot | null>(key, (old) => old && { ...old, votes: { ...old.votes, [tmdbId]: choice } }),
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
  })

  const joined = (voterToken: string) => {
    void AsyncStorage.setItem(storageKey, voterToken)
    setVoter(voterToken)
  }

  return (
    <ScrollView style={tw`flex-1 bg-page`} keyboardShouldPersistTaps="handled">
      <View style={tw`w-full max-w-2xl self-center px-4 py-8 sm:px-6`}>
        <T accessibilityRole="header" style={tw`text-2xl font-semibold`}>
          Movie night vote
        </T>
        {!loaded || ballot.isPending ? (
          <T style={tw`mt-4 text-sm text-white/50`}>Loading…</T>
        ) : ballot.error ? (
          <ErrorText style={tw`mt-4`}>{ballot.error.message}</ErrorText>
        ) : !ballot.data ? (
          <T style={tw`mt-4 text-white/60`}>This vote has ended, or the link is wrong. Ask your host for a new one.</T>
        ) : !voter ? (
          <Join token={token} expiresAt={ballot.data.expires_at} onJoined={joined} />
        ) : (
          <>
            <T style={tw`mt-1 text-white/60`}>
              Vote on each film; your host sees the results. You’ve voted on {Object.keys(ballot.data.votes).length} of{' '}
              {ballot.data.films.length}.
            </T>
            {cast.error && <ErrorText style={tw`mt-4`}>{cast.error.message}</ErrorText>}
            <View style={tw`mt-6 gap-4`} accessibilityLabel="Films to vote on">
              {ballot.data.films.map((film) => (
                <FilmVote
                  key={film.tmdb_id}
                  film={film}
                  choice={ballot.data!.votes[film.tmdb_id] as Choice | undefined}
                  onVote={(choice) => cast.mutate({ tmdbId: film.tmdb_id, choice })}
                />
              ))}
            </View>
            {ballot.data.can_add && <AddFilm token={token} voter={voter} />}
            <T style={tw`mt-8 text-xs text-white/40`}>
              Open until {new Date(ballot.data.expires_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
              Your name and votes are deleted when the vote ends.
            </T>
          </>
        )}
      </View>
    </ScrollView>
  )
}

function Join({ token, expiresAt, onJoined }: { token: string; expiresAt: string; onJoined: (voter: string) => void }) {
  const [name, setName] = useState('')
  const join = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/vote/{token}/join', {
        params: { path: { token } },
        body: { name },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => onJoined(data.voter_token),
  })
  // The web form's required name.
  const submit = () => {
    if (name.trim()) join.mutate()
  }
  return (
    <View style={tw`mt-4 max-w-sm gap-4`}>
      <T style={tw`text-white/60`}>
        Help pick tonight’s film. No account needed: enter your first name, then vote yes, maybe, or no on each film.
      </T>
      <Field
        label="Your first name"
        value={name}
        onChangeText={setName}
        maxLength={32}
        autoFocus
        autoCapitalize="words"
        onSubmitEditing={submit}
        returnKeyType="go"
      />
      {join.error && <ErrorText>{join.error.message}</ErrorText>}
      <Button style={tw`self-start`} onPress={submit} disabled={join.isPending || !name.trim()}>
        Start voting
      </Button>
      <T style={tw`text-xs text-white/40`}>
        Open until {new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
      </T>
    </View>
  )
}

function FilmVote({ film, choice, onVote }: { film: BallotFilm; choice: Choice | undefined; onVote: (choice: Choice) => void }) {
  const details = [
    formatReleaseDate(film.release_date, film.year),
    film.status,
    film.runtime ? `${Math.floor(film.runtime / 60)}h ${film.runtime % 60}m` : null,
    film.genres.slice(0, 2).join(', ') || null,
  ].filter(Boolean)
  return (
    <View style={tw`flex-row gap-3 rounded-xl border border-white/10 p-3`}>
      <View style={tw`w-16 shrink-0 sm:w-20`}>
        <Poster path={film.poster_path} title={film.title} />
      </View>
      <View style={tw`min-w-0 flex-1`}>
        <T accessibilityRole="header" style={tw`text-base leading-snug font-medium`}>
          {film.title}
        </T>
        {film.original_title !== film.title && <T style={tw`text-xs text-white/50`}>{film.original_title}</T>}
        <T style={tw`text-xs text-white/50`}>{details.join(' · ')}</T>
        <WatchBadges availability={film.availability} />
        <View accessibilityRole="radiogroup" accessibilityLabel={`Your vote on ${film.title}`}>
          <Grid cols={4} gap={6} style={tw`mt-2`}>
            {CHOICES.map((c) => {
              const on = choice === c.value
              return (
                <Tap
                  key={c.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => onVote(c.value)}
                  style={[
                    tw`items-center rounded-lg border px-1 py-1.5`,
                    on ? (c.value === 'no' ? tw`border-red-400/60 bg-red-500/15` : tw`border-accent bg-accent/15`) : tw`border-white/10`,
                  ]}
                  activeStyle={on ? undefined : tw`border-white/25`}
                >
                  <T
                    numberOfLines={1}
                    style={[tw`text-sm`, on ? (c.value === 'no' ? tw`text-red-200` : tw`text-accent-strong`) : tw`text-white/65`]}
                  >
                    {c.label}
                  </T>
                </Tap>
              )
            })}
          </Grid>
        </View>
      </View>
    </View>
  )
}

function AddFilm({ token, voter }: { token: string; voter: string }) {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [debouncedQuery, flushQuery] = useDebouncedSearch(query, 300, 2)
  const results = useQuery({
    queryKey: ['vote-search', token, debouncedQuery],
    enabled: debouncedQuery.length >= 2,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/v1/vote/{token}/search', {
        params: { path: { token }, query: { query: debouncedQuery } },
        signal,
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const add = useMutation({
    mutationFn: async (tmdbId: number) => {
      const { error } = await api.POST('/api/v1/vote/{token}/films/{tmdb_id}', {
        params: { path: { token, tmdb_id: tmdbId }, header: { 'x-voter': voter } },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vote', token] })
      queryClient.invalidateQueries({ queryKey: ['vote-search', token] })
    },
  })
  const submit = () => {
    if (query.trim().length >= 2) flushQuery()
  }
  return (
    <View style={tw`mt-8 rounded-xl border border-white/10 p-4`}>
      <T accessibilityRole="header" style={tw`text-sm font-medium`}>
        Add a film
      </T>
      <T style={tw`mt-1 text-xs text-white/50`}>Only films your host can play are listed.</T>
      <View style={tw`mt-3 flex-row gap-2`}>
        <Input
          value={query}
          onChangeText={setQuery}
          placeholder="Search for a film"
          accessibilityLabel="Search for a film"
          onSubmitEditing={submit}
          returnKeyType="search"
          style={tw`min-w-0 flex-1`}
        />
        <Button variant="ghost" style={tw`border border-white/10`} onPress={submit} disabled={results.isFetching}>
          {results.isFetching ? 'Searching…' : 'Search'}
        </Button>
      </View>
      {(results.error || add.error) && <ErrorText style={tw`mt-3`}>{(results.error ?? add.error)?.message}</ErrorText>}
      {results.data && (
        <View style={tw`mt-3 gap-2`}>
          {results.data.length === 0 && <T style={tw`text-sm text-white/50`}>Nothing your host can play matches that.</T>}
          {results.data.map((r) => (
            <View key={r.tmdb_id} style={tw`flex-row items-center gap-3`}>
              <T style={tw`flex-1 text-sm`}>
                {r.title} {r.year && <T style={tw`text-sm text-white/45`}>({r.year})</T>}
              </T>
              {r.on_ballot ? (
                <T style={tw`text-xs text-white/45`}>On the ballot</T>
              ) : (
                <Button variant="ghost" style={tw`border border-white/10 px-3 py-1`} disabled={add.isPending} onPress={() => add.mutate(r.tmdb_id)}>
                  Add
                </Button>
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  )
}
