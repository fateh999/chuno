import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button, Card } from '../components/ui'
import { useConfig } from '../config'
import {
  clientLinkMessage,
  eventLabel,
  expiryLine,
  expiryValue,
  type GalleryPage as Page,
  type PhotosPage,
  type Thumbnail,
} from '../galleries'
import { getJSON, requestJSON, useCan } from '../session'
import { shortLink, whatsAppURL } from '../team'
import { GalleryHead } from './NewGallery'
import { useCopy } from './teamHooks'

const n = (x: number) => x.toLocaleString('en')
const api = (id: string) => `/api/galleries/${encodeURIComponent(id)}`

/** "Wedding · 2,400 photos · Album limit 300 · Link expires 14 Dec (6 days)" */
function headSub(g: Page) {
  const photos = g.photos ? `${n(g.photos)} ${g.photos === 1 ? 'photo' : 'photos'}` : 'No photos yet'
  return `${eventLabel(g.eventType)} · ${photos} · Album limit ${n(g.albumLimit)} · ${expiryLine(g)}`
}

/** One function's thumbnails, a page at a time. */
function Thumbnails({ galleryId, functionId }: { galleryId: string; functionId: string }) {
  const [photos, setPhotos] = useState<Thumbnail[]>([])
  const [next, setNext] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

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
  }
  // Each function mounts its own Thumbnails (keyed by function), so this runs once per function.
  useEffect(() => {
    void fetchPage(0).then((res) => apply(0, res))
  }, [fetchPage])
  const more = () => {
    setLoading(true)
    void fetchPage(next).then((res) => apply(next, res))
  }

  return (
    <>
      {error && (
        <p role="alert" className="form-notice">
          {error}
        </p>
      )}
      <ul className="thumb-grid" aria-label="Photos" aria-busy={loading}>
        {photos.map((p) => (
          <li key={p.id}>
            <img src={p.url} alt={p.filename} title={p.filename} width={p.width} height={p.height} loading="lazy" decoding="async" />
          </li>
        ))}
      </ul>
      {next > 0 && (
        <Button variant="text" className="thumb-more" disabled={loading} onClick={more}>
          Show more
        </Button>
      )}
    </>
  )
}

function PhotosCard({ page, canUpload }: { page: Page; canUpload: boolean }) {
  const [shown, setShown] = useState(page.functions[0]?.id ?? '')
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
      {shown && <Thumbnails key={shown} galleryId={page.id} functionId={shown} />}
    </Card>
  )
}

/** One link for the family, with Send on WhatsApp and Copy. Either one counts as sharing it. */
function ClientLinkCard({ page, onShare }: { page: Page; onShare: () => Promise<string> }) {
  const { branding } = useConfig()
  const { copied, copy } = useCopy()
  const [error, setError] = useState('')
  const closed = page.status === 'closed'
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
          <b>{page.devices ? `${n(page.devices)} ${page.devices === 1 ? 'device' : 'devices'}` : 'Not yet'}</b>
        </li>
      </ul>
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

  useEffect(() => {
    void getJSON<Page>(api(id)).then((res) => {
      if ('data' in res) setPage(res.data)
      else setError(res.error.error)
    })
  }, [id])

  /** POSTs a change and shows the page it returns; the error text, or ''. */
  async function change(action: 'share' | 'extend') {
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
            {page.status !== 'closed' && (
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
