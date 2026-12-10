import { useFeature } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Button, Field } from '../components/ui'
import { useAuthForm } from './AuthForm'

/** A number on the cookie shape, for the "Next" list. */
function Step({ n, fill, color, children }: { n: number; fill: string; color: string; children: string }) {
  return (
    <li className="setup-step">
      <span className="setup-step-badge" style={{ color }}>
        <svg aria-hidden="true" width="28" height="28" viewBox="0 0 100 100">
          <path d={COOKIE_PATH} fill={fill} />
        </svg>
        <span>{n}</span>
      </span>
      {children}
    </li>
  )
}

/** First run: the setup code from the server logs creates the owner. */
export function Setup() {
  const storage = useFeature('storageSettingsEditable')
  const backups = useFeature('backups')
  const { submit, field, formError, busy } = useAuthForm('/api/setup', {
    code: '',
    studioName: '',
    email: '',
    password: '',
  })

  const next = [
    ...(storage ? ['Check your storage'] : []),
    'Invite your team with a WhatsApp link',
    'Create your first gallery',
  ]
  const badges = [
    ['var(--md-primary-container)', 'var(--md-on-primary-container)'],
    ['var(--md-secondary-container)', 'var(--md-on-secondary-container)'],
    ['var(--md-tertiary-container)', 'var(--md-on-tertiary-container)'],
  ]

  return (
    <main className="auth-page">
      <div className="auth-card auth-card-wide">
        <div className="auth-intro">
          <span className="auth-wordmark">Chuno</span>
          <h1 className="auth-title">Set up your studio</h1>
          <span className="auth-lead">You're the first one here, so this account becomes the super admin.</span>
        </div>
        <form className="auth-form" onSubmit={submit} noValidate>
          <Field label="Setup code" placeholder="From the server logs" autoComplete="off" autoCapitalize="characters" spellCheck={false} {...field('code')} />
          <Field label="Studio name" placeholder="Friend Studios" autoComplete="organization" {...field('studioName')} />
          <Field label="Email" type="email" placeholder="you@studio.com" autoComplete="email" {...field('email')} />
          <Field label="Password" type="password" placeholder="At least 10 characters" autoComplete="new-password" {...field('password')} />
          {formError && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <Button type="submit" className="auth-submit" disabled={busy}>
            Create studio
          </Button>
        </form>
        {backups && (
          // Restoring arrives with backups (#27).
          <button type="button" className="auth-link" disabled title="Coming soon">
            Moving or recovering? Restore from a backup
          </button>
        )}
        <div className="auth-note">
          <span className="auth-note-title">Next, from your dashboard</span>
          <ol className="setup-steps">
            {next.map((text, i) => (
              <Step key={text} n={i + 1} fill={badges[i][0]} color={badges[i][1]}>
                {text}
              </Step>
            ))}
          </ol>
        </div>
      </div>
    </main>
  )
}
