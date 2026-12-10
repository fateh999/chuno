import { useEffect, useState, type FormEvent } from 'react'
import { useConfig } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { StudioMark } from '../components/navigation'
import { Button, Field } from '../components/ui'
import { nav, requestJSON, type ApiError, type Role } from '../session'
import { articleFor, hoursLeft, ROLE_LABEL } from '../team'

/** What POST /api/join/check returns for a link that still works. */
interface JoinInfo {
  name: string
  email: string
  role: Role
  expiresAt: string
}

const ROLE_INTRO: Record<Role, string> = {
  owner: '',
  editor: 'you can create galleries, share client links and export selections.',
  uploader: 'you can upload photos to the studio’s galleries.',
}

/**
 * For invite and reset links that are used, expired, revoked or made up: they
 * all look the same.
 */
export function InviteInvalid({ reset }: { reset?: boolean }) {
  return (
    <main className="invalid-page">
      <span className="invalid-art" aria-hidden="true">
        <svg width="120" height="120" viewBox="0 0 100 100">
          <path d={COOKIE_PATH} fill="var(--md-surface-highest)" />
        </svg>
        <span>
          <Icon name="link" size={44} strokeWidth={1.8} />
        </span>
      </span>
      <h1>This link isn't valid anymore</h1>
      <p>
        {reset ? 'Ask your studio owner to send you a new reset link.' : 'Ask the studio to send you a new invite.'} Links work once
        and expire after 48 hours.
      </p>
      <a className="btn btn-text invalid-login" href="/login">
        {reset ? 'Back to log in' : 'Already joined? Log in'}
      </a>
    </main>
  )
}

/** The invite link's page: choose a name and password, then you're in. */
export function Join({ token }: { token: string }) {
  const { branding } = useConfig()
  const [info, setInfo] = useState<JoinInfo | null | 'invalid'>(null)
  const [values, setValues] = useState({ name: '', password: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void requestJSON<JoinInfo>('/api/join/check', { token }).then((res) => {
      if (!live) return
      if (res.data) {
        setInfo(res.data)
        setValues((v) => ({ ...v, name: res.data.name }))
      } else if (res.status === 404) setInfo('invalid')
      else setError(res.error)
    })
    return () => {
      live = false
    }
  }, [token])

  if (info === 'invalid') return <InviteInvalid />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const res = await requestJSON('/api/join', { token, ...values })
    if (!res.error) {
      nav.go('/welcome')
      return
    }
    setBusy(false)
    if (res.status === 404) setInfo('invalid')
    else setError(res.error)
  }

  const field = (name: 'name' | 'password') => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    error: error?.field === name ? error.error : undefined,
  })
  const formError = error && !error.field ? error.error : null

  return (
    <main className="auth-page">
      <div className="auth-card auth-card-wide join-card" aria-busy={!info}>
        <div className="auth-intro">
          <span className="auth-brand">
            <StudioMark size={44} />
            <span>{branding.studioName}</span>
          </span>
          <h1 className="auth-title">Join {branding.studioName}</h1>
          {info && (
            <span className="auth-lead">
              You've been invited as {articleFor(ROLE_LABEL[info.role])} <b className="join-role">{ROLE_LABEL[info.role]}</b>:{' '}
              {ROLE_INTRO[info.role]}
            </span>
          )}
        </div>
        <form className="auth-form" onSubmit={submit} noValidate>
          <Field label="Email" type="email" value={info ? info.email : ''} readOnly autoComplete="username" />
          <Field label="Your name" placeholder={info ? info.name : ''} autoComplete="name" {...field('name')} />
          <Field label="Choose a password" type="password" placeholder="At least 10 characters" autoComplete="new-password" {...field('password')} />
          {formError && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <Button type="submit" className="auth-submit" disabled={busy || !info}>
            Join studio
          </Button>
        </form>
        {info && <span className="join-expiry">This link works once and expires in {hoursLeft(info.expiresAt)}.</span>}
      </div>
    </main>
  )
}
