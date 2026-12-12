import { useCallback, useEffect, useRef, useState } from 'react'
import { idbPickQueue, sessionPickQueue, type PickQueue, type QueuedChange } from './pickQueue'
import { fetchSelection, MAX_CHANGES, pickDelta, queueChange, sendPicks, type PickStatus, type SwipePhoto } from './picks'

/** Failed sends try again after this long. */
export const RETRY_MS = 5000
/** Open phones ask what other phones changed this often. */
export const POLL_MS = 4000
/** Time on the page is sent at least this often, with or without swipes. */
const HEARTBEAT_MS = 30_000

export type Save = 'saved' | 'saving' | 'retrying' | 'offline'

/** What the screen hears about from the selection. */
export interface PickSyncEvents {
  /** Other phones changed these photos. */
  onRemote(changes: { photoId: string; status: PickStatus }[]): void
  /** The album was full: these picks weren't saved, and the photos are back as they were. */
  onFull(changes: { photoId: string; before: PickStatus }[]): void
}

const previewQueue = sessionPickQueue()

// One queue per IndexedDB (tests swap it for a fresh one).
let shared: { idb: IDBFactory | undefined; queue: PickQueue } | undefined
function defaultQueue() {
  const idb = globalThis.indexedDB as IDBFactory | undefined
  if (!shared || shared.idb !== idb) shared = { idb, queue: idbPickQueue(idb) }
  return shared.queue
}

/** Changes this phone saved for the link and hasn't sent yet. */
export function unsentChanges(token: string, store: PickQueue = defaultQueue()): Promise<QueuedChange[]> {
  return store.load(token)
}

/**
 * The phone's side of the shared selection. A swipe is saved on the phone
 * first (IndexedDB), then sent; failed sends try again, and going back
 * online sends at once. While open, the phone asks every few seconds what
 * other phones changed. Picks show at once; the server's count replaces the
 * local one whenever nothing is waiting.
 *
 * In a preview (start.preview) swipes stay in this tab and are never sent:
 * the studio sees the family's selection, and changes nothing.
 */
export function usePickSync(
  token: string,
  start: { picks: number; albumLimit: number; preview?: boolean },
  events: PickSyncEvents,
  store: PickQueue = start.preview ? previewQueue : defaultQueue(),
) {
  const preview = !!start.preview
  const queue = useRef<QueuedChange[]>([])
  const seconds = useRef(0)
  const busy = useRef(false)
  const polling = useRef(false)
  const cursor = useRef('')
  const on = useRef(events)
  useEffect(() => {
    on.current = events
  })
  const [loaded, setLoaded] = useState(false)
  const [picks, setPicks] = useState(start.picks)
  const [albumLimit, setAlbumLimit] = useState(start.albumLimit)
  const [phones, setPhones] = useState(1)
  const [pending, setPending] = useState(0)
  const [save, setSave] = useState<Save>('saved')
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false)
  // Why the last changes were refused, e.g. selections closed meanwhile.
  const [refused, setRefused] = useState('')
  // Another phone sent the selection.
  const [submitted, setSubmitted] = useState(false)
  const [retryTick, setRetryTick] = useState(0)

  // Also as a ref, for the poll that runs on a timer.
  const isOffline = useRef(offline)
  const lost = useCallback(() => {
    isOffline.current = true
    setOffline(true)
    setSave('offline')
  }, [])
  const found = useCallback(() => {
    isOffline.current = false
    setOffline(false)
  }, [])

  const flush = useCallback(async () => {
    if (busy.current || preview) return
    busy.current = true
    try {
      while (queue.current.length || seconds.current >= 1) {
        const batch = queue.current.slice(0, MAX_CHANGES)
        const secs = Math.floor(seconds.current)
        if (batch.length && !isOffline.current) setSave('saving')
        const res = await sendPicks(
          token,
          batch.map(({ before: _before, ...c }) => c),
          secs,
        )
        if (res.error && (res.status === 0 || res.status === 429 || res.status >= 500)) {
          // Offline or the server is busy: the same changes go again soon.
          if (res.status === 0) lost()
          else setSave('retrying')
          setTimeout(() => setRetryTick((n) => n + 1), RETRY_MS)
          return
        }
        found()
        if (res.error && res.status === 409) {
          // Refused because the selection was sent or closed meanwhile. The
          // changes stay on the phone: the "already submitted" screen counts
          // them, and if the studio reopens the selection they go then.
          setRefused(res.error.error)
          setSave('saved')
          return
        }
        seconds.current -= secs
        // A newer change to the same photo stays queued: only what was sent goes.
        queue.current = queue.current.filter((c) => !batch.includes(c))
        setPending(queue.current.length)
        void store.remove(token, batch)
        if (res.error) setRefused(res.error.error)
        else {
          const full = batch.filter((c) => res.data.refused?.includes(c.photoId))
          if (full.length) on.current.onFull(full.map((c) => ({ photoId: c.photoId, before: c.before })))
          setPhones(Math.max(1, res.data.phones))
          if (res.data.albumLimit) setAlbumLimit(res.data.albumLimit)
          if (!queue.current.length) setPicks(res.data.picks)
        }
      }
      setSave('saved')
    } finally {
      busy.current = false
    }
  }, [token, store, lost, found, preview])

  const poll = useCallback(async () => {
    if (polling.current || document.visibilityState !== 'visible') return
    polling.current = true
    const res = await fetchSelection(token, cursor.current)
    polling.current = false
    if (res.status === 0) return lost()
    if (res.error) return
    if (isOffline.current) {
      found()
      void flush()
    }
    cursor.current = res.data.cursor
    if (res.data.submitted) setSubmitted(true)
    setPhones(Math.max(1, res.data.phones))
    if (res.data.albumLimit) setAlbumLimit(res.data.albumLimit)
    // A photo this phone changed and hasn't sent keeps its local status.
    const remote = res.data.changes.filter((c) => !queue.current.some((q) => q.photoId === c.photoId))
    if (remote.length) on.current.onRemote(remote)
    if (!queue.current.length && !busy.current) setPicks(res.data.picks)
  }, [token, lost, found, flush])

  // Changes saved on this phone before a reload, or while it was offline.
  useEffect(() => {
    let live = true
    void store.load(token).then((saved) => {
      if (!live) return
      let delta = 0
      for (const c of saved) {
        if (queue.current.some((q) => q.photoId === c.photoId)) continue
        queue.current = [...queue.current, c]
        delta += pickDelta(c.before, c.status)
      }
      // The server's count doesn't have these yet.
      if (delta) setPicks((n) => n + delta)
      if (!preview) setPending(queue.current.length)
      setLoaded(true)
      void flush()
    })
    return () => {
      live = false
    }
  }, [token, store, flush, preview])

  useEffect(() => {
    if (retryTick) void flush()
  }, [retryTick, flush])

  useEffect(() => {
    const back = () => {
      found()
      void flush()
      void poll()
    }
    window.addEventListener('online', back)
    window.addEventListener('offline', lost)
    return () => {
      window.removeEventListener('online', back)
      window.removeEventListener('offline', lost)
    }
  }, [flush, poll, lost, found])

  useEffect(() => {
    void poll()
    const t = setInterval(() => void poll(), POLL_MS)
    return () => clearInterval(t)
  }, [poll])

  // Time on the page, counted only while it is in front.
  useEffect(() => {
    const tick = setInterval(() => {
      if (document.visibilityState === 'visible') seconds.current += 1
    }, 1000)
    const beat = setInterval(() => void flush(), HEARTBEAT_MS)
    return () => {
      clearInterval(tick)
      clearInterval(beat)
    }
  }, [flush])

  const record = useCallback(
    (photoId: string, before: PickStatus, after: PickStatus) => {
      // The status before this phone's first unsent change is what the
      // server still has.
      const first = queue.current.find((q) => q.photoId === photoId)?.before ?? before
      const change: QueuedChange = { photoId, status: after, at: new Date().toISOString(), before: first }
      queue.current = queueChange(queue.current, change)
      // A preview's swipes never wait to be sent.
      if (!preview) setPending(queue.current.length)
      setPicks((n) => n + pickDelta(before, after))
      void store.put(token, change).then(() => flush())
    },
    [token, store, flush, preview],
  )

  /** Photos as the server sent them, with this phone's unsent changes on top. */
  const overlay = useCallback(
    <P extends SwipePhoto>(photos: P[]): P[] =>
      photos.map((p) => {
        const mine = queue.current.find((q) => q.photoId === p.id)
        return mine ? { ...p, status: mine.status } : p
      }),
    [],
  )

  return { loaded, picks, albumLimit, phones, pending, save, offline, refused, submitted, record, overlay }
}
