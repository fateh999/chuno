import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button, Card, Chip } from '../components/ui'
import { minutesLabel } from '../client'
import { canCopyToFolder } from '../copyPicks'
import { aiInstructions, exportURL, guessOS, type ComputerOS } from '../export'
import { useConfig } from '../config'
import {
  clientLinkMessage,
  eventLabel,
  expiryLine,
  expiryValue,
  isoDay,
  progressFoot,
  seenPercent,
  shortDate,
  type GalleryPage as Page,
  type GalleryPhoto,
  type PhotosPage,
  type Thumbnail,
} from '../galleries'
import { getJSON, requestJSON, useCan } from '../session'
import { shortLink, whatsAppURL } from '../team'
import { UNSUPPORTED_NOTE } from './CopyPicks'
import { GalleryHead } from './NewGallery'
import { PickedMark } from './ClientZoom'
import { GalleryLook } from './GalleryLook'
import { useCopy } from './teamHooks'

const n = (x: number) => x.toLocaleString('en')
const api = (id: string) => `/api/galleries/${encodeURIComponent(id)}`

/** "Wedding · 2,400 photos · Album limit 300 · Link expires 14 Dec (6 days)" */
function headSub(g: Page) {
  const photos = g.photos ? `${n(g.photos)} ${g.photos === 1 ? 'photo' : 'photos'}` : 'No photos yet'
  return `${eventLabel(g.eventType)} · ${photos} · Album limit ${n(g.albumLimit)} · ${expiryLine(g)}`
}

/** One function's thumbnails, a page at a time, with the family's picks. Tap one to look through them in the selection screen. */
function Thumbnails({
  galleryId,
  galleryName,
  functionId,
  functionName,
}: {
  galleryId: string
  galleryName: string
  functionId: string
  functionName: string
}) {
  const [photos, setPhotos] = useState<GalleryPhoto[]>([])
  const [next, setNext] = useState(0)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  // The photo open in the selection screen, by its place in the list.
  const [open, setOpen] = useState<number | null>(null)

  const fetchPage = useCallback(
    (offset: number) => getJSON<PhotosPage>(`${api(galleryId)}/photos?function=${encodeURIComponent(functionId)}&offset=${offset}`),
    [galleryId, functionId],
  )
  const apply = (offset: number, res: Awaited<ReturnType<typeof fetchPage>>) => {
    setLoading(false)
    if ('error' in res) return setError(res.error.error)
    setError('')
    setPhotos((had) => (offset ? [...had, ...res.data.photos] : res.data.photos))
    setNext(res.data.next)
    setTotal(res.data.total)
  }
  // Each function mounts its own Thumbnails (keyed by function), so this runs once per function.
  useEffect(() => {
    void fetchPage(0).then((res) => apply(0, res))
  }, [fetchPage])
  const more = () => {
    setLoading(true)
    return fetchPage(next).then((res) => apply(next, res))
  }

  const photo = open === null ? undefined : photos[open]
  // Past the last loaded photo, the next one loads the next page first.
  const toNext =
    open !== null && (open + 1 < photos.length || (next > 0 && !loading))
      ? () => {
          if (open + 1 < photos.length) setOpen(open + 1)
          else void more().then(() => setOpen(open + 1))
        }
      : undefined

  return (
    <>
      {error && (
        <p role="alert" className="form-notice">
          {error}
        </p>
      )}
      <ul className="thumb-grid" aria-label="Photos" aria-busy={loading}>
        {photos.map((p, i) => (
          <li key={p.id}>
            <button type="button" className="thumb-open" onClick={() => setOpen(i)}>
              <img src={p.url} alt={p.filename} title={p.filename} width={p.width} height={p.height} loading="lazy" decoding="async" />
              {p.status === 'picked' ? (
                <span className="review-badge">
                  <PickedMark size={22} />
                  <span className="visually-hidden">, picked</span>
                </span>
              ) : p.status === 'maybe' ? (
                <span className="review-badge review-maybe">Maybe</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      {next > 0 && (
        <Button variant="text" className="thumb-more" disabled={loading} onClick={() => void more()}>
          Show more
        </Button>
      )}
      {photo && open !== null && (
        <GalleryLook
          galleryName={galleryName}
          functionName={functionName}
          photo={photo}
          position={open + 1}
          total={total}
          upcoming={photos.slice(open + 1, open + 4)}
          onClose={() => setOpen(null)}
          onPrev={open > 0 ? () => setOpen(open - 1) : undefined}
          onNext={toNext}
        />
      )}
    </>
  )
}

/** The automatic cleanup deleted the files: say so instead of showing broken thumbnails. */
function PhotosRemoved({ at }: { at: string }) {
  return (
    <div className="photos-removed" role="status">
      <span className="add-photos-icon">
        <Icon name="info" />
      </span>
      <div>
        <b>Photos removed · {shortDate(isoDay(at))}</b>
        <span className="muted">
          Photos are deleted 7 days after the family submits, or 14 days after the link expires. Selections and exports are kept.
        </span>
      </div>
    </div>
  )
}

function PhotosCard({ page, canUpload }: { page: Page; canUpload: boolean }) {
  const [shown, setShown] = useState(page.functions[0]?.id ?? '')
  if (page.photosRemovedAt) {
    return (
      <Card title="Photos">
        <PhotosRemoved at={page.photosRemovedAt} />
        <ul className="fn-chips fn-chips-static" aria-label="Functions">
          {page.functions.map((f) => (
            <li key={f.id} className="fn-chip">{`${f.name} · ${n(f.photos)}`}</li>
          ))}
        </ul>
      </Card>
    )
  }
  return (
    <Card title="Photos">
      {canUpload && page.status !== 'closed' && (
        <div className="add-photos">
          <div className="add-photos-text">
            <span className="add-photos-icon">
              <Icon name="upload" />
            </span>
            <div>
              <b>Add more photos</b>
              <span className="muted">Drop the event folder. Subfolders become functions. Photos are resized on your computer before upload.</span>
            </div>
          </div>
          <Button className="btn-medium" href={`/galleries/${page.id}/upload`}>
            Choose folder
          </Button>
        </div>
      )}
      {page.functions.length > 0 && (
        <div className="fn-chips" role="group" aria-label="Functions">
          {page.functions.map((f) => (
            <button key={f.id} type="button" className="fn-chip" aria-pressed={f.id === shown} onClick={() => setShown(f.id)}>
              {`${f.name} · ${n(f.photos)}`}
            </button>
          ))}
        </div>
      )}
      {shown && (
        <Thumbnails
          key={shown}
          galleryId={page.id}
          galleryName={page.name}
          functionId={shown}
          functionName={page.functions.find((f) => f.id === shown)?.name ?? ''}
        />
      )}
    </Card>
  )
}

/** "8 Dec, 9:14 PM" */
const sentAt = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/ (am|pm)$/i, (m) => m.toUpperCase())

/** The newest picks: thumbnails with a check, or their filenames once the photos are removed. */
function LatestPicks({ latest, removed, dense = false }: { latest: Thumbnail[]; removed: boolean; dense?: boolean }) {
  if (latest.length === 0) return null
  if (removed) {
    return (
      <ul className="selection-names" aria-label="Latest picks">
        {latest.map((p) => (
          <li key={p.id}>{p.filename}</li>
        ))}
      </ul>
    )
  }
  return (
    <ul className={`selection-latest${dense ? ' selection-latest-dense' : ''}`} aria-label="Latest picks">
      {latest.map((p) => (
        <li key={p.id}>
          <img src={p.url} alt={p.filename} title={p.filename} width={p.width} height={p.height} loading="lazy" decoding="async" />
          <PickedMark size={20} />
        </li>
      ))}
    </ul>
  )
}

/** The family is picking: picked of the limit, Maybe, how much they've seen, the latest picks and when a phone was last on the link. */
function ProgressCard({ page }: { page: Page }) {
  const g = page.progress!
  const started = page.state === 'in_progress'
  return (
    <section className="card selection-card" aria-labelledby="selection-title">
      <div className="selection-head">
        <h2 id="selection-title">Selection</h2>
        <Chip tone={started ? 'primary' : 'neutral'}>{started ? 'In progress' : 'Not started'}</Chip>
      </div>
      <dl className="selection-stats">
        <div className="selection-stat-primary">
          <dd>{n(page.picks)}</dd>
          <dt>picked of {n(page.albumLimit)}</dt>
        </div>
        <div className="selection-stat-secondary">
          <dd>{n(g.maybe)}</dd>
          <dt>in Maybe</dt>
        </div>
        <div className="selection-stat-tertiary">
          <dd>{seenPercent(g.seen, page.photos)}%</dd>
          <dt>of photos seen</dt>
        </div>
      </dl>
      <LatestPicks latest={g.latest} removed={!!page.photosRemovedAt} dense />
      <span className="selection-foot">{progressFoot(g)}</span>
    </section>
  )
}

/** The family sent their picks: the numbers, the latest picks and Reopen. */
function SubmittedCard({ page, canManage, onReopen }: { page: Page; canManage: boolean; onReopen: () => Promise<string> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const s = page.submission!
  const reopen = async () => {
    setBusy(true)
    setError(await onReopen())
    setBusy(false)
  }
  return (
    <section className="card selection-card" aria-labelledby="selection-title">
      <div className="selection-head">
        <h2 id="selection-title">Selection</h2>
        <Chip tone="success">Submitted · {sentAt(page.submittedAt!)}</Chip>
      </div>
      <dl className="selection-stats">
        <div className="selection-stat-primary">
          <dd>{n(page.picks)}</dd>
          <dt>picked of {n(page.albumLimit)}</dt>
        </div>
        <div className="selection-stat-neutral">
          <dd>{n(page.devices)}</dd>
          <dt>{page.devices === 1 ? 'device joined' : 'devices joined'}</dt>
        </div>
        <div className="selection-stat-tertiary">
          <dd>{minutesLabel(s.seconds)}</dd>
          <dt>total time</dt>
        </div>
      </dl>
      <LatestPicks latest={s.latest} removed={!!page.photosRemovedAt} />
      {canManage && !page.photosRemovedAt && (
        <div className="selection-reopen">
          <span>
            <b>Family wants changes?</b>
            <span>
              Reopening keeps their {n(page.picks)} {page.picks === 1 ? 'pick' : 'picks'} and lets them edit again. The link gets 3 more days.
            </span>
          </span>
          <Button variant="outlined" className="btn-medium" disabled={busy} onClick={() => void reopen()}>
            Reopen for changes
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="form-notice">
          {error}
        </p>
      )}
    </section>
  )
}

/**
 * Export for album design: copy the picked originals to a folder (Chrome and
 * Edge on a computer), or the CSV of picks and the AI instructions to copy
 * them with it.
 */
function ExportCard({ page }: { page: Page }) {
  const [os, setOS] = useState<ComputerOS>(guessOS)
  const { copied, copy } = useCopy()
  const none = page.picks === 0
  const toFolder = canCopyToFolder()
  return (
    <section className="card export-card" aria-labelledby="export-title">
      <h2 id="export-title">Export for album design</h2>
      <span className="muted">
        {toFolder
          ? 'Copy the picked originals from your event folder into a new folder, right here in the browser. Nothing is uploaded and your originals are never changed.'
          : 'Download the picks as a CSV, then copy the picked originals from your event folder into a new folder. Paste the AI instructions into Claude or ChatGPT with the CSV and it writes the copy commands for you. Your originals are never changed.'}
      </span>
      {page.state !== 'submitted' && (
        <p className="export-note">
          {none
            ? 'No picks yet. The export fills up as the family picks.'
            : `The family hasn't sent their selection yet. The export has their ${n(page.picks)} ${page.picks === 1 ? 'pick' : 'picks'} so far.`}
        </p>
      )}
      <div className="export-actions">
        {toFolder &&
          (none ? (
            <Button className="export-copy" icon="folder" disabled>
              Copy picks to a folder
            </Button>
          ) : (
            <Button className="export-copy" icon="folder" href={`/galleries/${page.id}/copy`}>
              Copy picks to a folder
            </Button>
          ))}
        {none ? (
          <Button variant="outlined" disabled>
            Download CSV
          </Button>
        ) : (
          <a className="btn btn-outlined" href={exportURL(page.id)} download>
            Download CSV
          </a>
        )}
        <div className="export-ai">
          <button type="button" onClick={() => void copy(aiInstructions(page.name, os), 'Copy these instructions:')}>
            {copied ? 'Copied' : 'Copy AI instructions'}
          </button>
          <button
            type="button"
            aria-label={`Instructions for ${os}. Switch to ${os === 'Mac' ? 'Windows' : 'Mac'}`}
            onClick={() => setOS(os === 'Mac' ? 'Windows' : 'Mac')}
          >
            {os}
            <Icon name="chevronDown" size={18} />
          </button>
        </div>
      </div>
      <span className="export-foot">
        {toFolder
          ? 'Copying to a folder works in Chrome and Edge on a computer. In other browsers the button is hidden: use the CSV and AI instructions.'
          : UNSUPPORTED_NOTE}
      </span>
    </section>
  )
}

/** One link for the family, with Send on WhatsApp and Copy. Either one counts as sharing it. */
/** "Preview as client": the server sends the new tab on to the client link with a token that works for an hour. */
const previewURL = (id: string) => `/api/galleries/${encodeURIComponent(id)}/preview`

function ClientLinkCard({ page, onShare }: { page: Page; onShare: () => Promise<string> }) {
  const { branding } = useConfig()
  const { copied, copy } = useCopy()
  const [error, setError] = useState('')
  // A gallery whose photos were removed has nothing left to share.
  const closed = page.status === 'closed' || !!page.photosRemovedAt
  const share = async () => setError(await onShare())
  return (
    <aside className="card client-link" aria-live="polite">
      <h2>Client link</h2>
      <span className="muted">One link for the family. Everyone who opens it adds to the same selection.</span>
      <span className="client-link-text" title="The full link is copied">
        {shortLink(page.link, 6)}
      </span>
      {!closed && (
        <div className="client-link-actions">
          <a
            className="client-link-whatsapp"
            href={whatsAppURL(clientLinkMessage(page, branding.studioName, page.link))}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => void share()}
          >
            Send on WhatsApp
          </a>
          <button
            type="button"
            className="client-link-copy"
            onClick={() => {
              void copy(page.link)
              void share()
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="form-notice">
          {error}
        </p>
      )}
      <ul className="check-rows client-link-rows">
        <li>
          <span>Expires</span>
          <b>{expiryValue(page)}</b>
        </li>
        <li>
          <span>PIN</span>
          <b>{page.pin ? 'On' : 'Off'}</b>
        </li>
        <li>
          <span>Opened</span>
          <b>
            {page.devices ? `${n(page.devices)} ${page.devices === 1 ? 'device' : 'devices'}` : 'Not yet'}
            {page.submission && ' · submitted'}
          </b>
        </li>
      </ul>
      {!page.photosRemovedAt && (
        <>
          <a className="btn btn-outlined client-link-preview" href={previewURL(page.id)} target="_blank" rel="noopener">
            Preview as client
          </a>
          <span className="client-link-preview-note">See exactly what the family sees. Your swipes aren't saved.</span>
        </>
      )}
    </aside>
  )
}

/** /galleries/<id>: the gallery's photos and its client link. */
export function GalleryPage({ id, onLogout }: { id: string; onLogout: () => void }) {
  const [page, setPage] = useState<Page | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const canManage = useCan('galleries.manage')
  const canUpload = useCan('photos.upload')
  const canExport = useCan('exports.read')

  useEffect(() => {
    void getJSON<Page>(api(id)).then((res) => {
      if ('data' in res) setPage(res.data)
      else setError(res.error.error)
    })
  }, [id])

  /** POSTs a change and shows the page it returns; the error text, or ''. */
  async function change(action: 'share' | 'extend' | 'reopen') {
    const res = await requestJSON<Page>(`${api(id)}/${action}`)
    if (res.data) setPage(res.data)
    return res.error?.error ?? ''
  }

  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <div className="page-head-row">
        <GalleryHead title={page?.name ?? (error ? 'Gallery not found' : '')} sub={page ? headSub(page) : undefined} />
        {page && canManage && (
          <div className="page-head-actions">
            {page.status !== 'closed' && !page.photosRemovedAt && (
              <Button variant="tonal" className="btn-medium" onClick={() => void change('extend').then(setNotice)}>
                Extend 7 days
              </Button>
            )}
            <Button variant="outlined" className="btn-medium" icon="settings" href={`/galleries/${page.id}/settings`}>
              Gallery settings
            </Button>
          </div>
        )}
      </div>
      {notice && (
        <p role="alert" className="form-notice">
          {notice}
        </p>
      )}
      {page && (
        <div className="split">
          <div className="split-main">
            <PhotosCard page={page} canUpload={canUpload} />
            {page.progress && <ProgressCard page={page} />}
            {page.submission && <SubmittedCard page={page} canManage={canManage} onReopen={() => change('reopen')} />}
            {canExport && page.state !== 'draft' && <ExportCard page={page} />}
          </div>
          {page.link && (
            <div className="split-side">
              <ClientLinkCard page={page} onShare={() => change('share')} />
            </div>
          )}
        </div>
      )}
    </AppShell>
  )
}
