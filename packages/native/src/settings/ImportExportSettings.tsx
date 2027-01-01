import type { ImportJob } from '@iwanttowatch/api-client'
import { decryptBackup, encryptBackup, isEncryptedBackup } from '@iwanttowatch/core'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { api, apiFetch, errorMessage, useImports, useServerSettings } from '../api'
import {
  downloadAndShare,
  encodeMultipartBytes,
  pickFile,
  readPickedFileText,
  saveTextAndShare,
  uploadMultipart,
  uploadRawBytesMultipart,
  type PickedFile,
} from '../files'
import { Link, useNavigate } from '../nav'
import { normaliseServerUrl, useServer } from '../server'
import { tw } from '../tw'
import { Button, ErrorText, Field, T, Tap } from '../ui'
import { mono } from './SettingsLayout'

const LAST_ENCRYPTED_BACKUP_KEY = '@iwanttowatch:last_encrypted_backup'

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
    mutationFn: (file: PickedFile) => uploadMultipart<ImportJob>('/api/v1/imports', { file }),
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

interface RestoreResult {
  entries: number
  feedback: number
  skipped: number
}

function YourDataSection({ tmdbReady }: { tmdbReady: boolean }) {
  const queryClient = useQueryClient()
  const server = useServer()
  const [exportError, setExportError] = useState<string | null>(null)
  const [pendingEncrypted, setPendingEncrypted] = useState<{ name: string; content: string } | null>(null)
  const [restorePassphrase, setRestorePassphrase] = useState('')
  const [decryptError, setDecryptError] = useState<string | null>(null)

  const restore = useMutation({
    mutationFn: async (input: { kind: 'file'; file: PickedFile } | { kind: 'json'; name: string; text: string }) => {
      if (input.kind === 'json') {
        const bytes = new TextEncoder().encode(input.text)
        return uploadRawBytesMultipart<RestoreResult>('/api/v1/me/import', 'file', {
          bytes,
          name: input.name,
          type: 'application/json',
        })
      }
      return uploadMultipart<RestoreResult>('/api/v1/me/import', { file: input.file })
    },
    onSuccess: () => {
      setPendingEncrypted(null)
      setRestorePassphrase('')
      setDecryptError(null)
      for (const key of ['me', 'ratings', 'feed', 'persona', 'availability']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
  })
  const done = restore.data

  const choose = async () => {
    setDecryptError(null)
    const picked = await pickFile(JSON_TYPES)
    if (!picked) return
    try {
      const text = await readPickedFileText(picked.file)
      if (isEncryptedBackup(text)) {
        setPendingEncrypted({ name: picked.name, content: text })
        setRestorePassphrase('')
        return
      }
      restore.mutate({ kind: 'json', name: picked.name, text })
    } catch {
      restore.mutate({ kind: 'file', file: picked.file })
    }
  }

  const unlockAndRestore = () => {
    if (!pendingEncrypted) return
    setDecryptError(null)
    try {
      const plainJson = decryptBackup(pendingEncrypted.content, restorePassphrase)
      restore.mutate({ kind: 'json', name: pendingEncrypted.name, text: plainJson })
    } catch (e) {
      setDecryptError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <View style={tw`gap-6`}>
      <View style={tw`rounded-xl border border-white/10 p-5`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          Your data
        </T>
        <T style={tw`mt-2 text-sm text-white/60`}>
          Download your ratings, watches, favourites, feedback, and streaming settings as one file, to keep a backup or
          move to another iWantToWatch server.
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
          Supports both plain JSON exports and encrypted backups. Adds the file’s ratings and feedback to your account;
          where both have the same film, the file wins.
        </T>
        <Button
          variant="ghost"
          style={tw`mt-3 self-start border border-white/10`}
          onPress={() => void choose()}
          disabled={!tmdbReady || restore.isPending}
          accessibilityHint={tmdbReady ? undefined : 'Add a TMDb API key in Integrations first'}
        >
          {restore.isPending ? 'Restoring…' : 'Choose export or encrypted backup'}
        </Button>
        {pendingEncrypted && (
          <View style={tw`mt-4 max-w-md gap-3 rounded-xl border border-accent/30 bg-accent/5 p-4`}>
            <T style={tw`text-sm font-medium text-white`}>
              Encrypted backup detected ({pendingEncrypted.name})
            </T>
            <Field
              label="Backup passphrase"
              secureTextEntry
              placeholder="Enter passphrase to decrypt"
              value={restorePassphrase}
              onChangeText={setRestorePassphrase}
            />
            {decryptError && <ErrorText>{decryptError}</ErrorText>}
            <View style={tw`flex-row gap-2`}>
              <Button disabled={restore.isPending || !restorePassphrase} onPress={unlockAndRestore}>
                {restore.isPending ? 'Restoring…' : 'Decrypt & restore'}
              </Button>
              <Button
                variant="ghost"
                onPress={() => {
                  setPendingEncrypted(null)
                  setRestorePassphrase('')
                  setDecryptError(null)
                }}
              >
                Cancel
              </Button>
            </View>
          </View>
        )}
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

      <EncryptedBackupCard />
      {server.isLocal && <MoveToServerCard />}
    </View>
  )
}

function EncryptedBackupCard() {
  const [passphrase, setPassphrase] = useState('')
  const [confirm, setConfirm] = useState('')
  const [lastBackup, setLastBackup] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    void AsyncStorage.getItem(LAST_ENCRYPTED_BACKUP_KEY)
      .then((val) => {
        if (val) setLastBackup(val)
      })
      .catch(() => null)
  }, [])

  const backup = useMutation({
    mutationFn: async () => {
      if (passphrase.length < 4) throw new Error('Choose a passphrase of at least 4 characters.')
      if (passphrase !== confirm) throw new Error('Passphrases do not match.')
      const resp = await apiFetch('/api/v1/me/export')
      if (!resp.ok) throw new Error(`Export failed (${resp.status}).`)
      const plainJson = await resp.text()
      const encrypted = encryptBackup(plainJson, passphrase)
      const date = new Date().toISOString().slice(0, 10)
      const filename = `iwanttowatch-backup-${date}.iwtw.json`
      await saveTextAndShare(encrypted, filename, 'application/json')
      const nowIso = new Date().toISOString()
      await AsyncStorage.setItem(LAST_ENCRYPTED_BACKUP_KEY, nowIso).catch(() => null)
      setLastBackup(nowIso)
      setPassphrase('')
      setConfirm('')
      setStatus(`Saved encrypted backup (${filename}).`)
    },
    onMutate: () => setStatus(null),
  })

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Encrypted cloud / file backup
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Encrypt your ratings and taste profile on-device (PBKDF2-SHA256 + XChaCha20-Poly1305) before saving to iCloud
        Drive, Google Drive, or local storage. Only someone with your passphrase can decrypt it.
      </T>
      {lastBackup && (
        <T style={tw`mt-2 text-xs text-white/45`}>
          Last encrypted backup: {new Date(lastBackup).toLocaleString()}
        </T>
      )}
      <View style={tw`mt-4 max-w-md gap-3`}>
        <Field
          label="Passphrase"
          secureTextEntry
          placeholder="At least 4 characters"
          value={passphrase}
          onChangeText={setPassphrase}
        />
        <Field
          label="Confirm passphrase"
          secureTextEntry
          placeholder="Repeat passphrase"
          value={confirm}
          onChangeText={setConfirm}
        />
        {backup.error && <ErrorText>{backup.error.message}</ErrorText>}
        {status && <T style={tw`text-sm text-emerald-300`}>{status}</T>}
        <Button
          style={tw`mt-1 self-start`}
          disabled={backup.isPending || passphrase.length < 4 || confirm.length === 0}
          onPress={() => backup.mutate()}
        >
          {backup.isPending ? 'Encrypting…' : 'Save encrypted backup'}
        </Button>
      </View>
    </View>
  )
}

function MoveToServerCard() {
  const server = useServer()
  const [serverAddress, setServerAddress] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const move = useMutation({
    mutationFn: async () => {
      const target = normaliseServerUrl(serverAddress)
      if (!serverAddress.trim()) throw new Error('Enter your server address.')
      if (!username.trim() || !password) throw new Error('Enter your server username and password.')

      // 1. Export local database snapshot first.
      const exportResp = await apiFetch('/api/v1/me/export')
      if (!exportResp.ok) throw new Error(`Could not export local data (${exportResp.status}).`)
      const exportBytes = new Uint8Array(await exportResp.arrayBuffer())

      // 2. Sign into the destination server.
      let loginResp: Response
      try {
        loginResp = await fetch(`${target}/api/v1/auth/login`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username.trim(), password }),
        })
      } catch {
        throw new Error(`Couldn’t reach ${target}. Check the address and that the server is running.`)
      }
      if (!loginResp.ok) {
        const body = await loginResp.json().catch(() => null)
        throw new Error(errorMessage(body))
      }

      // 3. Upload the export to the destination server's /api/v1/me/import endpoint.
      const date = new Date().toISOString().slice(0, 10)
      const { contentType, body } = await encodeMultipartBytes({
        file: {
          bytes: exportBytes,
          name: `iwanttowatch-export-${date}.json`,
          type: 'application/json',
        },
      })
      const importResp = await fetch(`${target}/api/v1/me/import`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': contentType },
        body: body as unknown as BodyInit,
      })
      const importPayload = await importResp.json().catch(() => null)
      if (!importResp.ok) {
        throw new Error(errorMessage(importPayload))
      }

      // 4. Switch the app over to the server.
      await server.connect(target)
      return importPayload as RestoreResult
    },
  })

  return (
    <View style={tw`rounded-xl border border-accent/25 bg-accent/5 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Move to a self-hosted server
      </T>
      <T style={tw`mt-2 text-sm text-white/65`}>
        Ready for household profiles, Jellyfin, Radarr, or TV sync? Sign into your iWantToWatch server below to upload
        your on-device ratings and switch over. You can also export the file above and restore it manually on the server.
      </T>
      <View style={tw`mt-4 max-w-md gap-3`}>
        <Field
          label="Server address"
          placeholder="http://192.168.1.20:8080"
          keyboardType="url"
          value={serverAddress}
          onChangeText={setServerAddress}
        />
        <Field
          label="Server username"
          placeholder="admin"
          autoComplete="username"
          value={username}
          onChangeText={setUsername}
        />
        <Field
          label="Server password"
          secureTextEntry
          autoComplete="password"
          value={password}
          onChangeText={setPassword}
        />
        {move.error && <ErrorText>{move.error.message}</ErrorText>}
        <Button
          style={tw`mt-1 self-start`}
          disabled={move.isPending}
          onPress={() => move.mutate()}
        >
          {move.isPending ? 'Uploading & connecting…' : 'Upload data & connect to server'}
        </Button>
      </View>
    </View>
  )
}
