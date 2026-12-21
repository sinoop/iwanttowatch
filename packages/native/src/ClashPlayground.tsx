import type { components, TitleReaction } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { View } from 'react-native'
import { api, errorMessage } from './api'
import { Link } from './nav'
import { tw } from './tw'
import { Button, ErrorText, T, Tap } from './ui'

export type ClashHypothesis = components['schemas']['ClashHypothesis']

export function ClashPlayground({
  tmdbId,
  clash,
  hypotheses,
  llmConfigured,
  compact = false,
}: {
  tmdbId: number
  clash: string | null | undefined
  hypotheses: ClashHypothesis[] | undefined
  llmConfigured: boolean
  compact?: boolean
}) {
  const queryClient = useQueryClient()
  const list = hypotheses ?? []

  const ask = useMutation({
    mutationFn: async (refresh: boolean) => {
      const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/clash', {
        params: { path: { tmdb_id: tmdbId }, query: refresh ? { refresh: true } : undefined },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['title', tmdbId], data)
      queryClient.invalidateQueries({ queryKey: ['against-the-grain'] })
      queryClient.invalidateQueries({ queryKey: ['divergent-ratings'] })
    },
  })

  const answerMutation = useMutation({
    mutationFn: async ({ hypothesisId, answer }: { hypothesisId: string; answer: boolean | null }) => {
      const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/clash/{hypothesis_id}', {
        params: { path: { tmdb_id: tmdbId, hypothesis_id: hypothesisId } },
        body: { answer },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData<TitleReaction>(['reaction', tmdbId], (old) =>
        old && data ? { ...old, tags: data.tags } : old,
      )
      queryClient.invalidateQueries({ queryKey: ['ratings'] })
      queryClient.invalidateQueries({ queryKey: ['title', tmdbId] })
      queryClient.invalidateQueries({ queryKey: ['against-the-grain'] })
      queryClient.invalidateQueries({ queryKey: ['divergent-ratings'] })
    },
  })

  if (!clash && list.length === 0) {
    if (!llmConfigured) {
      return (
        <T style={tw`text-xs text-white/40`}>
          Connect AI in{' '}
          <Link to="/settings" style={tw`text-xs text-white/60 underline`}>
            Settings
          </Link>{' '}
          to train your model on this disagreement.
        </T>
      )
    }
    return (
      <View>
        <Button
          variant="ghost"
          style={
            compact
              ? tw`w-full border border-white/10 py-1.5`
              : tw`self-start border border-accent/30 px-3 py-1`
          }
          textStyle={compact ? tw`text-xs text-white/80` : tw`text-xs text-accent-strong`}
          onPress={() => ask.mutate(false)}
          disabled={ask.isPending}
        >
          {ask.isPending ? 'Generating hypotheses…' : '⚡ Why did you disagree? Ask AI'}
        </Button>
        {ask.error && <ErrorText style={tw`mt-1.5`}>{ask.error.message}</ErrorText>}
      </View>
    )
  }

  return (
    <View style={tw`rounded-lg border border-accent/20 bg-accent/5 p-2.5`}>
      <View style={tw`mb-1.5 flex-row items-center justify-between gap-2`}>
        <T style={tw`text-[11px] font-medium tracking-wide text-accent-strong uppercase`}>
          ⚡ Model playground
        </T>
        {llmConfigured && (
          <Tap
            onPress={() => ask.mutate(true)}
            disabled={ask.isPending}
            style={tw`rounded-full border border-white/10 px-2 py-0.5`}
          >
            <T style={tw`text-[10px] text-white/55`}>
              {ask.isPending ? 'Refreshing…' : list.length === 0 ? 'Upgrade to Yes/No' : 'Refresh'}
            </T>
          </Tap>
        )}
      </View>

      {clash && <T style={tw`text-xs leading-relaxed text-white/75`}>{clash}</T>}

      {list.length > 0 && (
        <View style={tw`mt-2 gap-2`}>
          {list.map((h) => {
            const busy = answerMutation.isPending && answerMutation.variables?.hypothesisId === h.id
            return (
              <View key={h.id} style={tw`rounded-md border border-white/10 bg-black/20 p-2`}>
                <View style={tw`flex-row items-start justify-between gap-2`}>
                  <T style={tw`flex-1 text-xs leading-snug text-white/90`}>{h.question}</T>
                  <View style={tw`flex-row items-center gap-1`}>
                    <Tap
                      disabled={busy}
                      onPress={() =>
                        answerMutation.mutate({
                          hypothesisId: h.id,
                          answer: h.answer === true ? null : true,
                        })
                      }
                      style={[
                        tw`rounded-full border px-2 py-0.5`,
                        h.answer === true
                          ? tw`border-emerald-400/60 bg-emerald-500/20`
                          : tw`border-white/15`,
                      ]}
                    >
                      <T style={[tw`text-[11px] font-medium`, h.answer === true ? tw`text-emerald-200` : tw`text-white/60`]}>
                        Yes
                      </T>
                    </Tap>
                    <Tap
                      disabled={busy}
                      onPress={() =>
                        answerMutation.mutate({
                          hypothesisId: h.id,
                          answer: h.answer === false ? null : false,
                        })
                      }
                      style={[
                        tw`rounded-full border px-2 py-0.5`,
                        h.answer === false
                          ? tw`border-rose-400/60 bg-rose-500/20`
                          : tw`border-white/15`,
                      ]}
                    >
                      <T style={[tw`text-[11px] font-medium`, h.answer === false ? tw`text-rose-200` : tw`text-white/60`]}>
                        No
                      </T>
                    </Tap>
                  </View>
                </View>
                {h.effect && <T style={tw`mt-1 text-[11px] text-accent-strong/90`}>✓ {h.effect}</T>}
              </View>
            )
          })}
        </View>
      )}

      {(ask.error || answerMutation.error) && (
        <ErrorText style={tw`mt-1.5`}>{ask.error?.message || answerMutation.error?.message}</ErrorText>
      )}
    </View>
  )
}
