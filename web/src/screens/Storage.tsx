import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { Button, Card, Chip, Field } from '../components/ui'
import { useConfig, useFeature } from '../config'
import { getJSON, nav, requestJSON, type ApiError } from '../session'
import { BackupsCard } from './Backups'
import { gigabytes, shortDateTime, type Provider, type StorageStatus, type StorageTest } from '../storage'

type Connection = NonNullable<StorageStatus['connection']>

const PROVIDERS: { value: Provider; label: string; placeholder: string }[] = [
  { value: 'r2', label: 'Cloudflare R2', placeholder: 'https://<account>.r2.cloudflarestorage.com' },
  { value: 's3', label: 'Amazon S3', placeholder: 'https://s3.<region>.amazonaws.com' },
  { value: 'other', label: 'Other S3', placeholder: 'https://s3.example.com' },
]

const providerLabel = (p?: Provider) => PROVIDERS.find((x) => x.value === p)?.label ?? 'Your bucket'

/** What each failure means, for the "Can't connect" card. */
const FAILURES: Record<string, [title: string, detail: string]> = {
  access_denied: ['Access denied', 'The access key may have been deleted or lost permission.'],
  no_bucket: ['Bucket not found', 'The bucket may have been deleted or renamed.'],
  unreachable: ["Can't reach the bucket", "The storage address isn't answering."],
  public: ['The bucket is public', 'Anyone can open its photos. Make it private again.'],
  keys_unreadable: ["Keys can't be read", 'The install’s secret key changed. Enter the access keys again.'],
  error: ['Connection failed', "The bucket didn't answer as expected."],
}

/** Tests the connection again when the card's last test is older than this. */
const STALE_MS = 10 * 60_000

/** "studio-name-photos", as a bucket name example. */
function bucketExample(studio: string): string {
  const slug = studio
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 40)
  return `${slug || 'studio'}-photos`
}

function TestChips({ test }: { test: StorageTest }) {
  const steps: [string, boolean][] = [
    ['Write', test.write],
    ['Read', test.read],
    ['Delete', test.delete],
  ]
  return (
    <span className="storage-steps" aria-label="Connection test">
      {steps.map(([label, ok]) => (
        <Chip key={label} tone={ok ? 'success' : 'error'}>
          {label} {ok ? '✓' : '✗'}
        </Chip>
      ))}
    </span>
  )
}

function Usage({ status }: { status: StorageStatus }) {
  const { bytes, photos, galleries } = status.usage
  return (
    <>
      <div className="storage-usage">
        <div>
          <b>{gigabytes(bytes)}</b>
          <span>used</span>
        </div>
        <div>
          <b>{photos.toLocaleString('en')}</b>
          <span>
            photos · {galleries} {galleries === 1 ? 'gallery' : 'galleries'}
          </span>
        </div>
      </div>
      <span className="muted">
        {status.limitGB ? `Limit: ${status.limitGB} GB.` : 'No limit.'}
        {status.editable && ' Your storage provider bills you directly.'}
      </span>
    </>
  )
}

function CardHead({ chip }: { chip: ReactNode }) {
  return (
    <div className="card-head">
      <h2>Current storage</h2>
      {chip}
    </div>
  )
}

/** The "Current storage" card in each of its states. */
function CurrentStorage({
  status,
  testing,
  justTested,
  onTest,
  onConnect,
  onUpdateKeys,
}: {
  status: StorageStatus
  testing: boolean
  /** Show the step results beside the button: a test ran on this visit. */
  justTested: boolean
  onTest: () => void
  onConnect: () => void
  onUpdateKeys: (c: Connection) => void
}) {
  const c = status.connection
  if (!c) {
    return (
      <Card>
        <CardHead chip={<Chip tone="neutral">Not connected</Chip>} />
        <div className="storage-empty">
          <span className="storage-empty-art">
            <svg aria-hidden="true" width="64" height="64" viewBox="0 0 100 100">
              <path d={COOKIE_PATH} fill="var(--md-primary-container)" />
            </svg>
            <span>
              <Icon name="upload" size={26} />
            </span>
          </span>
          <span className="storage-empty-text">
            <b>Connect a bucket to start uploading</b>
            <span>Any S3-compatible bucket works. It stays private.</span>
          </span>
        </div>
        {status.editable && (
          <div className="storage-actions">
            <Button className="btn-medium" onClick={onConnect}>
              Connect storage
            </Button>
          </div>
        )}
      </Card>
    )
  }

  const install = c.source === 'install'
  const where = install ? (
    <>
      Your bucket <span className="muted-inline">· {status.editable ? 'set up during install' : 'set up for you'}</span>
    </>
  ) : (
    <>
      {providerLabel(c.provider)}{' '}
      <span className="muted-inline">
        · {c.bucket}
        {c.failure ? '' : ' · private'}
      </span>
    </>
  )

  if (c.failure) {
    const [title, detail] = FAILURES[c.failure] ?? FAILURES.error
    return (
      <Card>
        <CardHead chip={<Chip tone="error">Can't connect</Chip>} />
        <span className="storage-where">{where}</span>
        <div className="storage-error" role="alert">
          <b>{title}</b>
          {c.failingSince && ` since ${shortDateTime(c.failingSince)}`}. {detail} Uploads are paused; client links still
          show photos already cached.
        </div>
        {c.test && <TestChips test={c.test} />}
        <div className="storage-actions">
          {!install && status.editable && (
            <Button small onClick={() => onUpdateKeys(c)}>
              Update keys
            </Button>
          )}
          <Button variant="tonal" small disabled={testing} onClick={onTest}>
            {testing ? 'Testing…' : 'Test again'}
          </Button>
        </div>
      </Card>
    )
  }

  return (
    <Card>
      <CardHead chip={<Chip tone="success">Connected</Chip>} />
      <span className="storage-where">{where}</span>
      <Usage status={status} />
      <div className="storage-actions">
        <Button variant="tonal" small disabled={testing} onClick={onTest}>
          {testing ? 'Testing…' : 'Test connection'}
        </Button>
        {!install && status.editable && (
          <Button variant="outlined" small onClick={onConnect}>
            Change bucket
          </Button>
        )}
        {justTested && c.test && <TestChips test={c.test} />}
      </div>
    </Card>
  )
}

interface FormValues {
  provider: Provider
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

const EMPTY: FormValues = { provider: 'r2', endpoint: '', bucket: '', accessKeyId: '', secretAccessKey: '' }

/** "Use your own storage": test a bucket, and save it if the test passes. */
function OwnStorageForm({
  values,
  setValues,
  onSaved,
  formRef,
}: {
  values: FormValues
  setValues: (fn: (v: FormValues) => FormValues) => void
  onSaved: (s: StorageStatus) => void
  formRef: RefObject<HTMLFormElement | null>
}) {
  const { branding } = useConfig()
  const [error, setError] = useState<ApiError | null>(null)
  const [test, setTest] = useState<StorageTest | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setTest(null)
    setDone(false)
    const res = await requestJSON<StorageStatus>('/api/storage', values)
    setBusy(false)
    if (res.error) {
      if (res.status === 401) return nav.go('/login')
      setError(res.error)
      // A failed test sends each step's result.
      const failed = res.error.details as { test?: StorageTest } | undefined
      if (failed?.test) setTest(failed.test)
      return
    }
    setDone(true)
    setValues(() => EMPTY)
    onSaved(res.data)
  }
  const field = (name: keyof Omit<FormValues, 'provider'>) => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    error: error?.field === name ? error.error : undefined,
  })
  const provider = PROVIDERS.find((p) => p.value === values.provider)!
  return (
    <Card title="Use your own storage">
      <form ref={formRef} className="card-form" onSubmit={submit} noValidate>
        <span className="storage-intro">
          Any S3-compatible bucket. Cloudflare R2 is recommended: no download fees. Amazon S3 charges each time a family
          views a photo.
        </span>
        <div role="radiogroup" aria-label="Provider" className="segmented segmented-fill storage-providers">
          {PROVIDERS.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              className="segment"
              aria-checked={p.value === values.provider}
              onClick={() => setValues((v) => ({ ...v, provider: p.value }))}
            >
              {p.label}
            </button>
          ))}
        </div>
        <Field label="Endpoint" type="url" placeholder={provider.placeholder} autoComplete="off" spellCheck={false} {...field('endpoint')} />
        <Field label="Bucket" placeholder={bucketExample(branding.studioName)} autoComplete="off" spellCheck={false} {...field('bucket')} />
        <span className="muted">Keep the bucket private. Chuno Photos opens photos with short-lived signed links.</span>
        <div className="field-row">
          <Field label="Access key ID" autoComplete="off" spellCheck={false} {...field('accessKeyId')} />
          <Field label="Secret access key" type="password" autoComplete="new-password" {...field('secretAccessKey')} />
        </div>
        {error && !error.field && (
          <p role="alert" className="form-error">
            {error.error}
          </p>
        )}
        {test && <TestChips test={test} />}
        {done && (
          <p role="status" className="form-done">
            Connected. New galleries use this bucket.
          </p>
        )}
        <div className="storage-save">
          <Button type="submit" className="btn-save" disabled={busy}>
            {busy ? 'Testing…' : 'Test & save'}
          </Button>
          <span className="muted">Keys are encrypted and never shown again.</span>
        </div>
      </form>
    </Card>
  )
}

/** Settings → Storage. Owner only; with STORAGE_SETTINGS_EDITABLE=false it shows usage and backups, but no bucket form. */
export function Storage() {
  const [status, setStatus] = useState<StorageStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [justTested, setJustTested] = useState(false)
  const [testError, setTestError] = useState<string | null>(null)
  const [values, setValues] = useState<FormValues>(EMPTY)
  const formRef = useRef<HTMLFormElement>(null)
  const backups = useFeature('backups')

  const runTest = async () => {
    setTesting(true)
    setTestError(null)
    const res = await requestJSON<StorageStatus>('/api/storage/test')
    setTesting(false)
    if (res.error) {
      if (res.status === 401) return nav.go('/login')
      setTestError(res.error.error)
      return
    }
    setStatus(res.data)
    setJustTested(true)
  }

  useEffect(() => {
    let live = true
    void getJSON<StorageStatus>('/api/storage').then((res) => {
      if (!live) return
      if ('error' in res) {
        if (res.error.status === 401) return nav.go('/login')
        setLoadError(res.error.error)
        return
      }
      setStatus(res.data)
      // Check a connection that hasn't been tested lately, so the card is current.
      const c = res.data.connection
      if (c && (!c.testedAt || Date.now() - Date.parse(c.testedAt) > STALE_MS)) void runTest()
    })
    return () => {
      live = false
    }
  }, [])

  const focusForm = () => {
    const form = formRef.current
    form?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    form?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true })
  }
  const updateKeys = (c: Connection) => {
    setValues(() => ({ ...EMPTY, provider: c.provider ?? 'other', endpoint: c.endpoint ?? '', bucket: c.bucket ?? '' }))
    const form = formRef.current
    form?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    form?.querySelector<HTMLInputElement>('input[name="accessKeyId"]')?.focus({ preventScroll: true })
  }

  if (loadError) {
    return (
      <p role="alert" className="form-error">
        {loadError}
      </p>
    )
  }
  if (!status) return null
  return (
    <div className="split">
      <div className="split-main">
        <CurrentStorage
          status={status}
          testing={testing}
          justTested={justTested}
          onTest={runTest}
          onConnect={focusForm}
          onUpdateKeys={updateKeys}
        />
        {testError && (
          <p role="alert" className="form-error">
            {testError}
          </p>
        )}
        {status.editable && (
          <OwnStorageForm
            values={values}
            setValues={setValues}
            formRef={formRef}
            onSaved={(s) => {
              setStatus(s)
              setJustTested(true)
            }}
          />
        )}
      </div>
      <aside className="split-side">
        <Card title="How it works" tight>
          <span className="storage-how">Only resized previews are stored. Your originals stay on your computer.</span>
          {status.editable && (
            <span className="storage-how">New galleries use the new storage. Old galleries keep working where they are.</span>
          )}
          <span className="storage-how">
            Photos are deleted 7 days after the family submits, or 14 days after the link expires. Selections and exports
            are kept.
          </span>
        </Card>
        {backups && <BackupsCard />}
      </aside>
    </div>
  )
}
