import { formatCount } from '../client'
import { COOKIE_PATH } from '../components/cookie'

/**
 * "Album is full": the family's picks over every phone reached the album
 * limit. One has to go before another can come in.
 */
export function AlbumFullSheet({ limit, onReview, onClose }: { limit: number; onReview?: () => void; onClose: () => void }) {
  return (
    <div className="swipe-sheet-backdrop" onClick={onClose}>
      <div className="swipe-sheet" role="dialog" aria-modal="true" aria-labelledby="album-full" onClick={(e) => e.stopPropagation()}>
        <svg aria-hidden="true" width="56" height="56" viewBox="0 0 100 100">
          <path d={COOKIE_PATH} fill="var(--md-primary-container)" />
          <g transform="translate(29 29) scale(1.75)" fill="none" stroke="var(--md-on-primary-container)" strokeWidth="2">
            <rect x="4" y="4" width="7" height="7" rx="2" />
            <rect x="13" y="4" width="7" height="7" rx="2" />
            <rect x="4" y="13" width="7" height="7" rx="2" />
            <rect x="13" y="13" width="7" height="7" rx="2" />
          </g>
        </svg>
        <h2 id="album-full">Album is full</h2>
        <p>
          Your family has picked {formatCount(limit)} of {formatCount(limit)}, across all phones. To add this photo, remove one you like less.
        </p>
        {onReview && (
          <button type="button" className="btn btn-filled swipe-sheet-main" onClick={onReview}>
            Review picks and swap
          </button>
        )}
        <button type="button" className="btn btn-text" autoFocus={!onReview} onClick={onClose}>
          {onReview ? 'Keep looking (skip only)' : 'OK'}
        </button>
      </div>
    </div>
  )
}
