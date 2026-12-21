import type { ImportRow } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, errorMessage, ratingToReaction, useDebouncedSearch } from './api'
import { languageName } from './intl'
import { Link, useParams } from './nav'
import { ReactionBadge } from './RateDialog'
import { tw } from './tw'
import { Button, ErrorText, Grid, Input, Poster, T, Tap } from './ui'

export default function Review() {
  const jobId = Number(useParams().jobId)
  const rows = useQuery({
    queryKey: ['import-rows', jobId],
    queryFn: async () =>
      (await api.GET('/api/v1/imports/{job_id}/rows', { params: { path: { job_id: jobId } } }))
        .data ?? [],
  })

  return (
    <View>
      <Link to="/settings/imports" style={tw`text-sm text-white/55`}>
        ← Import & Export
      </Link>
      <T accessibilityRole="header" style={tw`mt-3 text-2xl font-semibold`}>
        Review matches
      </T>
      <T style={tw`mt-2 max-w-prose text-white/60`}>
        These rows matched more than one movie, or none. Pick the right one, search for it, or skip it.
      </T>
      {rows.data?.length === 0 && (
        <T style={tw`mt-8 text-sm text-emerald-300`}>All done. Every row is matched or skipped.</T>
      )}
      <View style={tw`mt-8 gap-6`}>
        {rows.data?.map((row) => (
          <ReviewRow key={row.id} jobId={jobId} row={row} />
        ))}
      </View>
    </View>
  )
}

function ReviewRow({ jobId, row }: { jobId: number; row: ImportRow }) {
  const queryClient = useQueryClient()
  const [query, setQuery] = useState(row.title)
  const [edited, setEdited] = useState(false)
  const [debouncedQuery, flushQuery] = useDebouncedSearch(query, 300)

  const search = useQuery({
    queryKey: ['catalog-search-review', row.id, debouncedQuery],
    enabled: edited && debouncedQuery.length >= 1,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/v1/catalog/search', {
        params: { query: { query: debouncedQuery } },
        signal,
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const resolve = useMutation({
    mutationFn: async (tmdbId: number | null) => {
      const { error } = await api.POST('/api/v1/imports/{job_id}/rows/{row_id}/resolve', {
        params: { path: { job_id: jobId, row_id: row.id } },
        body: { tmdb_id: tmdbId },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['import-rows', jobId] })
      queryClient.invalidateQueries({ queryKey: ['imports'] })
      queryClient.invalidateQueries({ queryKey: ['ratings'] })
    },
  })
  const submit = () => {
    if (query.trim()) {
      setEdited(true)
      flushQuery()
    }
  }
  const results = edited && debouncedQuery.length >= 1 ? (search.data ?? null) : null
  const candidates = results ?? row.candidates

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row flex-wrap items-baseline justify-between gap-3`}>
        <View style={tw`flex-1`}>
          <T style={tw`font-semibold`}>
            {row.title} <T style={tw`font-normal text-white/45`}>{row.year}</T>
          </T>
          <View style={tw`mt-0.5 flex-row flex-wrap items-center gap-1.5`}>
            <T style={tw`text-sm text-white/55`}>{row.message}</T>
            {row.rating != null && (
              <>
                <T style={tw`text-sm text-white/55`}>· your rating:</T>
                <ReactionBadge reaction={ratingToReaction(row.rating)} size="xs" />
              </>
            )}
          </View>
        </View>
        <Button variant="ghost" onPress={() => resolve.mutate(null)} disabled={resolve.isPending}>
          Skip
        </Button>
      </View>
      {candidates.length > 0 && (
        <Grid cols={{ base: 3, sm: 5 }} gap={12} style={tw`mt-4`}>
          {candidates.map((c) => (
            <Tap
              key={c.tmdb_id}
              onPress={() => resolve.mutate(c.tmdb_id)}
              disabled={resolve.isPending}
              style={tw`rounded-lg`}
            >
              <Poster path={c.poster_path} title={c.title} />
              <T numberOfLines={1} style={tw`mt-1.5 text-sm font-medium`}>
                {c.title}
              </T>
              <T numberOfLines={1} style={tw`text-xs text-white/45`}>
                {[c.year, languageName(c.original_language)].filter(Boolean).join(' · ')}
              </T>
            </Tap>
          ))}
        </Grid>
      )}
      <View style={tw`mt-4 flex-row gap-2`}>
        <Input
          value={query}
          onChangeText={(text) => {
            setQuery(text)
            setEdited(true)
          }}
          accessibilityLabel="Search TMDb"
          onSubmitEditing={submit}
          returnKeyType="search"
          style={tw`min-w-0 flex-1`}
        />
        <Button variant="ghost" onPress={submit} disabled={search.isFetching}>
          {search.isFetching ? 'Searching…' : 'Search'}
        </Button>
      </View>
      {results?.length === 0 && <T style={tw`mt-2 text-sm text-white/50`}>No movies found.</T>}
      {(search.error || resolve.error) && (
        <ErrorText style={tw`mt-3`}>{(search.error ?? resolve.error)?.message}</ErrorText>
      )}
    </View>
  )
}
