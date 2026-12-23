import { useEffect, useRef, useState } from 'react'
import { formatCount, type ClientView } from '../client'
import { Icon } from '../components/Icon'
import { preloadPhoto } from '../components/photoCache'
import { canDownload, downloadPhoto } from '../downloads'
import type { ReviewPhoto } from '../picks'
import { SwipeCard } from './ClientSwipe'
import { ClientZoom } from './ClientZoom'

/**
 * A photo from Review picks, big: the swipe screen's card with its pick on
 * it, but the swipes are locked and Previous and Next take the place of Skip,
 * Maybe and Select. The check mark in the grid changes a pick. Tap the card
 * for full screen.
 */
export function ClientLook({
  token,
  view,
  photo,
  position,
  total,
  upcoming,
  onPrev,
  onNext,
  onClose,
}: {
  token: string
  view: ClientView
  photo: ReviewPhoto
  /** The photo's place in the grid, from 1. */
  position: number
  total: number
  /** The next few photos, loaded while this one is on screen. */
  upcoming: ReviewPhoto[]
  /** None on the first photo. */
  onPrev?: () => void
  /** None on the last photo. */
  onNext?: () => void
  onClose: () => void
}) {
  const [zoom, setZoom] = useState(false)
  const close = useRef<HTMLButtonElement>(null)
  const watermark = view.watermark ?? true
  const functionName = view.functions?.find((f) => f.id === photo.functionId)?.name ?? ''
  const caption = `${formatCount(position)} of ${formatCount(total)}`

  useEffect(() => close.current?.focus(), [])
  useEffect(() => {
    for (const p of upcoming) preloadPhoto(p.url)
  }, [upcoming])
  // Keys, for computers: ← and → move, Esc goes back to the grid. Full screen has its own.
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

  return (
    <div className="client-look" role="dialog" aria-modal="true" aria-label={`${photo.filename}, ${caption}`}>
      <div className="client-page swipe-page">
        <header className="review-head">
          <button ref={close} type="button" className="review-back" aria-label="Back to your picks" onClick={onClose}>
            <Icon name="back" size={22} />
          </button>
          <span>
            <h1>{functionName}</h1>
            <span>Photo {caption}</span>
          </span>
        </header>
        <div className="swipe-stage">
          <SwipeCard key={photo.id} photo={photo} functionName={functionName} watermark={watermark} drag={0} onDrag={() => {}} onOpen={() => setZoom(true)} />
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
          key={photo.id}
          photo={photo}
          caption={`${functionName} · ${caption}`}
          watermark={watermark}
          allowMaybe={!!view.allowMaybe}
          onClose={() => setZoom(false)}
          onDownload={canDownload(view, photo.status) ? () => downloadPhoto(token, photo.id) : undefined}
          onPrev={onPrev}
          onNext={onNext}
        />
      )}
    </div>
  )
}
