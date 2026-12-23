import { useEffect, useState, type FormEvent } from 'react'
import { Button, Card, Field } from '../components/ui'
import { useReloadConfig } from '../config'
import { getJSON, nav, requestJSON, type ApiError } from '../session'

/** GET /api/email: the email service, never its key. */
interface EmailStatus {
  /** 'server': the server settings set it. 'app': this page did. '': off. */
  source: '' | 'server' | 'app'
  editable: boolean
  from?: string
  api: string
  keyHint?: string
  /** The install's secret key changed since the key was saved. */
  unreadable?: boolean
}

const RESEND_API = 'https://api.resend.com'

/** Settings → Email (owner only): the email service notifications go out through. */
export function EmailSettings() {
  const reloadConfig = useReloadConfig()
  const [status, setStatus] = useState<EmailStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [api, setApi] = useState(RESEND_API)
  const [error, setError] = useState<ApiError | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const show = (st: EmailStatus) => {
    setStatus(st)
    setFrom(st.from ?? '')
    setApi(st.api || RESEND_API)
    setApiKey('')
  }

  useEffect(() => {
    let live = true
    void getJSON<EmailStatus>('/api/email').then((res) => {
      if (!live) return
      if ('data' in res) show(res.data)
      else if (res.error.status === 401) nav.go('/login')
      else setLoadError(res.error.error)
    })
    return () => {
      live = false
    }
  }, [])

  /** Runs one call, then shows its message. */
  const run = async <T,>(call: () => ReturnType<typeof requestJSON<T>>, after: (data: T) => string) => {
    setBusy(true)
    setError(null)
    setDone(null)
    const res = await call()
    setBusy(false)
    if (res.error) {
      if (res.status === 401) nav.go('/login')
      setError(res.error)
      return
    }
    setDone(after(res.data))
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    void run(
      () => requestJSON<EmailStatus>('/api/email', { from, apiKey, api }),
      (st) => {
        show(st)
        reloadConfig()
        return 'Saved. Send a test email to check it works.'
      },
    )
  }
  const test = () => void run(() => requestJSON<{ sentTo: string }>('/api/email/test'), (r) => `Test email sent to ${r.sentTo}.`)
  const turnOff = () =>
    void run(
      () => requestJSON<EmailStatus>('/api/email', undefined, 'DELETE'),
      (st) => {
        show(st)
        reloadConfig()
        return 'Email is off.'
      },
    )

  const message = (
    <>
      {error && !error.field && (
        <p role="alert" className="form-error">
          {error.error}
        </p>
      )}
      {done && (
        <p role="status" className="form-done">
          {done}
        </p>
      )}
    </>
  )

  if (loadError) {
    return (
      <p role="alert" className="form-error">
        {loadError}
      </p>
    )
  }
  if (!status) return null

  if (!status.editable) {
    return (
      <div className="split">
        <div className="split-main">
          <Card title="Email">
            {status.source === 'server' ? (
              <>
                <p className="muted">Email is set up for this install. Notifications come from {status.from}.</p>
                {message}
                <Button variant="tonal" small className="btn-start" disabled={busy} onClick={test}>
                  Send test email
                </Button>
              </>
            ) : (
              <p className="muted">Email is off on this install. Whoever runs it can turn it on in the server settings.</p>
            )}
          </Card>
        </div>
      </div>
    )
  }

  const saved = status.source === 'app'
  const keyHint = status.unreadable
    ? "The saved key can't be read any more. Paste it again."
    : saved && status.keyHint
      ? `Saved key ends in ${status.keyHint}. Leave empty to keep it.`
      : 'In Resend: API Keys → Create, with Sending access.'
  const field = (name: string) => (error?.field === name ? error.error : undefined)
  return (
    <div className="split">
      <div className="split-main">
        <Card title={saved ? 'Email is on' : 'Set up email'}>
          <p className="muted">
            Notifications, like when a family sends their picks, go out through{' '}
            <a href="https://resend.com" target="_blank" rel="noopener">
              Resend
            </a>
            , an email service with a free plan. Add your domain there first.
          </p>
          <form className="card-form" onSubmit={save} noValidate>
            <Field
              label="Send from"
              placeholder="Marigold Studio <photos@marigoldstudio.in>"
              hint="An address on the domain you added in Resend."
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              error={field('from')}
            />
            <Field
              label="API key"
              type="password"
              autoComplete="off"
              placeholder={saved ? '••••••••' : 're_…'}
              hint={keyHint}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              error={field('apiKey')}
            />
            <Field
              label="Service address"
              hint="Leave as it is, unless you use another service with Resend's API."
              value={api}
              onChange={(e) => setApi(e.target.value)}
              error={field('api')}
            />
            {message}
            <div className="form-actions">
              <Button type="submit" className="btn-medium" disabled={busy}>
                Save
              </Button>
              {saved && (
                <Button variant="tonal" small disabled={busy} onClick={test}>
                  Send test email
                </Button>
              )}
              {saved && (
                <Button variant="outlined" small disabled={busy} onClick={turnOff}>
                  Turn off email
                </Button>
              )}
            </div>
          </form>
        </Card>
      </div>
      <aside className="split-side">
        <Card title="Who gets which emails">
          <p className="muted">Each person picks their own emails in Settings → Account. They go to the address on their profile.</p>
        </Card>
      </aside>
    </div>
  )
}
