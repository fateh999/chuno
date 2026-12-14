import { useEffect, useState, type FormEvent } from 'react'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button, Card, Field, SegmentedGroup, Switch } from '../components/ui'
import { useFeature } from '../config'
import {
  checkGallery,
  EVENT_TYPES,
  type EventType,
  type FormErrors,
  type GalleriesResponse,
  type Gallery,
  type NewGalleryRequest,
} from '../galleries'
import { getJSON, nav, requestJSON, useCan } from '../session'

const FIELDS: (keyof FormErrors)[] = ['name', 'eventDate', 'albumLimit', 'expiryDays']

type Expiry = '7' | '15' | '30' | 'custom'

const EXPIRY: { value: Expiry; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '15', label: '15 days' },
  { value: '30', label: '30 days' },
  { value: 'custom', label: 'Custom' },
]

const NEXT_STEPS: [fill: string, text: string, ink: string][] = [
  ['var(--md-primary-container)', 'Drop the event folder. Each subfolder becomes a function.', 'var(--md-on-primary-container)'],
  ['var(--md-secondary-container)', 'Copy the gallery link. One link for the whole family.', 'var(--md-on-secondary-container)'],
  ['var(--md-tertiary-container)', 'Send links on WhatsApp and watch picks come in.', 'var(--md-on-tertiary-container)'],
]

function WhatHappensNext() {
  return (
    <Card title="What happens next" tight>
      <ol className="next-steps">
        {NEXT_STEPS.map(([fill, text, ink], i) => (
          <li key={text}>
            <span className="next-step-badge" style={{ color: ink }}>
              <svg aria-hidden="true" width="32" height="32" viewBox="0 0 100 100">
                <path d={COOKIE_PATH} fill={fill} />
              </svg>
              <span>{i + 1}</span>
            </span>
            {text}
          </li>
        ))}
      </ol>
    </Card>
  )
}

/** The page heading with the "All galleries" link above it. */
export function GalleryHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="page-head">
      <a className="page-back" href="/">
        <Icon name="back" size={18} />
        All galleries
      </a>
      <h1 className="page-title page-title-44">{title}</h1>
      {sub && <span className="page-sub">{sub}</span>}
    </div>
  )
}

/** Today as YYYY-MM-DD, in local time. */
function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** /galleries/new: make a draft gallery, then go and add its photos. */
export function NewGallery({ onLogout }: { onLogout: () => void }) {
  const [name, setName] = useState('')
  const [eventType, setEventType] = useState<EventType>('wedding')
  const [eventDate, setEventDate] = useState(today)
  const [albumLimit, setAlbumLimit] = useState('300')
  const [expiry, setExpiry] = useState<Expiry>('15')
  const [customDays, setCustomDays] = useState('')
  const [maxDays, setMaxDays] = useState(365)
  const [pin, setPin] = useState(false)
  const [watermark, setWatermark] = useState(true)
  const [fullQuality, setFullQuality] = useState(false)
  const [downloads, setDownloads] = useState(false)
  const [errors, setErrors] = useState<FormErrors>({})
  const [formError, setFormError] = useState('')
  const [blocked, setBlocked] = useState<Pick<GalleriesResponse, 'blocked' | 'storageConnected'> | null>(null)
  const [busy, setBusy] = useState(false)
  const canStorage = useCan('storage.manage')
  const storageEditable = useFeature('storageSettingsEditable')

  // Say up front when a gallery can't be made (no storage, or the limit), and offer only expiries the server takes.
  useEffect(() => {
    let live = true
    void getJSON<GalleriesResponse>('/api/galleries').then((res) => {
      if (!live || !('data' in res)) return
      if (res.data.blocked) setBlocked(res.data)
      const max = res.data.maxExpiryDays
      setMaxDays(max)
      setExpiry((e) => (e === 'custom' || Number(e) <= max ? e : max >= 7 ? '7' : 'custom'))
    })
    return () => {
      live = false
    }
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const custom = expiry === 'custom'
    const found = checkGallery({ name, eventDate, albumLimit, customDays, custom, maxDays })
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length) return
    const body: NewGalleryRequest = {
      name: name.trim(),
      eventType,
      eventDate,
      albumLimit: Number(albumLimit),
      expiryDays: Number(custom ? customDays : expiry),
      pin,
      watermark,
      fullQuality,
      // The form's switch lets the family save their picks; Gallery settings can widen it to all photos.
      downloads: downloads ? 'picks' : 'off',
    }
    setBusy(true)
    const res = await requestJSON<Gallery>('/api/galleries', body)
    setBusy(false)
    if (res.data) {
      nav.go(`/galleries/${res.data.id}/upload`)
      return
    }
    const { error, field } = res.error
    if (res.status === 401) nav.go('/login')
    else if (res.status === 409) setBlocked({ blocked: error, storageConnected: blocked?.storageConnected ?? true })
    else if (FIELDS.includes(field as keyof FormErrors)) setErrors({ [field as keyof FormErrors]: error })
    else setFormError(error)
  }

  const err = (field: keyof FormErrors) => errors[field]
  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <GalleryHead title="New gallery" />
      <div className="split">
        <div className="split-main">
          <Card>
            <form className="card-form gallery-form" onSubmit={submit} noValidate>
              {blocked?.blocked && (
                <div role="alert" className="form-notice">
                  <span>{blocked.blocked}</span>
                  {!blocked.storageConnected && canStorage && storageEditable && <a href="/settings/storage">Connect storage</a>}
                </div>
              )}
              <Field
                label="Couple or gallery name"
                placeholder="Meher & Ishaan"
                value={name}
                onChange={(e) => setName(e.target.value)}
                error={err('name')}
                maxLength={200}
                autoComplete="off"
              />
              <div className="event-types">
                <SegmentedGroup label="Event" options={EVENT_TYPES} value={eventType} onChange={setEventType} />
              </div>
              <div className="field-row">
                <Field
                  label="Event date"
                  type="date"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  error={err('eventDate')}
                />
                <Field
                  label="Album limit"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={10000}
                  value={albumLimit}
                  onChange={(e) => setAlbumLimit(e.target.value)}
                  hint="How many photos the family can pick"
                  error={err('albumLimit')}
                />
              </div>
              <SegmentedGroup
                label="Link expires after"
                options={EXPIRY.filter((e) => e.value === 'custom' || Number(e.value) <= maxDays)}
                value={expiry}
                onChange={setExpiry}
                hint="Counted from when you first share a link"
              />
              {expiry === 'custom' && (
                <div className="field-row">
                  <Field
                    label="Days"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={maxDays}
                    value={customDays}
                    onChange={(e) => setCustomDays(e.target.value)}
                    hint={`From 1 to ${maxDays} days`}
                    error={err('expiryDays')}
                  />
                </div>
              )}
              <Switch label="Ask for a PIN" description="Family enters a 4-digit code before seeing photos" checked={pin} onChange={setPin} />
              <Switch label="Watermark" description="Studio watermark shown over every photo" checked={watermark} onChange={setWatermark} />
              <Switch
                label="Full-quality view"
                description="Also uploads a sharper 3000 px copy. Takes about 4x longer."
                checked={fullQuality}
                onChange={setFullQuality}
              />
              <Switch
                label="Allow downloads"
                description="Family can save their picks without the watermark"
                checked={downloads}
                onChange={setDownloads}
              />
              {formError && (
                <p role="alert" className="form-error">
                  {formError}
                </p>
              )}
              <div className="form-actions">
                <Button type="submit" disabled={busy || !!blocked?.blocked}>
                  Create &amp; add photos
                </Button>
                <Button variant="text" href="/">
                  Cancel
                </Button>
              </div>
            </form>
          </Card>
        </div>
        <aside className="split-side">
          <WhatHappensNext />
        </aside>
      </div>
    </AppShell>
  )
}
