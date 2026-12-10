import { useState, type FormEvent } from 'react'
import { useConfig } from '../config'
import { StudioMark } from '../components/navigation'
import { Button, Field } from '../components/ui'
import { nav, postJSON, type ApiError } from '../session'

type Step = 'start' | 'code' | 'password'

/**
 * Owner recovery: print a new setup code to the server logs, enter it, then
 * choose a new password. The code is checked before the password step, and
 * used up by the last one.
 */
export function Recover() {
  const { branding } = useConfig()
  const [step, setStep] = useState<Step>('start')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  const send = async (path: string, body: unknown) => {
    setBusy(true)
    setError(null)
    const err = await postJSON(path, body)
    setBusy(false)
    if (err) setError(err)
    // A code that stopped working while the password was typed: enter it again.
    if (err?.field === 'code') setStep('code')
    return !err
  }

  const requestCode = async () => {
    if (await send('/api/recover/request', {})) {
      setCode('')
      setStep('code')
    }
  }
  const checkCode = async (e: FormEvent) => {
    e.preventDefault()
    if (await send('/api/recover/check', { code })) setStep('password')
  }
  const finish = async (e: FormEvent) => {
    e.preventDefault()
    if (await send('/api/recover', { code, password })) nav.go('/')
  }

  const fieldError = (name: string) => (error?.field === name ? error.error : undefined)
  const formError = error && !error.field ? error.error : null
  const alert = formError && (
    <p role="alert" className="form-error">
      {formError}
    </p>
  )

  return (
    <main className="auth-page">
      <div className="auth-card">
        <span className="auth-brand">
          <StudioMark size={44} />
          <span>{branding.studioName}</span>
        </span>
        {step === 'start' && (
          <>
            <div className="auth-intro">
              <h1 className="auth-title">Recover the owner account</h1>
              <span className="auth-lead">
                We'll print a new setup code in the server logs. Only someone who can read the logs can use it.
              </span>
            </div>
            {alert}
            <Button className="auth-submit" disabled={busy} onClick={requestCode}>
              Print a new setup code
            </Button>
            <button type="button" className="auth-link" onClick={() => setStep('code')}>
              I already have a new code
            </button>
          </>
        )}
        {step === 'code' && (
          <>
            <div className="auth-intro">
              <h1 className="auth-title">Enter the setup code</h1>
              <span className="auth-lead">
                A new setup code is in the server logs. It works once, for 15 minutes.
              </span>
            </div>
            <form className="auth-form" onSubmit={checkCode} noValidate>
              <Field
                label="Setup code"
                placeholder="From the server logs"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                error={fieldError('code')}
              />
              {alert}
              <Button type="submit" className="auth-submit" disabled={busy}>
                Continue
              </Button>
            </form>
            <button type="button" className="auth-link" disabled={busy} onClick={requestCode}>
              Print another code
            </button>
          </>
        )}
        {step === 'password' && (
          <>
            <div className="auth-intro">
              <h1 className="auth-title">Choose a new password</h1>
              <span className="auth-lead">Every device logged in as the owner will be logged out.</span>
            </div>
            <form className="auth-form" onSubmit={finish} noValidate>
              <Field
                label="New password"
                type="password"
                placeholder="At least 10 characters"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                error={fieldError('password')}
              />
              {alert}
              <Button type="submit" className="auth-submit" disabled={busy}>
                Set password and log in
              </Button>
            </form>
          </>
        )}
        <a className="auth-link" href="/login">
          Back to log in
        </a>
      </div>
    </main>
  )
}
