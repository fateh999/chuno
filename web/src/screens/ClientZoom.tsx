import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react'
import { Icon } from '../components/Icon'
import { loadPhoto } from '../components/photoCache'
import { WatermarkedPhoto, type Zoom } from '../components/WatermarkedPhoto'
import type { PickStatus, SwipePhoto } from '../picks'
import { clampZoom, DOUBLE_TAP_ZOOM, NO_ZOOM, zoomAt } from '../zoom'

type Pointer = { x: number; y: number }
const distance = (a: Pointer, b: Pointer) => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * A photo full screen: pinch (or scroll, on a computer) to zoom, drag to
 * look around, double tap to zoom in or out. "View full quality" swaps in
 * the 3000 px copy when the gallery offers it. Select, Maybe and Skip work
 * from here too, when onDecide is given; from Review picks, the previous and
 * next photo instead.
 */
export function ClientZoom({
  photo,
  caption,
  watermark,
  allowMaybe,
  onDecide,
  onClose,
  onDownload,
  onPrev,
  onNext,
}: {
  photo: SwipePhoto
  /** The function and the photo's place, e.g. "Haldi · 112 of 2,400". */
  caption: string
  watermark: boolean
  allowMaybe: boolean
  /** Shows Select, Maybe and Skip. */
  onDecide?: (status: Exclude<PickStatus, 'unseen'>) => void
  onClose: () => void
  /** Saves this photo, clean. Only when the gallery lets the family download it. */
  onDownload?: () => Promise<string | null>
  /** Moves to the previous photo; none on the first. */
  onPrev?: () => void
  /** Moves to the next photo; none on the last. */
  onNext?: () => void
}) {
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM)
  const [hd, setHd] = useState<'off' | 'loading' | 'on'>('off')
  // idle, busy, saved, or what went wrong.
  const [saving, setSaving] = useState('idle')
  const stage = useRef<HTMLDivElement>(null)
  const pointers = useRef(new Map<number, Pointer>())
  const pinch = useRef<{ distance: number; scale: number } | null>(null)
  const close = useRef<HTMLButtonElement>(null)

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
    <div className="zoom" role="dialog" aria-modal="true" aria-label={`${photo.filename}, full screen`}>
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
