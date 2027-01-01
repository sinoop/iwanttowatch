import * as DocumentPicker from 'expo-document-picker'
import { Directory, File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { Platform } from 'react-native'
import { apiFetch, errorMessage, isLocalMode, serverUrl } from './api'

/**
 * File handling the web app does with <input type="file"> and <a download>: pick a file
 * to upload, and download a file from the server (or local engine) to save or share it.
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

async function readPickedFile(file: PickedFile): Promise<{ name: string; type: string; bytes: Uint8Array }> {
  if ('uri' in file) {
    const nativeFile = new File(file.uri)
    const bytes = await nativeFile.bytes()
    return {
      name: file.name || 'upload',
      type: file.type || 'application/octet-stream',
      bytes,
    }
  }
  const blobName = 'name' in file && typeof (file as { name?: unknown }).name === 'string'
    ? ((file as { name: string }).name || 'upload')
    : 'upload'
  return {
    name: blobName,
    type: file.type || 'application/octet-stream',
    bytes: new Uint8Array(await file.arrayBuffer()),
  }
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

export type RawBytesFile = { bytes: Uint8Array; name: string; type: string }

function isRawBytesFile(value: PickedFile | RawBytesFile): value is RawBytesFile {
  return 'bytes' in value && value.bytes instanceof Uint8Array
}

export async function encodeMultipartBytes(
  fields: Record<string, string | PickedFile | RawBytesFile>,
): Promise<{ contentType: string; body: Uint8Array }> {
  const boundary = `----iwanttowatch${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []

  for (const [key, value] of Object.entries(fields)) {
    chunks.push(encoder.encode(`--${boundary}\r\n`))
    if (typeof value === 'string') {
      chunks.push(encoder.encode(`Content-Disposition: form-data; name="${key}"\r\n\r\n`))
      chunks.push(encoder.encode(value))
      chunks.push(encoder.encode('\r\n'))
    } else {
      const { name, type, bytes } = isRawBytesFile(value) ? value : await readPickedFile(value)
      const safeName = name.replace(/"/g, '')
      chunks.push(
        encoder.encode(
          `Content-Disposition: form-data; name="${key}"; filename="${safeName}"\r\nContent-Type: ${type}\r\n\r\n`,
        ),
      )
      chunks.push(bytes)
      chunks.push(encoder.encode('\r\n'))
    }
  }

  chunks.push(encoder.encode(`--${boundary}--\r\n`))
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: concatBytes(chunks),
  }
}

/**
 * Upload multipart form fields to either a remote server or the in-process local engine.
 * In Local mode, encodes RFC 2046 multipart bytes directly so React Native `{ uri, name, type }`
 * files work without depending on Hermes `Request.prototype.formData()`.
 */
export async function uploadMultipart<T>(
  path: string,
  fields: Record<string, string | PickedFile>,
): Promise<T> {
  let response: Response
  if (isLocalMode()) {
    const { contentType, body } = await encodeMultipartBytes(fields)
    response = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body: body as unknown as BodyInit,
    })
  } else {
    response = await apiFetch(path, {
      method: 'POST',
      body: formData(fields),
    })
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(errorMessage(payload))
  }
  return payload as T
}

/**
 * Download a file from the server or local engine (such as /api/v1/me/export),
 * then open the share sheet (or browser download on web) so the user can save or send it on.
 */
export async function downloadAndShare(path: string, filename: string): Promise<void> {
  if (Platform.OS === 'web' && !isLocalMode()) {
    window.open(serverUrl() + path, '_blank')
    return
  }
  // apiFetch routes through the session-cookie fetch in server mode or localHono in local mode.
  const response = await apiFetch(path)
  if (!response.ok) throw new Error(`Download failed (${response.status})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (Platform.OS === 'web') {
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/json' })
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = filename
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    return
  }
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

/** Read a picked file as UTF-8 text on both React Native and web. */
export async function readPickedFileText(file: PickedFile): Promise<string> {
  const { bytes } = await readPickedFile(file)
  return new TextDecoder().decode(bytes)
}

/** Upload raw bytes as a multipart file field (e.g. decrypted backup JSON) to server or local engine. */
export async function uploadRawBytesMultipart<T>(
  path: string,
  field: string,
  file: RawBytesFile,
): Promise<T> {
  const { contentType, body } = await encodeMultipartBytes({ [field]: file })
  const response = await apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: body as unknown as BodyInit,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(errorMessage(payload))
  }
  return payload as T
}

/**
 * Save a generated text file (such as an encrypted backup) and open the OS share / Files sheet
 * so users can store it directly in iCloud Drive, Google Drive, or local storage.
 */
export async function saveTextAndShare(
  content: string,
  filename: string,
  mimeType = 'application/json',
): Promise<void> {
  const bytes = new TextEncoder().encode(content)
  if (Platform.OS === 'web') {
    const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType })
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = filename
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    return
  }
  const dir = new Directory(Paths.cache, 'downloads')
  if (!dir.exists) dir.create({ intermediates: true })
  const file = new File(dir, filename)
  if (file.exists) file.delete()
  file.create()
  file.write(bytes)
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { dialogTitle: filename, mimeType })
  }
}
