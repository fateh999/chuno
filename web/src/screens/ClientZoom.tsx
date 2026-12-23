import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { loadPhoto } from '../components/photoCache'
import { WatermarkedPhoto, type Zoom } from '../components/WatermarkedPhoto'
import type { PickStatus, SwipePhoto } from '../picks'
import { clampZoom, DOUBLE_TAP_ZOOM, NO_ZOOM, zoomAt } from '../zoom'

type Pointer = { x: number; y: number }
const distance = (a: Pointer, b: Pointer) => Math.hypot(a.x - b.x, a.y - b.y)

/** A sideways swipe this long, in CSS pixels, moves to the next or previous photo. */
const SWIPE_PX = 60

/**
 * A photo full screen: pinch (or scroll, on a computer) to zoom, drag to
 * look around, double tap to zoom in or out. "View full quality" swaps in
 * the 3000 px copy when there is one. For the family, Select, Maybe and Skip
 * work from here too; the photographer's gallery page opens it without them,
 * and moves between photos with the arrows, the arrow keys or a swipe.
 */
export function ClientZoom({
  photo,
  caption,
  watermark,
  allowMaybe = false,
  onDecide,
  onClose,
  onDownload,
  onPrev,
  onNext,
  pick,
  wide = false,
}: {
  photo: SwipePhoto
  /** The function and the photo's place, e.g. "Haldi · 112 of 2,400". */
  caption: string
  watermark: boolean
  allowMaybe?: boolean
  /** Shows Select, Maybe and Skip. */
  onDecide?: (status: Exclude<PickStatus, 'unseen'>) => void
  onClose: () => void
  /** Saves this photo, clean. Only when the gallery lets the family download it. */
  onDownload?: () => Promise<string | null>
  /** Moves to the previous photo; none on the first. */
  onPrev?: () => void
  /** Moves to the next photo; none on the last. */
  onNext?: () => void
  /** The family's pick, shown to the photographer. */
  pick?: PickStatus
  /** Uses the whole window, for a computer screen. */
  wide?: boolean
}) {
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM)
  const [hd, setHd] = useState<'off' | 'loading' | 'on'>('off')
  // idle, busy, saved, or what went wrong.
  const [saving, setSaving] = useState('idle')
  const stage = useRef<HTMLDivElement>(null)
  const pointers = useRef(new Map<number, Pointer>())
  const pinch = useRef<{ distance: number; scale: number } | null>(null)
  const close = useRef<HTMLButtonElement>(null)
  // Where a one-finger touch started, to tell a swipe to the next photo.
  const start = useRef<Pointer | null>(null)

  useEffect(() => close.current?.focus(), [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft') onPrev?.()
      else if (e.key === 'ArrowRight') onNext?.()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, onPrev, onNext])

  const box = () => ({ width: stage.current?.clientWidth || 1, height: stage.current?.clientHeight || 1 })
  const set = (z: Zoom) => setZoom(clampZoom(z, photo, box()))
  /** A point on screen, from the middle of the photo's box. */
  const fromCentre = (p: Pointer) => {
    const r = stage.current?.getBoundingClientRect()
    return r ? { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 } : { x: 0, y: 0 }
  }

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const [a, b] = [...pointers.current.values()]
    start.current = b ? null : a
    if (b) pinch.current = { distance: distance(a, b), scale: zoom.scale }
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const was = pointers.current.get(e.pointerId)
    if (!was) return
    const now = { x: e.clientX, y: e.clientY }
    pointers.current.set(e.pointerId, now)
    const [a, b] = [...pointers.current.values()]
    if (b && pinch.current) {
      const scale = (pinch.current.scale * distance(a, b)) / Math.max(1, pinch.current.distance)
      set(zoomAt(zoom, scale, fromCentre({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })))
    } else if (zoom.scale > 1) set({ ...zoom, x: zoom.x + now.x - was.x, y: zoom.y + now.y - was.y })
  }
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = null
    // A sideways swipe on the whole photo moves to the next or previous one.
    const from = start.current
    start.current = null
    if (!from || zoom.scale > 1 || pointers.current.size > 0) return
    const dx = e.clientX - from.x
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(e.clientY - from.y)) return
    if (dx < 0) onNext?.()
    else onPrev?.()
  }
  const wheel = (e: ReactWheelEvent<HTMLDivElement>) => set(zoomAt(zoom, zoom.scale * Math.exp(-e.deltaY / 300), fromCentre({ x: e.clientX, y: e.clientY })))

  const showHd = async () => {
    if (!photo.hdUrl || hd !== 'off') return
    setHd('loading')
    // The sharp copy replaces the photo once it has loaded, not before.
    await loadPhoto(photo.hdUrl).then(
      () => setHd('on'),
      () => setHd('off'),
    )
  }

  return (
    <div className={`zoom${wide ? ' zoom-wide' : ''}`} role="dialog" aria-modal="true" aria-label={`${photo.filename}, full screen`}>
      <div className="zoom-head">
        <button ref={close} type="button" className="zoom-close" aria-label="Close full screen" onClick={onClose}>
          <Icon name="close" size={22} />
        </button>
        <span>
          <b>{photo.filename}</b>
          <span role="status">{saving === 'idle' || saving === 'busy' ? caption : saving === 'saved' ? 'Saved to your downloads' : saving}</span>
        </span>
        {onDownload && (
          <button
            type="button"
            className="zoom-close"
            aria-label="Download this photo"
            disabled={saving === 'busy'}
            onClick={() => {
              setSaving('busy')
              void onDownload().then((err) => setSaving(err ?? 'saved'))
            }}
          >
            <Icon name="download" size={22} />
          </button>
        )}
      </div>
      <div
        ref={stage}
        className="zoom-stage"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onWheel={wheel}
        onDoubleClick={(e) => set(zoom.scale > 1 ? NO_ZOOM : zoomAt(zoom, DOUBLE_TAP_ZOOM, fromCentre({ x: e.clientX, y: e.clientY })))}
      >
        <WatermarkedPhoto
          src={hd === 'on' && photo.hdUrl ? photo.hdUrl : photo.url}
          alt={photo.filename}
          watermark={watermark}
          fit="contain"
          zoom={zoom}
          lazy={false}
          className="zoom-photo"
        />
        {onPrev && <NavButton dir="prev" onClick={onPrev} />}
        {onNext && <NavButton dir="next" onClick={onNext} />}
      </div>
      <div className="zoom-tools">
        {photo.hdUrl && (
          <button type="button" className="zoom-hd" aria-pressed={hd === 'on'} disabled={hd === 'loading'} onClick={() => void showHd()}>
            <span>HD</span>
            {hd === 'on' ? 'Full quality' : hd === 'loading' ? 'Loading full quality…' : 'View full quality'}
          </button>
        )}
        {pick === 'picked' ? (
          <span className="zoom-pick">
            <PickedMark size={18} />
            Selected
          </span>
        ) : pick === 'maybe' ? (
          <span className="zoom-pick">Maybe</span>
        ) : null}
        <span>{zoom.scale > 1 ? `${zoom.scale.toFixed(1)}×` : 'Pinch to zoom'}</span>
      </div>
      {onDecide && (
        <div className="swipe-actions zoom-actions">
          <button type="button" className="swipe-skip" aria-label="Skip photo" onClick={() => onDecide('skipped')}>
            <Icon name="close" size={28} />
          </button>
          {allowMaybe && (
            <button type="button" className="swipe-maybe" onClick={() => onDecide('maybe')}>
              Maybe
            </button>
          )}
          <button type="button" className="swipe-select" aria-label="Select photo" onClick={() => onDecide('picked')}>
            <Icon name="check" size={34} strokeWidth={2.4} />
          </button>
        </div>
      )}
    </div>
  )
}

/** The family's check on a picked photo, as in their review grid. */
export function PickedMark({ size }: { size: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 100 100">
      <path d={COOKIE_PATH} fill="var(--md-primary)" />
      <path d="M33 51l11 11 23-24" fill="none" stroke="#fff" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** The previous or next arrow on the photo. It doesn't start a drag or a zoom. */
function NavButton({ dir, onClick }: { dir: 'prev' | 'next'; onClick: () => void }) {
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return (
    <button
      type="button"
      className={`zoom-nav zoom-${dir}`}
      aria-label={dir === 'prev' ? 'Previous photo' : 'Next photo'}
      onPointerDown={stop}
      onPointerUp={stop}
      onDoubleClick={stop}
      onClick={onClick}
    >
      <Icon name={dir === 'prev' ? 'back' : 'forward'} size={22} />
    </button>
  )
}
