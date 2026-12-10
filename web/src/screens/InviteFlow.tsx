import { useConfig } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { Button, Field } from '../components/ui'
import { ROLE_LABEL, shortLink, withArticle, type CreatedInvite, type InviteRole } from '../team'
import { PendingRow } from './Team'
import { useCopy, useInviteForm, useTeam, useTeamActions, useWhatsApp } from './teamHooks'

function BackLink({ href, label, onClick }: { href?: string; label: string; onClick?: () => void }) {
  const inner = (
    <>
      <span>
        <Icon name="back" size={20} />
      </span>
      {label}
    </>
  )
  if (onClick)
    return (
      <button type="button" className="back-link" onClick={onClick}>
        {inner}
      </button>
    )
  return (
    <a className="back-link" href={href}>
      {inner}
    </a>
  )
}

const ROLE_CARDS: { value: InviteRole; label: string; text: string }[] = [
  { value: 'editor', label: 'Editor', text: 'Galleries, client links, exports' },
  { value: 'uploader', label: 'Uploader', text: 'Upload photos only' },
]

/** Step 2: the link, shown only now, with WhatsApp and Copy. */
function LinkReady({ created, onBack }: { created: CreatedInvite; onBack: () => void }) {
  const { branding } = useConfig()
  const { copied, copy } = useCopy()
  const whatsApp = useWhatsApp(created)
  const { team, error, setError, reload } = useTeam()
  const actions = useTeamActions(reload, setError)
  const { name, role } = created.invite
  const roleLabel = ROLE_LABEL[role]

  return (
    <>
      <BackLink label="Back" onClick={onBack} />
      <div className="flow-head">
        <h1 className="auth-title">Invite link ready</h1>
        <span className="page-sub">
          For {name} · {roleLabel}
        </span>
      </div>
      <div className="flow-link-card" aria-live="polite">
        <span className="invite-link-text invite-link-text-big" title="The full link is copied">
          {shortLink(created.link, 11)}
        </span>
        <span className="muted">Works once · expires in 48 hours · shown only now</span>
        <div className="connected">
          <a className="btn btn-filled connected-main" href={whatsApp} target="_blank" rel="noopener noreferrer">
            Send on WhatsApp
          </a>
          <button type="button" className="btn btn-tonal connected-side" onClick={() => copy(created.link)}>
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      </div>
      <div className="flow-note">
        Send it to {name} directly, not in a group. Anyone with this link can join {branding.studioName} as {withArticle(roleLabel)}.
      </div>
      <div className="flow-spacer" />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!!team?.invites.length && (
        <div className="flow-pending">
          <span className="field-label">Pending invites</span>
          <ul className="pending-list">
            {team.invites.map((inv) => (
              <PendingRow key={inv.id} invite={inv} index={2} onRevoke={() => actions.revoke(inv)} compact />
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

/** The phone invite flow: step 1 the form, step 2 the link. */
export function InviteFlow() {
  const form = useInviteForm(() => {})

  return (
    <main className="flow-page">
      {form.created ? (
        <LinkReady created={form.created} onBack={form.reset} />
      ) : (
        <form className="flow-form" onSubmit={form.submit} noValidate>
          <BackLink href="/team" label="Team" />
          <div className="flow-head">
            <h1 className="auth-title">Invite someone</h1>
          </div>
          <div className="flow-fields">
            <Field label="Name" placeholder="Aman" autoComplete="off" {...form.field('name')} />
            <Field label="Email" type="email" placeholder="aman@gmail.com" autoComplete="off" {...form.field('email')} />
            <fieldset className="role-cards">
              <legend className="field-label">Role</legend>
              {ROLE_CARDS.map((r) => {
                const on = form.values.role === r.value
                return (
                  <label key={r.value} className={on ? 'role-card role-card-on' : 'role-card'}>
                    <input type="radio" name="role" value={r.value} checked={on} onChange={() => form.setRole(r.value)} />
                    <span className="role-card-text">
                      <b>{r.label}</b>
                      <span>{r.text}</span>
                    </span>
                    {on && (
                      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 100 100" className="role-card-check">
                        <path d={COOKIE_PATH} fill="var(--md-primary)" />
                        <path d="M33 51l11 11 23-24" fill="none" stroke="var(--md-on-primary)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </label>
                )
              })}
            </fieldset>
          </div>
          {form.formError && (
            <p role="alert" className="form-error">
              {form.formError}
            </p>
          )}
          <div className="flow-spacer" />
          <Button type="submit" className="flow-submit" disabled={form.busy}>
            Create invite link
          </Button>
        </form>
      )}
    </main>
  )
}
