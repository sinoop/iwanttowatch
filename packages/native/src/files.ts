import * as DocumentPicker from 'expo-document-picker'
import { Directory, File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { Platform } from 'react-native'
import { serverUrl } from './api'

/**
 * File handling the web app does with <input type="file"> and <a download>: pick a file
 * to upload, and download a file from the server to save or share it.
 */

/** A picked file, ready to append to FormData. On the web it is the browser's File. */
export type PickedFile = Blob | { uri: string; name: string; type: string }

/** Ask the user for one file, such as a ratings CSV. Null when they cancel. */
export async function pickFile(types: string[] = ['*/*']): Promise<{ file: PickedFile; name: string } | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: types, copyToCacheDirectory: true, multiple: false })
  if (result.canceled || !result.assets?.length) return null
  const asset = result.assets[0]
  if (Platform.OS === 'web' && asset.file) return { file: asset.file, name: asset.name }
  return {
    file: { uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream' },
    name: asset.name,
  }
}

/**
 * A multipart body for openapi-fetch, as the web app builds with FormData. Pass it as
 * the request body with `as unknown as` the schema's body type, like the web does.
 */
export function formData(fields: Record<string, string | PickedFile>): FormData {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    // React Native's FormData takes { uri, name, type } for files.
    body.append(key, value as unknown as Blob)
  }
  return body
}

/**
 * Download a file from the server (such as /api/v1/me/export) with the session cookie,
 * then open the share sheet so the user can save it or send it on.
 */
export async function downloadAndShare(path: string, filename: string): Promise<void> {
  const url = serverUrl() + path
  if (Platform.OS === 'web') {
    window.open(url, '_blank')
    return
  }
  // fetch sends the session cookie the API client signed in with; the file system's own
  // downloader keeps a separate cookie store.
  const response = await fetch(url, { credentials: 'include' })
  if (!response.ok) throw new Error(`Download failed (${response.status})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const dir = new Directory(Paths.cache, 'downloads')
  if (!dir.exists) dir.create({ intermediates: true })
  const file = new File(dir, filename)
  if (file.exists) file.delete()
  file.create()
  file.write(bytes)
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { dialogTitle: filename })
  }
}
