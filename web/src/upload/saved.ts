// The upload queue, saved in IndexedDB so a closed tab can pick up where it
// stopped. Files can't be kept, so the photographer picks the same folder
// again; photos are matched by function, filename and size (matchKey). The
// server stays the judge of what's uploaded: this only remembers how far the
// upload got and the photo ids handed out, so a photo cut off mid-upload
// lands in the same place.
import { type FailReason, photoMatchKey, type UploadQueue } from './queue'

export interface SavedPhoto {
  key: string
  state: 'done' | 'failed' | 'todo'
  reason?: FailReason
  id?: string
}

export interface SavedUpload {
  galleryId: string
  /** The dropped folder's name, for the prompt. */
  folder: string
  total: number
  done: number
  savedAt: number
  photos: SavedPhoto[]
}

export interface UploadStore {
  load(galleryId: string): Promise<SavedUpload | undefined>
  save(upload: SavedUpload): Promise<void>
  clear(galleryId: string): Promise<void>
}

/** Where the queue stands, to save. */
export function snapshot(galleryId: string, folder: string, queue: UploadQueue): SavedUpload {
  const photos = queue.items.map((i): SavedPhoto => {
    const key = photoMatchKey(i.photo)
    if (i.state === 'done') return { key, state: 'done' }
    if (i.state === 'failed') return { key, state: 'failed', reason: i.reason, id: i.id }
    return { key, state: 'todo', id: i.id }
  })
  return { galleryId, folder, total: photos.length, done: photos.filter((p) => p.state === 'done').length, savedAt: Date.now(), photos }
}

/** The photo ids a saved upload handed out, by match key: the queue reuses them. */
export const savedIds = (saved: SavedUpload | undefined) => new Map((saved?.photos ?? []).filter((p) => p.id && p.state !== 'done').map((p) => [p.key, p.id!]))

const DB = 'chuno-uploads'
const STORE = 'uploads'

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, fail) => {
    r.onsuccess = () => ok(r.result)
    r.onerror = () => fail(r.error)
  })
}

/** The store in this browser's IndexedDB. Without IndexedDB (private windows in some browsers) nothing is kept. */
export function idbStore(idb: IDBFactory | undefined = globalThis.indexedDB): UploadStore {
  let db: Promise<IDBDatabase> | undefined
  const open = () => {
    if (!idb) return Promise.reject(new Error('no IndexedDB'))
    db ??= new Promise((ok, fail) => {
      const r = idb.open(DB, 1)
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'galleryId' })
      r.onsuccess = () => ok(r.result)
      r.onerror = () => fail(r.error)
    })
    return db
  }
  const tx = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE)
  return {
    async load(galleryId) {
      try {
        return (await request((await tx('readonly')).get(galleryId))) as SavedUpload | undefined
      } catch {
        return undefined
      }
    },
    // Saving is best effort: the server still knows what's uploaded.
    async save(upload) {
      await tx('readwrite').then((t) => request(t.put(upload))).catch(() => undefined)
    },
    async clear(galleryId) {
      await tx('readwrite').then((t) => request(t.delete(galleryId))).catch(() => undefined)
    },
  }
}
