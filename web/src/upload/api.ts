// The upload API (uploads.go) for the queue, and what the Uploading page loads.
import type { Gallery } from '../galleries'
import { requestJSON } from '../session'
import { BlockedError, RequestError, type UploadApi } from './queue'

/** What GET /api/galleries/{id}/upload returns. */
export interface UploadStatus {
  gallery: Gallery
  functions: { name: string; photos: number }[]
  /** Photos already in the gallery, which a new upload skips. */
  uploaded: { function: string; filename: string; bytes: number }[]
  /** Copies to make, by long edge: 400 and 1600, plus 3000 for full-quality galleries. */
  sizes: number[]
  usedBytes: number
  limitGB: number
  /** Why photos can't be added now; empty when they can. */
  blocked: string
}

// A 403 can't happen (every role uploads), and requirePermission's text is
// about owners: say something true for everyone instead.
const GENERIC = 'The upload went wrong. Reload the page and try again.'

async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await requestJSON<T>(path, body)
  if (!res.error) return res.data
  if (res.status === 409) throw new BlockedError(res.error.error)
  if (res.status === 401) throw new BlockedError('You were logged out. Log in again, then drop the folder again.')
  throw new RequestError(res.status, res.status === 403 ? GENERIC : res.error.error || GENERIC)
}

/** A copy is a few hundred KB: a PUT this slow is a stalled connection, and is tried again. */
const PUT_TIMEOUT_MS = 60_000

export function uploadApi(galleryId: string, fetchFn: typeof fetch = fetch, putTimeoutMs = PUT_TIMEOUT_MS): UploadApi {
  const base = `/api/galleries/${encodeURIComponent(galleryId)}`
  return {
    async links(photos) {
      const data = await call<{ photos: { id: string; urls: Record<string, string> }[] }>(`${base}/upload-links`, { photos })
      return data.photos
    },
    async put(url, blob, contentType) {
      // Straight to the bucket. The link is signed with this content type.
      // No answer at all (offline, connection dropped, timed out) is status 0.
      const signal = AbortSignal.timeout(putTimeoutMs)
      const res = await fetchFn(url, { method: 'PUT', body: blob, headers: { 'Content-Type': contentType }, credentials: 'omit', signal }).catch(() => {
        throw new RequestError(0)
      })
      if (!res.ok) throw new RequestError(res.status)
    },
    async register(photos, last) {
      await call(`${base}/photos`, { photos, last })
    },
  }
}
