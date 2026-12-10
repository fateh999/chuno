import { useConfig, useFeature } from '../config'
import { AppShell } from '../components/navigation'
import { Button, Field, SegmentedGroup } from '../components/ui'
import {
  hoursLeft,
  lastActive,
  resetMessage,
  ROLE_LABEL,
  shortLink,
  whatsAppURL,
  type CreatedInvite,
  type CreatedReset,
  type Invite,
  type InviteRole,
  type Member,
} from '../team'
import { useCopy, useInviteForm, useResetLink, useTeam, useTeamActions, useWhatsApp } from './teamHooks'

const ROLE_OPTIONS: { value: InviteRole; label: string }[] = [
  { value: 'editor', label: 'Editor' },
  { value: 'uploader', label: 'Uploader' },
]

/** A one-time link, shown once, with Copy and WhatsApp. */
function LinkBox({ link, whatsApp, note, warning, className }: { link: string; whatsApp: string; note: string; warning: string; className?: string }) {
  const { copied, copy } = useCopy()
  return (
    <div className={className ? `invite-link-box ${className}` : 'invite-link-box'} aria-live="polite">
      <span className="muted">{note}</span>
      <span className="invite-link-text" title="The full link is copied">
        {shortLink(link, 6)}
      </span>
      <div className="invite-link-actions">
        <Button variant="outlined" small onClick={() => copy(link)}>
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        <a className="btn btn-tonal btn-small" href={whatsApp} target="_blank" rel="noopener noreferrer">
          WhatsApp
        </a>
      </div>
      <span className="invite-warning">{warning}</span>
    </div>
  )
}

/** The link box under the desktop invite form. */
function InviteLinkBox({ created }: { created: CreatedInvite }) {
  const whatsApp = useWhatsApp(created)
  return (
    <LinkBox
      link={created.link}
      whatsApp={whatsApp}
      note="Works once · expires in 48 hours"
      warning="Send it privately: anyone with this link can join."
    />
  )
}

/** A member's reset link, under their row. */
function ResetLinkBox({ created }: { created: CreatedReset }) {
  const { branding } = useConfig()
  return (
    <LinkBox
      className="reset-link-box"
      link={created.link}
      whatsApp={whatsAppURL(resetMessage(created.name, branding.studioName, created.link))}
      note={`Reset link for ${created.name} · works once · expires in 48 hours`}
      warning={`Send it privately: anyone with this link can set ${created.name}'s password.`}
    />
  )
}

/** "Invite someone", beside the members list on wide screens. */
function InviteCard({ onCreated }: { onCreated: () => void }) {
  const form = useInviteForm(onCreated)
  return (
    <section className="card invite-card" aria-labelledby="invite-title">
      <h2 id="invite-title">Invite someone</h2>
      <form className="invite-form" onSubmit={form.submit} noValidate>
        <Field label="Name" placeholder="Aman" autoComplete="off" {...form.field('name')} />
        <Field label="Email" type="email" placeholder="aman@gmail.com" autoComplete="off" {...form.field('email')} />
        <div className="invite-roles">
          <SegmentedGroup label="Role" options={ROLE_OPTIONS} value={form.values.role} onChange={form.setRole} />
        </div>
        {form.formError && (
          <p role="alert" className="form-error">
            {form.formError}
          </p>
        )}
        <Button type="submit" disabled={form.busy}>
          Create invite link
        </Button>
      </form>
      {form.created && <InviteLinkBox created={form.created} />}
    </section>
  )
}

const TINTS = ['var(--md-primary-container)', 'var(--md-secondary-container)', 'var(--md-tertiary-container)', 'var(--md-surface-highest)']

function Avatar({ name, index, pending }: { name: string; index: number; pending?: boolean }) {
  return (
    <span className={pending ? 'avatar avatar-pending' : 'avatar'} style={{ background: TINTS[index % TINTS.length] }} aria-hidden="true">
      {name.charAt(0).toUpperCase()}
    </span>
  )
}

function MemberRow({
  member,
  index,
  onRole,
  onRemove,
  onReset,
  reset,
}: {
  member: Member
  index: number
  onRole: (role: InviteRole) => void
  onRemove: () => void
  onReset: () => void
  /** The reset link just made for this member, shown once. */
  reset?: CreatedReset
}) {
  const name = member.you ? 'You' : member.name || member.email
  const sub = member.you ? member.email : `${member.email} · last active ${lastActive(member.lastActiveAt)}`
  return (
    <li className="member">
      <Avatar name={name} index={index} />
      <span className="member-text">
        <span className="member-name">{name}</span>
        <span className="member-sub">{sub}</span>
      </span>
      {member.role === 'owner' ? (
        <span className="chip chip-primary">Owner</span>
      ) : (
        <select
          className="chip chip-neutral role-select"
          aria-label={`Role for ${name}`}
          value={member.role}
          onChange={(e) => onRole(e.target.value as InviteRole)}
        >
          {ROLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {member.role !== 'owner' && (
        <span className="row-actions">
          <button type="button" className="row-action" onClick={onReset} aria-label={`Send reset link to ${name}`}>
            Send reset link
          </button>
          <button type="button" className="row-action" onClick={onRemove} aria-label={`Remove ${name}`}>
            Remove
          </button>
        </span>
      )}
      {reset && <ResetLinkBox created={reset} />}
    </li>
  )
}

/** A pending invite. Compact is the phone flow's "Pending invites" card. */
export function PendingRow({
  invite,
  index,
  onRevoke,
  compact,
}: {
  invite: Invite
  index: number
  onRevoke: () => void
  compact?: boolean
}) {
  const revoke = (
    <button type="button" className="row-action" onClick={onRevoke} aria-label={`Revoke invite for ${invite.name}`}>
      Revoke
    </button>
  )
  if (compact) {
    return (
      <li className="pending">
        <Avatar name={invite.name} index={index} pending />
        <span className="member-text">
          <b className="pending-name">
            {invite.name} · {ROLE_LABEL[invite.role]}
          </b>
          <span className="pending-sub">Expires in {hoursLeft(invite.expiresAt)}</span>
        </span>
        {revoke}
      </li>
    )
  }
  return (
    <li className="member">
      <Avatar name={invite.name} index={index} pending />
      <span className="member-text">
        <span className="member-name">{invite.name}</span>
        <span className="member-sub">Invite sent · expires in {hoursLeft(invite.expiresAt)}</span>
      </span>
      <span className="chip chip-tertiary">{ROLE_LABEL[invite.role]} · invited</span>
      {revoke}
    </li>
  )
}

/** The owner's Team page: members, pending invites and the invite form. */
export function TeamPage({ onLogout }: { onLogout: () => void }) {
  const { branding } = useConfig()
  const storage = useFeature('storageSettingsEditable')
  const { team, error, setError, reload } = useTeam()
  const actions = useTeamActions(reload, setError)
  const resets = useResetLink(setError)
  const members = team?.members ?? []
  const invites = team?.invites ?? []

  return (
    <AppShell active="team" onLogout={onLogout}>
      <div className="page-head page-head-tight">
        <span className="page-eyebrow">{branding.studioName}</span>
        <h1 className="page-title">Team</h1>
        <span className="page-sub">Invite people with a link. They set their own password when they join.</span>
      </div>
      <div className="split">
        <div className="split-main team-main">
          {/* Phones only (CSS): there the invite form is its own page. */}
          <Button icon="plus" href="/team/invite" className="team-invite-button">
            Invite someone
          </Button>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <ul className="member-list" aria-label="Team members" aria-busy={!team}>
            {members.map((m, i) => (
              <MemberRow
                key={m.id}
                member={m}
                index={i}
                onRole={(role) => actions.setRole(m, role)}
                onRemove={() => actions.remove(m)}
                onReset={() => void resets.send(m)}
                reset={resets.reset?.memberId === m.id ? resets.reset.created : undefined}
              />
            ))}
            {invites.map((inv, i) => (
              <PendingRow key={inv.id} invite={inv} index={members.length + i} onRevoke={() => actions.revoke(inv)} />
            ))}
          </ul>
          <div className="role-legend">
            <span className="role-legend-owner">
              <b>Owner</b> everything, incl. team{storage && <> &amp; storage</>}
            </span>
            <span>
              <b>Editor</b> galleries, links, exports
            </span>
            <span>
              <b>Uploader</b> upload photos only
            </span>
          </div>
        </div>
        {/* Wide screens only (CSS). It stays mounted, so a resize never loses a link shown once. */}
        <aside className="split-side team-invite-side">
          <InviteCard onCreated={reload} />
        </aside>
      </div>
    </AppShell>
  )
}
