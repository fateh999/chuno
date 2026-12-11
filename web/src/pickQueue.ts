// Picks not yet sent, kept in this browser's IndexedDB: a swipe is saved on
// the phone before it goes to the server, so bad internet, a closed tab or
// a reload never loses it. One entry per photo: only the newest change to a
// photo matters (the server keeps the newest anyway).
import type { PickChange, PickStatus } from './picks'

/** A change waiting to be sent. */
export interface QueuedChange extends PickChange {
  /** The photo's status before this phone changed it: shown again if the album was full. */
  before: PickStatus
}

export interface PickQueue {
  load(token: string): Promise<QueuedChange[]>
  put(token: string, change: QueuedChange): Promise<void>
  /** Removes sent changes; a newer change to the same photo stays. */
  remove(token: string, sent: PickChange[]): Promise<void>
}

const DB = 'chuno-picks'
const STORE = 'changes'

interface Row extends QueuedChange {
  token: string
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, fail) => {
    r.onsuccess = () => ok(r.result)
    r.onerror = () => fail(r.error)
  })
}

const strip = ({ token: _token, ...change }: Row): QueuedChange => change

/**
 * The queue in this browser's IndexedDB. Without IndexedDB (private windows
 * in some browsers) changes are kept only while the page is open.
 */
export function idbPickQueue(idb: IDBFactory | undefined = globalThis.indexedDB): PickQueue {
  let db: Promise<IDBDatabase> | undefined
  const open = () => {
    if (!idb) return Promise.reject(new Error('no IndexedDB'))
    db ??= new Promise((ok, fail) => {
      const r = idb.open(DB, 1)
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: ['token', 'photoId'] })
      r.onsuccess = () => ok(r.result)
      r.onerror = () => fail(r.error)
    })
    return db
  }
  const store = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE)
  return {
    async load(token) {
      try {
        // Few rows: a phone's unsent changes, for the links it opened.
        const rows = (await request((await store('readonly')).getAll())) as Row[]
        return rows
          .filter((r) => r.token === token)
          .map(strip)
          .sort((a, b) => a.at.localeCompare(b.at))
      } catch {
        return []
      }
    },
    async put(token, change) {
      await store('readwrite')
        .then((s) => request(s.put({ ...change, token })))
        .catch(() => undefined)
    },
    async remove(token, sent) {
      try {
        const s = await store('readwrite')
        await Promise.all(
          sent.map(async (c) => {
            const row = (await request(s.get([token, c.photoId]))) as Row | undefined
            if (row && row.at === c.at && row.status === c.status) await request(s.delete([token, c.photoId]))
          }),
        )
      } catch {
        // Sending it again is harmless: the server keeps the newest change.
      }
    },
  }
}

/**
 * The queue for "Preview as client": in this tab only, so the studio's
 * swipes show across the preview's pages but never reach the selection,
 * and are gone when the tab closes.
 */
export function sessionPickQueue(storage: Storage | undefined = globalThis.sessionStorage): PickQueue {
  const key = (token: string) => `chuno.preview.${token}`
  const read = (token: string): QueuedChange[] => {
    try {
      return JSON.parse(storage?.getItem(key(token)) ?? '[]') as QueuedChange[]
    } catch {
      return []
    }
  }
  const write = (token: string, changes: QueuedChange[]) => {
    try {
      storage?.setItem(key(token), JSON.stringify(changes))
    } catch {
      // Storage full or refused: the swipes last while the page is open.
    }
  }
  return {
    load: async (token) => read(token),
    put: async (token, change) => write(token, [...read(token).filter((c) => c.photoId !== change.photoId), change]),
    remove: async (token, sent) => write(token, read(token).filter((c) => !sent.some((s) => s.photoId === c.photoId && s.at === c.at))),
  }
}
