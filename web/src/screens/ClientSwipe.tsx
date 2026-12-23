import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { daysLeftLabel, formatCount, linkPath, reviewPath, type ClientView } from '../client'
import { Icon } from '../components/Icon'
import { preloadPhoto } from '../components/photoCache'
import { WatermarkedPhoto } from '../components/WatermarkedPhoto'
import { useConfig } from '../config'
import { fetchSwipePhotos, firstUnseen, stampOf, type PickStatus, type SwipePhoto } from '../picks'
import { usePickSync } from '../usePickSync'
import { nav } from '../session'
import { AlbumFullSheet } from './AlbumFullSheet'
import { ClientMark } from './ClientLink'
import { ClientZoom } from './ClientZoom'
import { canDownload, downloadPhoto } from '../downloads'

const WAVE_WIDTH = 350
/** How many photos ahead are loaded before they are shown. */
const PRELOAD = 3
/** Load the next page this many photos before the end of the loaded ones. */
const LOAD_AHEAD = 10
/** A touch that moves less than this is a tap: it opens full screen. */
const TAP_SLOP = 6
/** A drag past this share of the card's width decides. */
const SWIPE_SHARE = 0.28
/** The leaving card's animation (also in components.css). */
const LEAVE_MS = 200

const NO_PHOTOS: SwipePhoto[] = []
/** The caption pill over the bottom of the card (.swipe-caption) and a gap above it: the watermark stays clear of it. */
const CAPTION_CLEAR = 64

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
  onOpen,
}: {
  photo: SwipePhoto
  functionName: string
  watermark: boolean
  drag: number
  onDrag: (dx: number) => void
  onDecide: (status: 'picked' | 'skipped', from: number) => void
  onOpen: () => void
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
    if (Math.abs(dx) < TAP_SLOP) {
      onDrag(0)
      onOpen()
    } else if (Math.abs(dx) > e.currentTarget.clientWidth * SWIPE_SHARE) onDecide(dx > 0 ? 'picked' : 'skipped', dx)
    else onDrag(0)
  }
  const hint = drag > 24 ? 'picked' : drag < -24 ? 'skipped' : photo.status
  const stamp = stampOf(hint)
  return (
    <div
      className={`swipe-card${drag ? ' swipe-card-dragging' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`View ${photo.filename} full screen`}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        onOpen()
      }}
      style={{ transform: drag ? `translateX(${drag}px) rotate(${drag / 24}deg)` : undefined }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        start.current = null
        onDrag(0)
      }}
    >
      <WatermarkedPhoto
        src={photo.url}
        alt={photo.filename}
        watermark={watermark}
        fit="contain"
        clearBottom={CAPTION_CLEAR}
        lazy={false}
        className="swipe-photo"
      />
      {stamp && <span className={`swipe-stamp swipe-stamp-${hint}`}>{stamp}</span>}
      <div className="swipe-caption">
        <span>{photo.filename}</span>
        <span>{functionName}</span>
      </div>
    </div>
  )
}

/**
 * /s/<token>/pick: swipe through the photos, one function at a time. The
 * arrows on the photo move without picking. Review picks opens it at a photo.
 */
export function ClientSwipe({
  token,
  view,
  startFunction,
  startPhoto,
}: {
  token: string
  view: ClientView
  startFunction?: string
  /** A photo in startFunction to open at, instead of the first one nobody swiped. */
  startPhoto?: string
}) {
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
  const [fullSheet, setFullSheet] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const loading = useRef(false)
  // The photo to open at, once: the first time its function loads.
  const startAt = useRef(startPhoto && startFunction ? { functionId: startFunction, photoId: startPhoto } : null)
  const setStatuses = (statuses: Map<string, PickStatus>) =>
    setLoaded((had) => (had ? { ...had, photos: had.photos.map((p) => (statuses.has(p.id) ? { ...p, status: statuses.get(p.id)! } : p)) } : had))
  const sync = usePickSync(token, { picks: view.picks ?? 0, albumLimit: view.albumLimit, preview: view.preview }, {
    onRemote: (changes) => setStatuses(new Map(changes.map((c) => [c.photoId, c.status]))),
    onFull: (changes) => {
      setStatuses(new Map(changes.map((c) => [c.photoId, c.before])))
      // Back to the photo that didn't fit, which the sheet talks about.
      const back = photosRef.current.findIndex((p) => changes.some((c) => c.photoId === p.id))
      if (back >= 0 && back < indexRef.current) setIndex(back)
      setLeave(null)
      setFullSheet(true)
    },
  })
  const { picks, albumLimit, save, refused, record, overlay } = sync
  // Another phone sent the selection: the link's page says so.
  useEffect(() => {
    if (sync.submitted) nav.go(linkPath(token))
  }, [sync.submitted, token])
  const full = picks >= albumLimit

  const fn = fns.find((f) => f.id === fnId)
  const photos = loaded?.functionId === fnId ? loaded.photos : NO_PHOTOS
  const photo = photos[index] as SwipePhoto | undefined
  // For the sync's callbacks, which run outside a render.
  const photosRef = useRef(photos)
  const indexRef = useRef(index)
  useEffect(() => {
    photosRef.current = photos
    indexRef.current = index
  })

  // A function's first page, starting at its first photo nobody swiped, or
  // at the photo Review picks opened, loading pages until it's there.
  // Waits for the changes saved on this phone, which go on top.
  useEffect(() => {
    if (!fnId || !sync.loaded) return
    let live = true
    loading.current = true
    const start = startAt.current?.functionId === fnId ? startAt.current.photoId : ''
    startAt.current = null
    void (async () => {
      const res = await fetchSwipePhotos(token, fnId, 0)
      if (!live) return
      if ('error' in res) {
        loading.current = false
        return setError(res.error.error)
      }
      let photos = overlay(res.data.photos)
      let next = res.data.next
      while (start && next && !photos.some((p) => p.id === start)) {
        const more = await fetchSwipePhotos(token, fnId, next)
        if (!live) return
        if ('error' in more) break
        photos = [...photos, ...overlay(more.data.photos)]
        next = more.data.next
      }
      loading.current = false
      setError('')
      setLoaded({ functionId: fnId, total: res.data.total, photos, next })
      const wanted = start ? photos.findIndex((p) => p.id === start) : -1
      const at = wanted >= 0 ? wanted : firstUnseen(photos)
      setIndex(at < 0 ? (next ? photos.length : 0) : at)
    })()
    return () => {
      live = false
    }
  }, [token, fnId, sync.loaded, overlay])

  /** Moves to another photo of this function without picking. */
  const goTo = (i: number) => {
    setLeave(null)
    setDrag(0)
    setIndex(i)
  }
  const hasNext = !!photo && (index + 1 < photos.length || !!loaded?.next)

  // The next page, before the loaded photos run out.
  useEffect(() => {
    if (!loaded || loaded.functionId !== fnId || !loaded.next || loading.current || index < loaded.photos.length - LOAD_AHEAD) return
    loading.current = true
    void fetchSwipePhotos(token, fnId, loaded.next).then((res) => {
      loading.current = false
      if ('error' in res) return setError(res.error.error)
      setLoaded((had) => (had && had.functionId === fnId ? { ...had, photos: [...had.photos, ...overlay(res.data.photos)], next: res.data.next } : had))
    })
  }, [token, fnId, loaded, index, overlay])

  // The next few photos load while this one is on screen.
  useEffect(() => {
    for (let i = 1; i <= PRELOAD; i++) if (photos[index + i]) preloadPhoto(photos[index + i].url)
  }, [photos, index])

  const decide = (status: Exclude<PickStatus, 'unseen'>, from = 0) => {
    if (!photo || !loaded) return
    // The album is full over every phone: one has to go before this can.
    if (status === 'picked' && photo.status !== 'picked' && full) {
      setDrag(0)
      setFullSheet(true)
      return
    }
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
      if (e.target instanceof HTMLInputElement || fullSheet || zoomOpen) return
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

      {sync.offline && (
        <div className="swipe-offline" role="status">
          <Icon name="wifiOff" size={22} />
          <span>
            <b>No internet. Keep picking.</b>
            {sync.pending > 0 && (
              <span>
                {formatCount(sync.pending)} {sync.pending === 1 ? 'pick' : 'picks'} saved on this phone. They’ll sync when you’re back online.
              </span>
            )}
          </span>
        </div>
      )}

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
            <b>{formatCount(picks)}</b> / {formatCount(albumLimit)} selected
          </span>
          <span className="muted-inline">
            Photo {formatCount(position)} of {formatCount(total)}
          </span>
        </div>
        <PicksWave share={picks / Math.max(1, albumLimit)} />
        <div className="swipe-save">
          <span>
            {sync.phones > 1 && (
              <>
                <span className="swipe-dot" />
                {formatCount(sync.phones)} phones picking together
              </>
            )}
          </span>
          <span role="status">
            {view.preview ? (
              'Not saved: preview'
            ) : save === 'saved' ? (
              <>
                <Icon name="check" size={14} />
                Saved
              </>
            ) : save === 'saving' ? (
              'Saving…'
            ) : save === 'offline' ? (
              'Saved on this phone'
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
            onOpen={() => setZoomOpen(true)}
          />
        ) : (
          <div className="swipe-card" aria-busy="true" />
        )}
        {photo && index > 0 && (
          <button type="button" className="swipe-nav swipe-nav-prev" aria-label="Previous photo" onClick={() => goTo(index - 1)}>
            <Icon name="back" size={22} />
          </button>
        )}
        {hasNext && (
          <button type="button" className="swipe-nav swipe-nav-next" aria-label="Next photo" onClick={() => goTo(index + 1)}>
            <Icon name="forward" size={22} />
          </button>
        )}
        {leave && (
          <div className={`swipe-card swipe-leave swipe-leave-${leave.dir}`} style={{ ['--from' as string]: `${leave.from}px` }} aria-hidden="true">
            <WatermarkedPhoto
              src={leave.photo.url}
              alt=""
              watermark={view.watermark ?? true}
              fit="contain"
              clearBottom={CAPTION_CLEAR}
              lazy={false}
              className="swipe-photo"
            />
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
        <a href={reviewPath(token)} className="swipe-review">
          <Icon name="grid" size={20} />
          Review picks
        </a>
      </div>
      {zoomOpen && photo && (
        <ClientZoom
          photo={photo}
          caption={`${fn?.name ?? ''} · ${formatCount(position)} of ${formatCount(total)}`}
          watermark={view.watermark ?? true}
          allowMaybe={allowMaybe}
          onClose={() => setZoomOpen(false)}
          onDownload={canDownload(view, photo.status) ? () => downloadPhoto(token, photo.id) : undefined}
          onDecide={(status) => {
            setZoomOpen(false)
            decide(status)
          }}
        />
      )}
      {fullSheet && <AlbumFullSheet limit={albumLimit} onReview={() => nav.go(reviewPath(token))} onClose={() => setFullSheet(false)} />}
    </main>
  )
}
