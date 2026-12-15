import { useEffect, useState, type FormEvent } from 'react'
import { useConfig } from '../config'
import { Button, Field } from '../components/ui'
import { nav, requestJSON, type ApiError } from '../session'
import { InviteInvalid } from './Join'

/** What POST /api/reset/check returns for a link that still works. */
interface ResetInfo {
  name: string
  email: string
  expiresAt: string
}

const MISMATCH: ApiError = { error: "The passwords don't match.", field: 'repeat' }

/** A team member's reset link: choose a new password, then you're in. */
export function Reset({ token }: { token: string }) {
  const { branding } = useConfig()
  const [info, setInfo] = useState<ResetInfo | null | 'invalid'>(null)
  const [values, setValues] = useState({ password: '', repeat: '' })
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void requestJSON<ResetInfo>('/api/reset/check', { token }).then((res) => {
      if (!live) return
      if (res.data) setInfo(res.data)
      else if (res.status === 404) setInfo('invalid')
      else setError(res.error)
    })
    return () => {
      live = false
    }
  }, [token])

  if (info === 'invalid') return <InviteInvalid reset />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (values.password !== values.repeat) {
      setError(MISMATCH)
      return
    }
    setBusy(true)
    setError(null)
    const res = await requestJSON('/api/reset', { token, password: values.password })
    if (!res.error) {
      nav.go('/password-saved')
      return
    }
    setBusy(false)
    if (res.status === 404) setInfo('invalid')
    else setError(res.error)
  }

  const field = (name: 'password' | 'repeat') => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    error: error?.field === name ? error.error : undefined,
  })
  const formError = error && !error.field ? error.error : null

  return (
    <main className="auth-page">
      <div className="auth-card auth-card-wide join-card reset-card" aria-busy={!info}>
        <div className="auth-intro">
          <span className="auth-wordmark">Chuno Photos</span>
          <h1 className="auth-title">Set a new password</h1>
          <span className="auth-lead">
            {branding.studioName} sent you this reset link. You'll be logged out on your other devices.
          </span>
        </div>
        <form className="auth-form reset-form" onSubmit={submit} noValidate>
          <Field label="Email" type="email" value={info ? info.email : ''} readOnly autoComplete="username" />
          <Field label="New password" type="password" placeholder="At least 10 characters" autoComplete="new-password" {...field('password')} />
          <Field label="Repeat password" type="password" autoComplete="new-password" {...field('repeat')} />
          {formError && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <Button type="submit" className="auth-submit" disabled={busy || !info}>
            Save and log in
          </Button>
        </form>
      </div>
    </main>
  )
}
