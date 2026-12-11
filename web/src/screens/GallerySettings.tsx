import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button, Card, Field, SegmentedGroup, Switch } from '../components/ui'
import {
  expiryDaysFor,
  isoDay,
  settingsOf,
  type Downloads,
  type GalleryPage as Page,
  type GallerySettings as Settings,
} from '../galleries'
import { getJSON, nav, requestJSON, useCan } from '../session'

const api = (id: string) => `/api/galleries/${encodeURIComponent(id)}`

export const MSG_FULL_QUALITY_LATER =
  'Full quality applies to photos uploaded from now on. Photos already uploaded stay at 1600 px.'
export const MSG_CLOSED = 'Selections are closed. Settings can’t be changed.'

type FieldName = 'albumLimit' | 'expiryDays'

function Head({ page, error }: { page: Page | null; error: string }) {
  return (
    <div className="page-head">
      <a className="page-back" href={page ? `/galleries/${page.id}` : '/'}>
        <Icon name="back" size={18} />
        {page ? 'Back to gallery' : 'All galleries'}
      </a>
      <h1 className="page-title page-title-44">{page || !error ? 'Gallery settings' : 'Gallery not found'}</h1>
      {page && <span className="page-sub">{page.name}</span>}
    </div>
  )
}

/** A danger zone action that asks once more before it runs. */
function DangerAction({
  title,
  text,
  action,
  confirm,
  variant,
  onConfirm,
}: {
  title: string
  text: string
  action: string
  confirm: string
  variant: 'outlined' | 'danger'
  onConfirm: () => Promise<void>
}) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    await onConfirm()
    setBusy(false)
    setAsking(false)
  }
  return (
    <div className="danger-action">
      <b>{title}</b>
      <span className="muted">{text}</span>
      {asking ? (
        <div className="danger-confirm" role="group" aria-label={title}>
          <span>{confirm}</span>
          <div className="form-actions">
            <Button variant={variant} className="btn-compact" disabled={busy} onClick={() => void run()}>
              {action}
            </Button>
            <Button variant="text" className="btn-compact" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant={variant} className="btn-compact btn-start" onClick={() => setAsking(true)}>
          {action}
        </Button>
      )}
    </div>
  )
}

/** /galleries/<id>/settings: change a gallery's rules after making it. Every change saves at once. */
export function GallerySettings({ id, onLogout }: { id: string; onLogout: () => void }) {
  const canManage = useCan('galleries.manage')
  const [page, setPage] = useState<Page | null>(null)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({})
  const [saved, setSaved] = useState('')
  // Typed values save when the field is left.
  const [albumLimit, setAlbumLimit] = useState('')
  const [expiry, setExpiry] = useState('')
  const [fullQualityLater, setFullQualityLater] = useState(false)
  // The date picker starts at today: an earlier expiry would close the link.
  const [today] = useState(() => isoDay(new Date().toISOString()))

  const show = (p: Page) => {
    setPage(p)
    setAlbumLimit(String(p.albumLimit))
    setExpiry(p.expiresAt ? isoDay(p.expiresAt) : String(p.expiryDays))
  }

  useEffect(() => {
    if (!canManage) return
    void getJSON<Page>(api(id)).then((res) => {
      if ('data' in res) show(res.data)
      else setLoadError(res.error.error)
    })
  }, [id, canManage])

  /** Sends a change and shows the page it returns. True when it worked. */
  async function send(res: Promise<Awaited<ReturnType<typeof requestJSON<Page>>>>) {
    const r = await res
    if (r.data) {
      show(r.data)
      setErrors({})
      setNotice('')
      setSaved('Saved')
      return true
    }
    setSaved('')
    if (r.error.field === 'albumLimit' || r.error.field === 'expiryDays') setErrors({ [r.error.field]: r.error.error })
    else setNotice(r.error.error)
    return false
  }

  const save = (change: Partial<Settings>) => {
    if (!page) return Promise.resolve(false)
    return send(requestJSON<Page>(`${api(id)}/settings`, { ...settingsOf(page), ...change }, 'PUT'))
  }
  const post = (action: 'pin' | 'extend' | 'close') => send(requestJSON<Page>(`${api(id)}/${action}`))

  if (!canManage) {
    return (
      <AppShell active="galleries" onLogout={onLogout}>
        <Head page={null} error="" />
        <p role="alert" className="form-notice">
          Only the studio owner and editors can change gallery settings.
        </p>
      </AppShell>
    )
  }

  const closed = page?.status === 'closed'
  const shared = !!page?.firstSharedAt

  const saveTyped = (e?: FormEvent) => {
    e?.preventDefault()
    if (!page || closed) return
    const limit = Number(albumLimit)
    const days = shared ? (expiry ? expiryDaysFor(page.firstSharedAt!, expiry) : NaN) : Number(expiry)
    if (limit === page.albumLimit && days === page.expiryDays) return
    void save({ albumLimit: limit, expiryDays: days })
  }

  const setFullQuality = async (on: boolean) => {
    if (await save({ fullQuality: on })) setFullQualityLater(on && (page?.photos ?? 0) > 0)
  }

  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <Head page={page} error={loadError} />
      {loadError && (
        <p role="alert" className="form-notice">
          {loadError}
        </p>
      )}
      {closed && (
        <p role="status" className="form-notice form-notice-info">
          {MSG_CLOSED}
        </p>
      )}
      {notice && (
        <p role="alert" className="form-notice">
          {notice}
        </p>
      )}
      <span className="visually-hidden" role="status">
        {saved}
      </span>
      {page && (
        <div className="split">
          <form className="split-main" onSubmit={saveTyped} noValidate>
            <fieldset className="settings-cards" disabled={closed}>
              <Card title="Selection">
                <div className="field-row">
                  <Field
                    label="Album limit"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={albumLimit}
                    error={errors.albumLimit}
                    onChange={(e) => setAlbumLimit(e.target.value)}
                    onBlur={() => saveTyped()}
                  />
                </div>
                <Switch
                  label="Allow “Maybe”"
                  description="Family can park photos to decide later"
                  checked={page.allowMaybe}
                  onChange={(on) => void save({ allowMaybe: on })}
                />
              </Card>

              <Card title="Link">
                <div className="field-action">
                  {shared ? (
                    <Field
                      label="Link expires on"
                      type="date"
                      min={today}
                      value={expiry}
                      error={errors.expiryDays}
                      onChange={(e) => setExpiry(e.target.value)}
                      onBlur={() => saveTyped()}
                    />
                  ) : (
                    <Field
                      label="Link works for (days)"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={expiry}
                      error={errors.expiryDays}
                      hint="Counted from when you first share the link"
                      onChange={(e) => setExpiry(e.target.value)}
                      onBlur={() => saveTyped()}
                    />
                  )}
                  <Button variant="tonal" onClick={() => void post('extend')}>
                    +7 days
                  </Button>
                </div>
                <Switch
                  label="Ask for a PIN"
                  description="Family enters a code before seeing photos"
                  checked={page.pin}
                  onChange={(on) => void save({ pin: on })}
                />
                {page.pin && (
                  <div className="field-action field-action-pin">
                    <Field label="PIN" value={page.pinCode} readOnly />
                    <Button variant="text" onClick={() => void post('pin')}>
                      New PIN
                    </Button>
                  </div>
                )}
              </Card>

              <Card title="Previews & downloads">
                <Switch
                  label="Watermark"
                  description="Studio watermark shown over every photo"
                  checked={page.watermark}
                  onChange={(on) => void save({ watermark: on })}
                />
                <a className="card-link" href="/settings/watermark">
                  Edit watermark
                </a>
                <span className="muted">
                  The watermark is drawn on screen and photos can't be long-pressed to save. It discourages screenshots and saving;
                  it can't stop someone with technical skills.
                </span>
                <Switch
                  label="Full-quality view"
                  description="Family can open a sharper 3000 px version"
                  checked={page.fullQuality}
                  onChange={(on) => void setFullQuality(on)}
                />
                {fullQualityLater && page.fullQuality && (
                  <p role="status" className="form-notice form-notice-info">
                    {MSG_FULL_QUALITY_LATER}
                  </p>
                )}
                <Switch
                  label="Allow downloads"
                  description="Family can save photos without the watermark"
                  checked={page.downloads !== 'off'}
                  onChange={(on) => void save({ downloads: on ? 'picks' : 'off' })}
                />
                {page.downloads !== 'off' && (
                  <SegmentedGroup<Downloads>
                    label="They can download"
                    options={[
                      { value: 'picks', label: 'Their picks' },
                      { value: 'all', label: 'All photos' },
                    ]}
                    value={page.downloads}
                    onChange={(v) => void save({ downloads: v })}
                  />
                )}
                <span className="muted">
                  Downloads are the sharpest size uploaded (3000 px with full quality, otherwise 1600 px). Your originals stay with
                  you.
                </span>
              </Card>
            </fieldset>
            {/* Enter in a field saves it. */}
            <button type="submit" hidden />
          </form>

          <aside className="split-side">
            <Card title="Danger zone" danger>
              {!closed && (
                <DangerAction
                  title="Close selections now"
                  text="The link stops working. Picks so far are kept."
                  action="Close selections"
                  confirm="Close selections for the family now?"
                  variant="outlined"
                  onConfirm={async () => void (await post('close'))}
                />
              )}
              <DangerAction
                title="Delete gallery"
                text="Deletes previews and selections. Originals on your computer aren't touched."
                action="Delete gallery"
                confirm={`Delete ${page.name}? This can't be undone.`}
                variant="danger"
                onConfirm={async () => {
                  const r = await requestJSON(api(id), undefined, 'DELETE')
                  if (r.error) setNotice(r.error.error)
                  else nav.go('/')
                }}
              />
            </Card>
          </aside>
        </div>
      )}
    </AppShell>
  )
}
