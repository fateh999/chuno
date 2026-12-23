import { useEffect, useState, type FormEvent } from 'react'
import { Button, Card, Chip, Field, Switch } from '../components/ui'
import { useFeature, useReloadConfig } from '../config'
import { can, getJSON, nav, postJSON, useSession, type ApiError, type Session } from '../session'
import { timeAgo } from '../time'

/** One signed-in browser, from GET /api/account/devices. */
interface Device {
  id: string
  label: string
  city?: string
  lastSeen: string
  current: boolean
}

/** Sends a logged-out device to Login; other errors are returned. */
function unlessLoggedOut(err: ApiError | null): ApiError | null {
  if (err?.status === 401) {
    nav.go('/login')
    return null
  }
  return err
}

/**
 * A form posting JSON to path: its values, error, and whether it just saved.
 * With clear, the fields empty again after saving.
 */
function useForm<T extends Record<string, string>>(path: string, initial: T, onDone?: () => void, clear = false) {
  const [values, setValues] = useState(initial)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setDone(false)
    const err = unlessLoggedOut(await postJSON(path, values))
    setBusy(false)
    if (err) {
      setError(err)
      return
    }
    setDone(true)
    if (clear) setValues(initial)
    onDone?.()
  }
  const field = (name: keyof T & string) => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    error: error?.field === name ? error.error : undefined,
  })
  const formError = error && !error.field ? error.error : null
  return { submit, field, formError, busy, done }
}

function FormMessage({ error, done }: { error: string | null; done: string | null }) {
  if (error) {
    return (
      <p role="alert" className="form-error">
        {error}
      </p>
    )
  }
  if (!done) return null
  return (
    <p role="status" className="form-done">
      {done}
    </p>
  )
}

function Profile({ user }: { user: NonNullable<Session['user']> }) {
  const form = useForm('/api/account/profile', { name: user.name, email: user.email }, useReloadConfig())
  return (
    <Card title="Profile">
      <form className="card-form" onSubmit={form.submit} noValidate>
        <div className="field-row">
          <Field label="Name" autoComplete="name" {...form.field('name')} />
          <Field label="Email" type="email" autoComplete="email" {...form.field('email')} />
        </div>
        <FormMessage error={form.formError} done={form.done ? 'Saved.' : null} />
        <Button type="submit" variant="tonal" small disabled={form.busy}>
          Save
        </Button>
      </form>
    </Card>
  )
}

function ChangePassword({ onChanged }: { onChanged: () => void }) {
  const form = useForm('/api/account/password', { currentPassword: '', newPassword: '' }, onChanged, true)
  return (
    <Card title="Change password">
      <form className="card-form" onSubmit={form.submit} noValidate>
        <div className="field-row">
          <Field label="Current password" type="password" autoComplete="current-password" {...form.field('currentPassword')} />
          <Field
            label="New password"
            type="password"
            placeholder="At least 10 characters"
            autoComplete="new-password"
            {...form.field('newPassword')}
          />
        </div>
        <FormMessage
          error={form.formError}
          done={form.done ? 'Password updated. Your other devices are logged out.' : null}
        />
        <Button type="submit" className="btn-medium" disabled={form.busy}>
          Update password
        </Button>
      </form>
    </Card>
  )
}

function Devices({ devices, error, onChange }: { devices: Device[] | null; error: string | null; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const run = async (path: string) => {
    setBusy(true)
    setActionError(null)
    const err = unlessLoggedOut(await postJSON(path))
    setBusy(false)
    if (err) setActionError(err.error)
    onChange()
  }

  const others = devices?.filter((d) => !d.current).length ?? 0
  return (
    <Card title="Devices">
      {devices && (
        <ul className="device-list">
          {devices.map((d) => (
            <li key={d.id} className="device-row">
              <span className="device-text">
                <b>{d.label}</b>
                <span className="muted">{[d.city, timeAgo(d.lastSeen)].filter(Boolean).join(' · ')}</span>
              </span>
              {d.current ? (
                <Chip tone="secondary">This device</Chip>
              ) : (
                <Button
                  variant="outlined"
                  className="btn-compact"
                  aria-label={`Log out ${d.label}`}
                  disabled={busy}
                  onClick={() => run(`/api/account/devices/${d.id}/logout`)}
                >
                  Log out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {(error || actionError) && (
        <p role="alert" className="form-error">
          {error || actionError}
        </p>
      )}
      {others > 0 && (
        <Button
          variant="outlined"
          small
          className="btn-start"
          disabled={busy}
          onClick={() => run('/api/account/devices/logout-others')}
        >
          Log out of all other devices
        </Button>
      )}
    </Card>
  )
}

/** Each kind of email the server can send, as the Account page lists it. */
const NOTIFICATIONS: Record<string, { label: string; description: string }> = {
  selection_sent: { label: 'A family sends their picks', description: 'How many they picked, with a link to the gallery.' },
}

interface NotificationSetting {
  kind: string
  on: boolean
}

/**
 * Email notifications: a switch for each kind this person's role gets. The
 * install's email settings are on the server, never here.
 */
function Notifications({ email }: { email: string }) {
  const emailOn = useFeature('email')
  const owner = can(useSession(), 'email.manage')
  const [settings, setSettings] = useState<NotificationSetting[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!emailOn) return
    let live = true
    void getJSON<{ notifications: NotificationSetting[] }>('/api/account/notifications').then((res) => {
      if (!live) return
      if ('data' in res) setSettings(res.data.notifications)
      else if (unlessLoggedOut(res.error)) setError(res.error.error)
    })
    return () => {
      live = false
    }
  }, [emailOn])

  const change = async (kind: string, on: boolean) => {
    const flip = (to: boolean) => setSettings((s) => s && s.map((n) => (n.kind === kind ? { ...n, on: to } : n)))
    flip(on)
    setError(null)
    const err = unlessLoggedOut(await postJSON('/api/account/notifications', { kind, on }))
    if (err) {
      flip(!on)
      setError(err.error)
    }
  }

  return (
    <Card title="Email notifications">
      {!emailOn ? (
        <p className="muted">
          {owner ? (
            <>
              Email is off. Set it up in <a href="/settings/email">Settings → Email</a>.
            </>
          ) : (
            'Email is off. The studio owner can set it up.'
          )}
        </p>
      ) : (
        <>
          <p className="muted">Sent to {email}.</p>
          {settings
            ?.filter((n) => NOTIFICATIONS[n.kind])
            .map((n) => (
              <Switch
                key={n.kind}
                label={NOTIFICATIONS[n.kind].label}
                description={NOTIFICATIONS[n.kind].description}
                checked={n.on}
                onChange={(on) => void change(n.kind, on)}
              />
            ))}
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </Card>
  )
}

/** Settings → Account: profile, password, email notifications and signed-in devices. */
export function Account({ user }: { user: NonNullable<Session['user']> }) {
  const session = useSession()
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Bumped to load the device list again.
  const [version, setVersion] = useState(0)
  const load = () => setVersion((v) => v + 1)

  useEffect(() => {
    let live = true
    void getJSON<{ devices: Device[] }>('/api/account/devices').then((res) => {
      if (!live) return
      if ('data' in res) {
        setDevices(res.data.devices)
        setError(null)
      } else if (unlessLoggedOut(res.error)) {
        setError(res.error.error)
      }
    })
    return () => {
      live = false
    }
  }, [version])

  return (
    <div className="split">
      <div className="split-main">
        <Profile user={user} />
        <ChangePassword onChanged={load} />
      </div>
      <aside className="split-side">
        <Devices devices={devices} error={error} onChange={load} />
        {can(session, 'galleries.manage') && <Notifications email={user.email} />}
      </aside>
    </div>
  )
}
