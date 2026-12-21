import type { ImportJob } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { api, errorMessage, useImports, useServerSettings } from '../api'
import { downloadAndShare, formData, pickFile, type PickedFile } from '../files'
import { Link, useNavigate } from '../nav'
import { tw } from '../tw'
import { Button, ErrorText, T, Tap } from '../ui'
import { mono } from './SettingsLayout'

const SOURCE_NAMES: Record<string, string> = {
  imdb: 'IMDb',
  letterboxd: 'Letterboxd',
  netflix: 'Netflix',
}

const CSV_ZIP_TYPES = ['text/csv', 'text/comma-separated-values', 'application/zip', 'application/x-zip-compressed', 'application/octet-stream']
const JSON_TYPES = ['application/json', 'text/plain', 'application/octet-stream']

export function ImportExportSettings({ subsection = 'import-ratings' }: { subsection?: string }) {
  const settings = useServerSettings()
  const tmdbReady = settings.data?.tmdb_configured === true

  if (subsection === 'your-data') {
    return <YourDataSection tmdbReady={tmdbReady} />
  }
  return <ImportRatingsSection tmdbReady={tmdbReady} />
}

function Bullet({ children }: { children: ReactNode }) {
  return (
    <View style={tw`flex-row`}>
      <T style={tw`w-5 text-sm text-white/60`}>•</T>
      <T style={tw`flex-1 text-sm text-white/60`}>{children}</T>
    </View>
  )
}

function ImportRatingsSection({ tmdbReady }: { tmdbReady: boolean }) {
  const queryClient = useQueryClient()
  const imports = useImports()
  const [error, setError] = useState<string | null>(null)

  const upload = useMutation({
    mutationFn: async (file: PickedFile) => {
      const body = formData({ file })
      const { data, error } = await api.POST('/api/v1/imports', {
        body: body as unknown as { file: string },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onMutate: () => setError(null),
    onError: (e) => setError(e.message),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['imports'] })
    },
  })

  // When a job finishes or fails, refresh the ratings it added.
  const statuses = (imports.data ?? []).map((job) => `${job.id}:${job.status}`).join()
  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['ratings'] })
    queryClient.invalidateQueries({ queryKey: ['persona'] })
  }, [statuses, queryClient])

  const choose = async () => {
    const picked = await pickFile(CSV_ZIP_TYPES)
    if (picked) upload.mutate(picked.file)
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row flex-wrap items-start justify-between gap-4`}>
        <View style={tw`max-w-2xl shrink`}>
          <T accessibilityRole="header" style={tw`text-base font-semibold text-white`}>
            Import ratings
          </T>
          <T style={tw`mt-1 text-sm text-white/60`}>
            Import your ratings and watch history. Importing again later only adds what changed.
          </T>
          <View style={tw`mt-3 gap-1.5`}>
            <Bullet>
              <T style={tw`text-sm text-white/80`}>IMDb:</T> open Your Ratings, then use the menu to export{' '}
              <T style={[tw`text-sm text-white/80`, mono]}>ratings.csv</T>.
            </Bullet>
            <Bullet>
              <T style={tw`text-sm text-white/80`}>Letterboxd:</T> Settings → Data → Export your data, then upload the ZIP
              file as it is.
            </Bullet>
            <Bullet>
              <T style={tw`text-sm text-white/80`}>Netflix:</T> Account → Profiles → your profile → Viewing activity, then
              Download all. It has no ratings, so films only count as watched; series are skipped.
            </Bullet>
          </View>
        </View>
        <Button
          onPress={() => void choose()}
          disabled={!tmdbReady || upload.isPending}
          accessibilityHint={tmdbReady ? undefined : 'Add a TMDb API key in Integrations first'}
        >
          {upload.isPending ? 'Uploading…' : 'Choose file'}
        </Button>
      </View>
      {!tmdbReady && (
        <T style={tw`mt-4 text-sm text-amber-300`}>
          Add a TMDb API key in{' '}
          <Link to="/settings/integrations" style={tw`text-sm text-amber-300 underline`}>
            Integrations
          </Link>{' '}
          before importing.
        </T>
      )}
      {error && <ErrorText style={tw`mt-4`}>{error}</ErrorText>}
      {imports.data && imports.data.length > 0 && (
        <View style={tw`mt-5 border-t border-white/10`}>
          {imports.data.map((job, i) => (
            <ImportRow key={job.id} job={job} first={i === 0} />
          ))}
        </View>
      )}
    </View>
  )
}

function ImportRow({ job, first }: { job: ImportJob; first: boolean }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const retry = useMutation({
    mutationFn: () => api.POST('/api/v1/imports/{job_id}/retry', { params: { path: { job_id: job.id } } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['imports'] }),
  })
  const { pending, matched, review, skipped } = job.counts
  const total = pending + matched + review + skipped
  const done = total - pending
  const active = job.status === 'pending' || job.status === 'running'

  return (
    <View style={[tw`flex-row flex-wrap items-center gap-x-4 gap-y-2 py-3`, !first && tw`border-t border-white/5`]}>
      <View style={tw`min-w-0 flex-1`}>
        <T numberOfLines={1} style={tw`text-sm font-medium text-white`}>
          {SOURCE_NAMES[job.source] ?? job.source} <T style={tw`text-sm font-normal text-white/45`}>{job.filename}</T>
        </T>
        <T style={tw`text-sm text-white/55`}>
          {active ? `Matching ${done} of ${total}…` : `${matched} matched · ${review} to review · ${skipped} skipped`}
        </T>
        {active && (
          <View style={tw`mt-2 h-1 w-full max-w-xs overflow-hidden rounded bg-white/10`}>
            <View style={[tw`h-full bg-accent`, { width: `${total ? (done / total) * 100 : 0}%` }]} />
          </View>
        )}
        {job.status === 'failed' && <T style={tw`mt-1 text-sm text-red-300`}>{job.error}</T>}
      </View>
      {job.status === 'failed' && (
        <Button variant="ghost" onPress={() => retry.mutate()} disabled={retry.isPending}>
          Retry
        </Button>
      )}
      {review > 0 && !active && (
        <Tap
          accessibilityRole="link"
          onPress={() => navigate(`/taste/imports/${job.id}`)}
          style={tw`rounded-lg border border-accent/40 px-3 py-1.5`}
          activeStyle={tw`bg-accent/10`}
        >
          <T style={tw`text-sm font-medium text-accent`}>Review {review}</T>
        </Tap>
      )}
    </View>
  )
}

function YourDataSection({ tmdbReady }: { tmdbReady: boolean }) {
  const queryClient = useQueryClient()
  const [exportError, setExportError] = useState<string | null>(null)
  const restore = useMutation({
    mutationFn: async (file: PickedFile) => {
      const body = formData({ file })
      const { data, error } = await api.POST('/api/v1/me/import', {
        body: body as unknown as { file: string },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: () => {
      for (const key of ['me', 'ratings', 'feed', 'persona', 'availability']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
  })
  const done = restore.data

  const choose = async () => {
    const picked = await pickFile(JSON_TYPES)
    if (picked) restore.mutate(picked.file)
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Your data
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Download your ratings, watches, favourites, feedback, and streaming settings as one file, to keep a backup or move
        to another iWantToWatch server.
      </T>
      <Button
        style={tw`mt-4 self-start`}
        onPress={() => {
          setExportError(null)
          const date = new Date().toISOString().slice(0, 10)
          downloadAndShare('/api/v1/me/export', `iwanttowatch-export-${date}.json`).catch((e: Error) =>
            setExportError(e.message),
          )
        }}
      >
        Export my data
      </Button>
      {exportError && <ErrorText style={tw`mt-3`}>{exportError}</ErrorText>}

      <T style={tw`mt-6 text-sm font-medium text-white/80`}>Restore from an export</T>
      <T style={tw`mt-1 text-sm text-white/60`}>
        Adds the file’s ratings and feedback to your account; where both have the same film, the file wins. Your country,
        languages, and streaming services are set from the file too.
      </T>
      <Button
        variant="ghost"
        style={tw`mt-3 self-start border border-white/10`}
        onPress={() => void choose()}
        disabled={!tmdbReady || restore.isPending}
        accessibilityHint={tmdbReady ? undefined : 'Add a TMDb API key in Integrations first'}
      >
        {restore.isPending ? 'Restoring…' : 'Choose export file'}
      </Button>
      {!tmdbReady && (
        <T style={tw`mt-2 text-sm text-amber-300`}>
          Restoring needs a TMDb API key. Add one in{' '}
          <Link to="/settings/integrations" style={tw`text-sm text-amber-300 underline`}>
            Integrations
          </Link>
          .
        </T>
      )}
      {restore.error && <ErrorText style={tw`mt-3`}>{restore.error.message}</ErrorText>}
      {done && (
        <T accessibilityLiveRegion="polite" style={tw`mt-3 text-sm text-emerald-300`}>
          Restored {done.entries} {done.entries === 1 ? 'rating or watch' : 'ratings and watches'} and {done.feedback}{' '}
          {done.feedback === 1 ? 'feedback choice' : 'feedback choices'}
          {done.skipped > 0 ? `; ${done.skipped} TMDb no longer has were skipped` : ''}. Your feed is being rebuilt.
        </T>
      )}
    </View>
  )
}
