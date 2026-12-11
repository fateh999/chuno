import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { daysLeftLabel, formatCount, type ClientView } from '../client'
import { Icon } from '../components/Icon'
import { preloadPhoto } from '../components/photoCache'
import { WatermarkedPhoto } from '../components/WatermarkedPhoto'
import { useConfig } from '../config'
import {
  fetchSwipePhotos,
  firstUnseen,
  MAX_CHANGES,
  pickDelta,
  queueChange,
  sendPicks,
  stampOf,
  type PickChange,
  type PickStatus,
  type SwipePhoto,
} from '../picks'
import { ClientMark } from './ClientLink'

const WAVE_WIDTH = 350
/** How many photos ahead are loaded before they are shown. */
const PRELOAD = 3
/** Load the next page this many photos before the end of the loaded ones. */
const LOAD_AHEAD = 10
/** A drag past this share of the card's width decides. */
const SWIPE_SHARE = 0.28
/** Failed sends try again after this long. */
const RETRY_MS = 5000
/** Time on the page is sent at least this often, with or without swipes. */
const HEARTBEAT_MS = 30_000
/** The leaving card's animation (also in components.css). */
const LEAVE_MS = 200

type Save = 'saved' | 'saving' | 'retrying'

const NO_PHOTOS: SwipePhoto[] = []

/** The picks bar: a wavy line for the part picked, a flat track for the rest. */
function PicksWave({ share }: { share: number }) {
  const end = Math.max(6, Math.round(Math.min(1, Math.max(0, share)) * WAVE_WIDTH))
  const points: string[] = []
  for (let x = 0; x <= end; x += 2) points.push(`${x === 0 ? 'M' : 'L'}${x} ${(8 + 3 * Math.sin((x / 18) * 2 * Math.PI)).toFixed(1)}`)
  return (
    <svg aria-hidden="true" width="100%" height="16" viewBox={`0 0 ${WAVE_WIDTH} 16`} preserveAspectRatio="none">
      <line x1={end + 8} y1="8" x2={WAVE_WIDTH} y2="8" stroke="var(--md-secondary-container)" strokeWidth="4" strokeLinecap="round" />
      <path d={points.join(' ')} fill="none" stroke="var(--md-primary)" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Sends the phone's changes and its time on the page, a batch at a time,
 * trying again after a failure. Picks show at once; the server's count
 * replaces the local one whenever nothing is waiting, which brings in other
 * phones' picks. Offline keeping across reloads is #19.
 */
function useSender(token: string, startPicks: number) {
  const queue = useRef<PickChange[]>([])
  const seconds = useRef(0)
  const busy = useRef(false)
  const [picks, setPicks] = useState(startPicks)
  const [save, setSave] = useState<Save>('saved')
  // Why the last changes were refused, e.g. selections closed meanwhile.
  const [refused, setRefused] = useState('')
  const [retryTick, setRetryTick] = useState(0)

  const flush = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      while (queue.current.length || seconds.current >= 1) {
        const batch = queue.current.slice(0, MAX_CHANGES)
        const secs = Math.floor(seconds.current)
        if (batch.length) setSave('saving')
        const res = await sendPicks(token, batch, secs)
        if (res.error && (res.status === 0 || res.status === 429 || res.status >= 500)) {
          // Offline or the server is busy: the same changes go again soon.
          setSave('retrying')
          setTimeout(() => setRetryTick((n) => n + 1), RETRY_MS)
          return
        }
        seconds.current -= secs
        // A newer change to the same photo stays queued: only what was sent goes.
        queue.current = queue.current.filter((c) => !batch.includes(c))
        if (res.error) setRefused(res.error.error)
        else if (!queue.current.length) setPicks(res.data.picks)
      }
      setSave('saved')
    } finally {
      busy.current = false
    }
  }, [token])

  useEffect(() => {
    if (retryTick) void flush()
  }, [retryTick, flush])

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
      queue.current = queueChange(queue.current, { photoId, status: after, at: new Date().toISOString() })
      setPicks((n) => n + pickDelta(before, after))
      void flush()
    },
    [flush],
  )
  return { picks, save, refused, record }
}

interface Loaded {
  functionId: string
  photos: SwipePhoto[]
  total: number
  next: number
}

interface Step {
  functionId: string
  index: number
  before: PickStatus
  after: PickStatus
}

type Leave = { photo: SwipePhoto; dir: 'left' | 'right' | 'up'; from: number }

/** The photo card: drag right to select, left to skip. */
function SwipeCard({
  photo,
  functionName,
  watermark,
  drag,
  onDrag,
  onDecide,
}: {
  photo: SwipePhoto
  functionName: string
  watermark: boolean
  drag: number
  onDrag: (dx: number) => void
  onDecide: (status: 'picked' | 'skipped', from: number) => void
}) {
  const start = useRef<{ x: number; id: number } | null>(null)
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    start.current = { x: e.clientX, id: e.pointerId }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (start.current?.id === e.pointerId) onDrag(e.clientX - start.current.x)
  }
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (start.current?.id !== e.pointerId) return
    const dx = e.clientX - start.current.x
    start.current = null
    if (Math.abs(dx) > e.currentTarget.clientWidth * SWIPE_SHARE) onDecide(dx > 0 ? 'picked' : 'skipped', dx)
    else onDrag(0)
  }
  const hint = drag > 24 ? 'picked' : drag < -24 ? 'skipped' : photo.status
  const stamp = stampOf(hint)
  return (
    <div
      className={`swipe-card${drag ? ' swipe-card-dragging' : ''}`}
      style={{ transform: drag ? `translateX(${drag}px) rotate(${drag / 24}deg)` : undefined }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        start.current = null
        onDrag(0)
      }}
    >
      <WatermarkedPhoto src={photo.url} alt={photo.filename} watermark={watermark} fit="contain" lazy={false} className="swipe-photo" />
      {stamp && <span className={`swipe-stamp swipe-stamp-${hint}`}>{stamp}</span>}
      <div className="swipe-caption">
        <span>{photo.filename}</span>
        <span>{functionName}</span>
      </div>
    </div>
  )
}

/** /s/<token>/pick: swipe through the photos, one function at a time. */
export function ClientSwipe({ token, view, startFunction }: { token: string; view: ClientView; startFunction?: string }) {
  const { branding } = useConfig()
  const fns = view.functions ?? []
  const allowMaybe = !!view.allowMaybe
  const [fnId, setFnId] = useState(() => fns.find((f) => f.id === startFunction)?.id ?? fns.find((f) => f.seen < f.photos)?.id ?? fns[0]?.id ?? '')
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(0)
  const [leave, setLeave] = useState<Leave | null>(null)
  const [history, setHistory] = useState<Step[]>([])
  const loading = useRef(false)
  const { picks, save, refused, record } = useSender(token, view.picks ?? 0)

  const fn = fns.find((f) => f.id === fnId)
  const photos = loaded?.functionId === fnId ? loaded.photos : NO_PHOTOS
  const photo = photos[index] as SwipePhoto | undefined

  // A function's first page, starting at its first photo nobody swiped.
  useEffect(() => {
    if (!fnId) return
    let live = true
    loading.current = true
    void fetchSwipePhotos(token, fnId, 0).then((res) => {
      if (!live) return
      loading.current = false
      if ('error' in res) return setError(res.error.error)
      setError('')
      setLoaded({ functionId: fnId, ...res.data })
      const at = firstUnseen(res.data.photos)
      setIndex(at < 0 ? (res.data.next ? res.data.photos.length : 0) : at)
    })
    return () => {
      live = false
    }
  }, [token, fnId])

  // The next page, before the loaded photos run out.
  useEffect(() => {
    if (!loaded || loaded.functionId !== fnId || !loaded.next || loading.current || index < loaded.photos.length - LOAD_AHEAD) return
    loading.current = true
    void fetchSwipePhotos(token, fnId, loaded.next).then((res) => {
      loading.current = false
      if ('error' in res) return setError(res.error.error)
      setLoaded((had) => (had && had.functionId === fnId ? { ...had, photos: [...had.photos, ...res.data.photos], next: res.data.next } : had))
    })
  }, [token, fnId, loaded, index])

  // The next few photos load while this one is on screen.
  useEffect(() => {
    for (let i = 1; i <= PRELOAD; i++) if (photos[index + i]) preloadPhoto(photos[index + i].url)
  }, [photos, index])

  const decide = (status: Exclude<PickStatus, 'unseen'>, from = 0) => {
    if (!photo || !loaded) return
    record(photo.id, photo.status, status)
    setHistory((h) => [...h.slice(-99), { functionId: fnId, index, before: photo.status, after: status }])
    setLoaded({ ...loaded, photos: photos.map((p, i) => (i === index ? { ...p, status } : p)) })
    setLeave({ photo: { ...photo, status }, dir: status === 'picked' ? 'right' : status === 'skipped' ? 'left' : 'up', from })
    setDrag(0)
    setIndex(index + 1)
  }

  /** Puts the last swiped photo back as it was and shows it again. */
  const undo = () => {
    const last = history[history.length - 1]
    if (!last) return
    setHistory(history.slice(0, -1))
    setLeave(null)
    const target = last.functionId === fnId ? photos[last.index] : undefined
    if (!target) return
    record(target.id, last.after, last.before)
    setLoaded((had) => (had ? { ...had, photos: had.photos.map((p, i) => (i === last.index ? { ...p, status: last.before } : p)) } : had))
    setIndex(last.index)
  }

  // The leaving card is gone once its animation has played.
  useEffect(() => {
    if (!leave) return
    const t = setTimeout(() => setLeave(null), LEAVE_MS)
    return () => clearTimeout(t)
  }, [leave])

  // Keys, for computers: → select, ← skip, ↑ Maybe, Ctrl/⌘+Z undo. Bound
  // each render, so the keys always act on the photo shown.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return
      if (e.key === 'ArrowRight') decide('picked')
      else if (e.key === 'ArrowLeft') decide('skipped')
      else if (e.key === 'ArrowUp' && allowMaybe) decide('maybe')
      else if (e.key === 'z' && (e.ctrlKey || e.metaKey)) undo()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const before = fns.slice(0, Math.max(0, fns.indexOf(fn!))).reduce((sum, f) => sum + f.photos, 0)
  const total = view.photos ?? 0
  const position = Math.min(before + Math.min(index + 1, fn?.photos ?? 0), total)
  const done = !!loaded && loaded.functionId === fnId && !photo && !loaded.next
  const nextFn = fns.find((f, i) => i > fns.indexOf(fn!) && f.photos > 0)
  const switchTo = (id: string) => {
    if (id === fnId) return
    setLoaded(null)
    setLeave(null)
    setFnId(id)
  }

  return (
    <main className="client-page swipe-page">
      <header className="swipe-head">
        <span className="swipe-who">
          <ClientMark size={40} />
          <span>
            <span>{branding.studioName}</span>
            <b>{view.name}</b>
          </span>
        </span>
        {view.daysLeft !== null && <span className="client-tag client-tag-tertiary">{daysLeftLabel(view.daysLeft)}</span>}
      </header>

      <div className="swipe-tabs" role="tablist" aria-label="Functions">
        {fns.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={f.id === fnId} className="swipe-tab" onClick={() => switchTo(f.id)}>
            {f.id === fnId && <Icon name="check" size={18} />}
            {f.name}
          </button>
        ))}
      </div>

      <div className="swipe-progress">
        <div className="swipe-counts">
          <span>
            <b>{formatCount(picks)}</b> / {formatCount(view.albumLimit)} selected
          </span>
          <span className="muted-inline">
            Photo {formatCount(position)} of {formatCount(total)}
          </span>
        </div>
        <PicksWave share={picks / Math.max(1, view.albumLimit)} />
        <div className="swipe-save" role="status">
          <span />
          <span>
            {save === 'saved' ? (
              <>
                <Icon name="check" size={14} />
                Saved
              </>
            ) : save === 'saving' ? (
              'Saving…'
            ) : (
              'Not saved yet. Trying again…'
            )}
          </span>
        </div>
      </div>

      <div className="swipe-stage">
        {error || refused ? (
          <p role="alert" className="form-notice swipe-message">
            {error || refused}
          </p>
        ) : done ? (
          <div className="swipe-done">
            <b>You’ve seen every photo in {fn?.name}.</b>
            {nextFn && (
              <button type="button" className="btn btn-filled" onClick={() => switchTo(nextFn.id)}>
                Next: {nextFn.name}
              </button>
            )}
            {photos.length > 0 && (
              <button type="button" className="btn btn-text" onClick={() => setIndex(0)}>
                Look through {fn?.name} again
              </button>
            )}
          </div>
        ) : photo ? (
          <SwipeCard
            key={photo.id}
            photo={photo}
            functionName={fn?.name ?? ''}
            watermark={view.watermark ?? true}
            drag={drag}
            onDrag={setDrag}
            onDecide={(status, from) => decide(status, from)}
          />
        ) : (
          <div className="swipe-card" aria-busy="true" />
        )}
        {leave && (
          <div className={`swipe-card swipe-leave swipe-leave-${leave.dir}`} style={{ ['--from' as string]: `${leave.from}px` }} aria-hidden="true">
            <WatermarkedPhoto src={leave.photo.url} alt="" watermark={view.watermark ?? true} fit="contain" lazy={false} className="swipe-photo" />
            <span className={`swipe-stamp swipe-stamp-${leave.photo.status}`}>{stampOf(leave.photo.status)}</span>
          </div>
        )}
      </div>

      <div className="swipe-actions">
        <button type="button" className="swipe-skip" aria-label="Skip photo" disabled={!photo} onClick={() => decide('skipped')}>
          <Icon name="close" size={28} />
        </button>
        {allowMaybe && (
          <button type="button" className="swipe-maybe" disabled={!photo} onClick={() => decide('maybe')}>
            Maybe
          </button>
        )}
        <button type="button" className="swipe-select" aria-label="Select photo" disabled={!photo} onClick={() => decide('picked')}>
          <Icon name="check" size={34} strokeWidth={2.4} />
        </button>
      </div>

      <div className="swipe-more">
        <button type="button" onClick={undo} disabled={!history.length}>
          <Icon name="undo" size={20} />
          Undo
        </button>
      </div>
    </main>
  )
}
