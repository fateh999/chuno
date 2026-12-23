import { useEffect, useRef, useState } from 'react'
import { formatCount, linkPath, pickPath, submitSelection, type ClientView } from '../client'
import { useConfig } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { WatermarkedPhoto } from '../components/WatermarkedPhoto'
import { fetchReview, type PickStatus, type ReviewFilter, type ReviewPhoto } from '../picks'
import { nav } from '../session'
import { usePickSync } from '../usePickSync'
import { AlbumFullSheet } from './AlbumFullSheet'
import { ClientLook } from './ClientLook'
import { SubmitSheet } from './SubmitSheet'

interface Loaded {
  filter: ReviewFilter
  photos: ReviewPhoto[]
  total: number
  next: number
}

const isMaybe = (s: PickStatus) => (s === 'maybe' ? 1 : 0)

/** One photo in the grid: tap it to see it big, tap its check mark to pick it or take it out. */
function ReviewCell({
  photo,
  watermark,
  onOpen,
  onToggle,
}: {
  photo: ReviewPhoto
  watermark: boolean
  onOpen: () => void
  onToggle?: () => void
}) {
  const picked = photo.status === 'picked'
  const label = `${photo.filename}, ${picked ? 'selected' : photo.status === 'maybe' ? 'maybe' : 'not selected'}`
  const mark = picked ? (
    <svg aria-hidden="true" width="26" height="26" viewBox="0 0 100 100">
      <path d={COOKIE_PATH} fill="var(--md-primary)" />
      <path d="M33 51l11 11 23-24" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : photo.status === 'maybe' ? (
    <span className="review-maybe">Maybe</span>
  ) : onToggle ? (
    <span className="review-ring" aria-hidden="true" />
  ) : null
  return (
    <div className={`review-cell review-cell-${photo.status}`}>
      <button type="button" className="review-open" aria-label={`View ${photo.filename}`} onClick={onOpen}>
        <WatermarkedPhoto src={photo.thumb} alt="" watermark={watermark} className="review-photo" />
      </button>
      {onToggle ? (
        <button type="button" className="review-badge review-check" aria-pressed={picked} aria-label={label} onClick={onToggle}>
          {mark}
        </button>
      ) : (
        <span className="review-badge" role="img" aria-label={label}>
          {mark}
        </span>
      )}
    </div>
  )
}

/**
 * /s/<token>/review: the family's picks, to look over and change, then send.
 * Once sent, the same grid shows the selection without changing it.
 */
export function ClientReview({ token, view }: { token: string; view: ClientView }) {
  const { branding } = useConfig()
  const sent = view.state === 'submitted'
  const [confirm, setConfirm] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [filter, setFilter] = useState<ReviewFilter>('picked')
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [maybe, setMaybe] = useState(0)
  const [error, setError] = useState('')
  const [fullSheet, setFullSheet] = useState(false)
  // The photo open big, by its place in the grid.
  const [open, setOpen] = useState<number | null>(null)
  const loading = useRef(false)
  const more = useRef<HTMLButtonElement>(null)
  const watermark = view.watermark ?? true

  // The photos shown, for the sync's callbacks, which run outside a render.
  const shown = useRef<ReviewPhoto[]>([])
  useEffect(() => {
    shown.current = loaded?.photos ?? []
  })
  /** Sets photos' statuses where they're loaded, keeping the Maybe count right. */
  const setStatuses = (statuses: Map<string, PickStatus>) => {
    const dMaybe = shown.current.reduce((n, p) => {
      const s = statuses.get(p.id)
      return s ? n + isMaybe(s) - isMaybe(p.status) : n
    }, 0)
    if (dMaybe) setMaybe((n) => n + dMaybe)
    setLoaded((had) => (had ? { ...had, photos: had.photos.map((p) => (statuses.has(p.id) ? { ...p, status: statuses.get(p.id)! } : p)) } : had))
  }
  const sync = usePickSync(token, { picks: view.picks ?? 0, albumLimit: view.albumLimit, preview: view.preview }, {
    onRemote: (changes) => setStatuses(new Map(changes.map((c) => [c.photoId, c.status]))),
    onFull: (changes) => {
      setStatuses(new Map(changes.map((c) => [c.photoId, c.before])))
      setFullSheet(true)
    },
  })
  const { picks, albumLimit, overlay } = sync

  // Another phone sent the selection: the link's page says so.
  useEffect(() => {
    if (sync.submitted && !sent) nav.go(linkPath(token))
  }, [sync.submitted, sent, token])

  const send = async () => {
    setSubmitError('')
    const res = await submitSelection(token)
    if (res.data?.state === 'submitted') nav.go(linkPath(token))
    else setSubmitError(res.error?.error ?? "Couldn't send. Check your internet and try again.")
  }

  // The filter's first page. Photos stay listed when their status changes,
  // so a mistaken tap can be tapped back; the next filter change tidies up.
  useEffect(() => {
    if (!sync.loaded) return
    let live = true
    loading.current = true
    void fetchReview(token, filter, 0).then((res) => {
      if (!live) return
      loading.current = false
      if ('error' in res) return setError(res.error.error)
      setError('')
      const photos = overlay(res.data.photos)
      setLoaded({ filter, photos, total: res.data.total, next: res.data.next })
      // The server's count, with this phone's unsent changes on top.
      setMaybe(res.data.maybe + photos.reduce((n, p, i) => n + isMaybe(p.status) - isMaybe(res.data.photos[i].status), 0))
    })
    return () => {
      live = false
    }
  }, [token, filter, sync.loaded, overlay])

  const loadMore = async () => {
    if (!loaded?.next || loading.current) return
    loading.current = true
    const { filter: f, next } = loaded
    await fetchReview(token, f, next).then((res) => {
      loading.current = false
      if ('error' in res) return setError(res.error.error)
      setLoaded((had) => (had && had.filter === f ? { ...had, photos: [...had.photos, ...overlay(res.data.photos)], next: res.data.next } : had))
    })
  }

  // More photos load as the end of the grid scrolls into view.
  useEffect(() => {
    const el = more.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '800px' })
    io.observe(el)
    return () => io.disconnect()
  })

  const toggle = (photo: ReviewPhoto) => {
    const after: PickStatus = photo.status === 'picked' ? 'skipped' : 'picked'
    if (after === 'picked' && picks >= albumLimit) return setFullSheet(true)
    sync.record(photo.id, photo.status, after)
    setStatuses(new Map([[photo.id, after]]))
  }

  const photos = loaded?.filter === filter ? loaded.photos : null
  const big = open === null ? undefined : photos?.[open]
  // Past the last loaded photo, Next loads the next page first.
  const toNext =
    open !== null && photos && (open + 1 < photos.length || !!loaded?.next)
      ? () => {
          if (open + 1 < photos.length) setOpen(open + 1)
          else void loadMore().then(() => setOpen(open + 1))
        }
      : undefined
  const filters: [ReviewFilter, string][] = [
    ['picked', `Selected · ${formatCount(picks)}`],
    ['maybe', `Maybe · ${formatCount(maybe)}`],
    ['all', 'All'],
  ]
  const empty = { picked: 'Nothing selected yet. Swipe right on the photos you love.', maybe: 'No photos set aside as Maybe.', all: 'No photos yet.' }[filter]

  return (
    <main className="client-page review-page">
      <header className="review-head">
        <a href={sent ? linkPath(token) : pickPath(token)} className="review-back" aria-label={sent ? 'Back' : 'Back to swiping'}>
          <Icon name="back" size={22} />
        </a>
        <span>
          <h1>{sent ? 'Your selection' : 'Review your picks'}</h1>
          <span>{sent ? `Sent to ${branding.studioName}. Ask them to reopen it for changes.` : 'Tap a photo to see it big, the check mark to change your mind'}</span>
        </span>
      </header>

      <div className="review-filters" role="group" aria-label="Show">
        {filters.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => {
              setOpen(null)
              setFilter(key)
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="review-scroll" aria-busy={!photos}>
        {error && (
          <p role="alert" className="form-notice">
            {error}
          </p>
        )}
        {photos && !photos.length && !error && <p className="review-empty">{empty}</p>}
        {photos && photos.length > 0 && (
          <ul className="review-grid" aria-label="Photos">
            {photos.map((p, i) => (
              <li key={p.id}>
                <ReviewCell photo={p} watermark={watermark} onOpen={() => setOpen(i)} onToggle={sent ? undefined : () => toggle(p)} />
              </li>
            ))}
          </ul>
        )}
        {!!loaded?.next && (
          <button ref={more} type="button" className="btn btn-text review-more" onClick={() => void loadMore()}>
            Show more photos
          </button>
        )}
      </div>

      <div className="review-foot">
        <div className="swipe-counts">
          <span>
            <b>{formatCount(picks)}</b> / {formatCount(albumLimit)} selected
          </span>
          {!sent && (
            <span className="muted-inline" role="status">
              {view.preview ? 'Not saved: preview' : sync.offline ? 'Saved on this phone' : sync.save === 'retrying' ? 'Not saved yet. Trying again…' : 'Saved automatically'}
            </span>
          )}
        </div>
        {!sent && sync.refused && (
          <p className="review-refused" role="alert">
            {sync.refused}
          </p>
        )}
        {!sent && (
          <button type="button" className="btn btn-filled review-submit" disabled={picks === 0} onClick={() => setConfirm(true)}>
            Submit selection
          </button>
        )}
      </div>

      {big && open !== null && photos && (
        <ClientLook
          token={token}
          view={view}
          photo={big}
          position={open + 1}
          total={loaded?.total ?? photos.length}
          upcoming={photos.slice(open + 1, open + 4)}
          onPrev={open > 0 ? () => setOpen(open - 1) : undefined}
          onNext={toNext}
          onClose={() => setOpen(null)}
        />
      )}
      {fullSheet && <AlbumFullSheet limit={albumLimit} onClose={() => setFullSheet(false)} />}
      {confirm && (
        <SubmitSheet
          picks={picks}
          maybe={maybe}
          waiting={sync.pending > 0}
          error={sync.offline ? "You're offline. Your picks are saved on this phone: send when you're back online." : submitError}
          onSend={send}
          onClose={() => {
            setConfirm(false)
            setSubmitError('')
          }}
        />
      )}
    </main>
  )
}

