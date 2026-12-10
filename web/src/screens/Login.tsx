import { useConfig, useFeature } from '../config'
import { StudioMark } from '../components/navigation'
import { Button, Field } from '../components/ui'
import { useAuthForm } from './AuthForm'

export function Login() {
  const { branding } = useConfig()
  // Owner recovery uses a setup code, so it follows SETUP_CODE_ENABLED.
  const recovery = useFeature('setupCode')
  const { submit, field, formError, busy } = useAuthForm('/api/login', { email: '', password: '' })

  return (
    <main className="auth-page">
      <div className="auth-card">
        <span className="auth-brand">
          <StudioMark size={44} />
          <span>{branding.studioName}</span>
        </span>
        <h1 className="auth-title auth-title-big">Log in</h1>
        <form className="auth-form" onSubmit={submit} noValidate>
          <Field label="Email" type="email" placeholder="you@studio.com" autoComplete="username" {...field('email')} />
          <Field label="Password" type="password" autoComplete="current-password" {...field('password')} />
          {formError && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <Button type="submit" className="auth-submit" disabled={busy}>
            Log in
          </Button>
        </form>
        <div className="auth-note auth-note-compact">
          <span>
            <b>Forgot your password?</b> Ask your studio owner to send you a reset link.
          </span>
          {recovery && (
            <a className="auth-note-link" href="/recover">
              Owner? Recover with your setup code
            </a>
          )}
        </div>
      </div>
    </main>
  )
}
