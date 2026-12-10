import { useConfig } from '../config'
import { StudioMark } from '../components/navigation'
import { Button, Field } from '../components/ui'
import { useAuthForm } from './AuthForm'

export function Login() {
  const { branding } = useConfig()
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
        <div className="auth-note">
          <span>
            <b>Forgot your password?</b> Ask your studio owner to send you a reset link.
          </span>
        </div>
      </div>
    </main>
  )
}
