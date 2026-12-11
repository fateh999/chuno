// Downloads for the family (clientdownloads.go): one photo from full screen,
// or a zip the phone builds itself from signed links. Photos never pass
// through the server, and the zip is never built there.
import { downloadZip } from 'client-zip'
import type { ClientView } from './client'
import { requestJSON, type ApiResult } from './session'

/** One clean photo to save, from the bucket. */
export interface DownloadFile {
  id: string
  /** e.g. "DSC_0412.webp": the original's name with the copy's extension. */
  name: string
  function: string
  url: string
  bytes: number
}

export interface DownloadList {
  files: DownloadFile[]
  /** The files' total size. */
  bytes: number
}

const api = (token: string, action: string) => `/api/client/${encodeURIComponent(token)}/${action}`

export const downloadList = (token: string): Promise<ApiResult<DownloadList>> => requestJSON<DownloadList>(api(token, 'downloads'), undefined, 'GET')

/** Whether this photo can be downloaded from full screen. */
export const canDownload = (view: Pick<ClientView, 'downloads'>, status: string) =>
  view.downloads === 'all' || (view.downloads === 'picks' && status === 'picked')

/** The button on Selection sent: "Download my 300 photos", or every photo. */
export const downloadAllLabel = (view: Pick<ClientView, 'downloads' | 'picks'>) =>
  view.downloads === 'all'
    ? 'Download all photos'
    : `Download my ${(view.picks ?? 0).toLocaleString('en-IN')} ${view.picks === 1 ? 'photo' : 'photos'}`

/** The zip's name: the gallery's name, safe on every computer. */
export function zipName(gallery: string): string {
  const safe = Array.from(gallery, (c) => (/[/\\:*?"<>|]/.test(c) || c < ' ' ? '-' : c))
    .join('')
    .trim()
  return `${safe || 'Photos'} - photos.zip`
}

/** A size for people: "820 MB". */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e7) return `${Math.round(bytes / 1e6)} MB`
  return `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`
}

/** Saves a link's file: the bucket answers it as an attachment, so the page stays. */
export function saveLink(url: string) {
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noreferrer'
  document.body.append(a)
  a.click()
  a.remove()
}

/** Saves one photo from full screen. The answer is what went wrong, or null. */
export async function downloadPhoto(token: string, photoId: string): Promise<string | null> {
  const res = await requestJSON<DownloadFile>(api(token, `downloads/${encodeURIComponent(photoId)}`), undefined, 'GET')
  if (res.error) return res.error.error
  saveLink(res.data.url)
  return null
}

/** Fetches one file, trying again on a bad connection. */
async function fetchFile(url: string, signal?: AbortSignal, tries = 3): Promise<Response> {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal })
      if (res.ok && res.body) return res
      if (res.status < 500 || i >= tries) throw new Error(`photo download failed (${res.status})`)
    } catch (e) {
      if (signal?.aborted || i >= tries) throw e
    }
    await new Promise((r) => setTimeout(r, 500 * i))
  }
}

/** Where the zip goes: a file the person picked (Chrome and Edge), else memory, then a download. */
export type ZipTarget = { kind: 'file'; writable: WritableStream<Uint8Array> } | { kind: 'memory' }

/**
 * Builds the zip from the files' links, one photo at a time, with a folder
 * per function. Progress counts bytes. A file the bucket answers with a
 * different size stops it, so a zip is never quietly broken.
 */
export async function buildZip(
  files: DownloadFile[],
  target: ZipTarget,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Blob | null> {
  const total = files.reduce((s, f) => s + f.bytes, 0)
  let done = 0
  const entry = (f: DownloadFile) => `${f.function.replace(/[/\\]/g, '-')}/${f.name}`
  async function* inputs() {
    for (const f of files) {
      const res = await fetchFile(f.url, signal)
      let got = 0
      const counted = res.body!.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, c) {
            got += chunk.byteLength
            done += chunk.byteLength
            onProgress(done, total)
            c.enqueue(chunk)
          },
          flush() {
            if (got !== f.bytes) throw new Error(`${f.name} is ${got} bytes, not ${f.bytes}`)
          },
        }),
      )
      yield { name: entry(f), input: counted, size: f.bytes }
    }
  }
  // The sizes are known, so every entry is a plain ZIP 2.0 file that any
  // computer or phone can open.
  const zip = downloadZip(inputs(), { metadata: files.map((f) => ({ name: entry(f), size: f.bytes })) })
  if (target.kind === 'file') {
    await zip.body!.pipeTo(target.writable, { signal })
    return null
  }
  return zip.blob()
}

type SavePicker = (o: { suggestedName: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<{
  createWritable(): Promise<WritableStream<Uint8Array>>
}>

/**
 * Asks where to save the zip where the browser can write it straight to
 * disk (Chrome and Edge on a computer), so a big zip needn't fit in memory.
 * Call it first thing on the tap. Elsewhere the zip is built in memory.
 * Throws an AbortError when the person cancels.
 */
export async function pickZipFile(name: string, w: Window = window): Promise<ZipTarget> {
  const pick = (w as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  if (!pick) return { kind: 'memory' }
  const handle = await pick.call(w, { suggestedName: name, types: [{ description: 'Zip file', accept: { 'application/zip': ['.zip'] } }] })
  return { kind: 'file', writable: await handle.createWritable() }
}

/** Saves a zip built in memory. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
