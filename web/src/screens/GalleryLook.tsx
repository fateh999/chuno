import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { preloadPhoto } from '../components/photoCache'
import type { GalleryPhoto } from '../galleries'
import type { SwipePhoto } from '../picks'
import { SwipeCard } from './ClientSwipe'
import { ClientZoom } from './ClientZoom'

const n = (x: number) => x.toLocaleString('en')

const swipePhotoOf = (p: GalleryPhoto): SwipePhoto => ({ id: p.id, filename: p.filename, ...p.full, hdUrl: p.hdUrl, status: p.status })

/**
 * A gallery's photos in the family's selection screen, for the photographer:
 * the same card, with the family's pick on it, but the swipes are locked and
 * Previous and Next take the place of Skip, Maybe and Select. Tap the card
 * for full screen.
 */
export function GalleryLook({
  galleryName,
  functionName,
  photo,
  position,
  total,
  upcoming,
  onPrev,
  onNext,
  onClose,
}: {
  galleryName: string
  functionName: string
  photo: GalleryPhoto
  /** The photo's place in the function, from 1. */
  position: number
  total: number
  /** The next few photos, loaded while this one is on screen. */
  upcoming: GalleryPhoto[]
  /** None on the first photo. */
  onPrev?: () => void
  /** None on the last photo. */
  onNext?: () => void
  onClose: () => void
}) {
  const [zoom, setZoom] = useState(false)
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => close.current?.focus(), [])
  useEffect(() => {
    for (const p of upcoming) preloadPhoto(p.full.url)
  }, [upcoming])
  // Keys, for computers: ← and → move, Esc closes. Full screen has its own.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (zoom) return
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft') onPrev?.()
      else if (e.key === 'ArrowRight') onNext?.()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const shown = swipePhotoOf(photo)
  const caption = `${functionName} · ${n(position)} of ${n(total)}`
  return (
    <div className="gallery-look" role="dialog" aria-modal="true" aria-label={`${galleryName}, ${functionName}`}>
      <div className="client-page swipe-page">
        <header className="swipe-head">
          <span className="swipe-who">
            <span>
              <span>{caption}</span>
              <b>{galleryName}</b>
            </span>
          </span>
          <button ref={close} type="button" className="look-close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={22} />
          </button>
        </header>
        <div className="swipe-stage">
          <SwipeCard key={shown.id} photo={shown} functionName={functionName} watermark={false} drag={0} onDrag={() => {}} onOpen={() => setZoom(true)} />
        </div>
        <div className="swipe-actions">
          <button type="button" className="swipe-skip" disabled={!onPrev} onClick={onPrev}>
            <Icon name="back" size={24} />
            Previous
          </button>
          <button type="button" className="swipe-next" disabled={!onNext} onClick={onNext}>
            Next
            <Icon name="forward" size={24} />
          </button>
        </div>
      </div>
      {zoom && (
        <ClientZoom
          key={shown.id}
          photo={shown}
          caption={caption}
          watermark={false}
          pick={shown.status}
          wide
          onClose={() => setZoom(false)}
          onPrev={onPrev}
          onNext={onNext}
        />
      )}
    </div>
  )
}
