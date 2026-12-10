import { useEffect } from 'react'
import { useConfig, useFeature } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { AppShell } from '../components/navigation'
import { Button, Card, EmptyState } from '../components/ui'
import { can, useSession, type Checklist } from '../session'
import { ROLE_LABEL, withArticle } from '../team'

interface Item {
  done: boolean
  /** Struck through once done. */
  doneLabel: string
  /** A link to the place that does it. */
  todoLabel: string
  href: string
}

function ChecklistItem({ item }: { item: Item }) {
  if (item.done) {
    return (
      <li className="check-item check-done">
        <svg aria-hidden="true" width="28" height="28" viewBox="0 0 100 100">
          <path d={COOKIE_PATH} fill="var(--md-success)" />
          <path d="M33 51l11 11 23-24" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <s>{item.doneLabel}</s>
      </li>
    )
  }
  return (
    <li className="check-item">
      <span className="check-ring" aria-hidden="true" />
      <a href={item.href}>{item.todoLabel}</a>
    </li>
  )
}

/** The "Getting set up" card, from the session's checklist. */
export function GettingSetUp({ checklist }: { checklist: Checklist }) {
  const storage = useFeature('storageSettingsEditable')
  const items: Item[] = [
    { done: checklist.studioCreated, doneLabel: 'Studio created', todoLabel: 'Create your studio', href: '/setup' },
    { done: checklist.brandingAdded, doneLabel: 'Branding added', todoLabel: 'Add branding', href: '/settings/branding' },
    ...(storage
      ? [{ done: checklist.storageReady, doneLabel: 'Storage checked', todoLabel: 'Check storage', href: '/settings/storage' }]
      : []),
    { done: checklist.teamInvited, doneLabel: 'Team invited', todoLabel: 'Invite your team', href: '/team' },
  ]
  const done = items.filter((i) => i.done).length
  return (
    <Card title="Getting set up" tight>
      <span className="muted">
        {done} of {items.length} done
      </span>
      <div
        className="progress"
        role="progressbar"
        aria-label="Getting set up"
        aria-valuemin={0}
        aria-valuemax={items.length}
        aria-valuenow={done}
      >
        <div style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ul className="checklist">
        {items.map((item) => (
          <ChecklistItem key={item.doneLabel} item={item} />
        ))}
      </ul>
    </Card>
  )
}


/** Shown once, right after someone joins with an invite or sets a new password with a reset link. */
function Welcome({ kind }: { kind: 'joined' | 'password' }) {
  const { branding } = useConfig()
  const { user } = useSession()
  if (!user) return null
  return (
    <div role="status" className="welcome">
      <svg aria-hidden="true" width="48" height="48" viewBox="0 0 100 100">
        <path d={COOKIE_PATH} fill="var(--md-success)" />
        <path d="M33 51l11 11 23-24" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="welcome-text">
        {kind === 'password' ? (
          <>
            <b>Password saved</b>
            <span>You're logged in. Your other devices were logged out.</span>
          </>
        ) : (
          <>
            <b>Welcome, {user.name}</b>
            <span>
              You're {withArticle(ROLE_LABEL[user.role])} at {branding.studioName}.
            </span>
          </>
        )}
      </span>
    </div>
  )
}

/**
 * The galleries page before the first gallery. What it offers depends on the
 * role: only people who manage galleries can create one, and only the owner
 * sees the "Getting set up" checklist.
 */
export function Dashboard({
  checklist,
  onLogout,
  welcome,
}: {
  checklist: Checklist
  onLogout: () => void
  /** Right after joining with an invite, or after a reset link. */
  welcome?: 'joined' | 'password'
}) {
  const session = useSession()
  // Show the welcome once: a reload lands on the plain galleries page.
  useEffect(() => {
    if (welcome) window.history.replaceState(null, '', '/')
  }, [welcome])
  const manages = can(session, 'galleries.manage')
  const owner = session.user?.role === 'owner'
  return (
    <AppShell active="galleries" onLogout={onLogout}>
      {welcome && <Welcome kind={welcome} />}
      <div className="page-head">
        <h1 className="page-title">Galleries</h1>
        <span className="page-sub">No galleries yet</span>
      </div>
      <div className="split">
        <div className="split-main">
          <Card>
            {manages ? (
              <EmptyState
                title="Create your first gallery"
                action={
                  <Button variant="fab" icon="plus" href="/galleries/new">
                    New gallery
                  </Button>
                }
              >
                Upload a wedding, share a link with the family, and get their album picks back.
              </EmptyState>
            ) : (
              <EmptyState title="Nothing to upload to yet">
                When the studio adds a gallery, you can upload its photos here.
              </EmptyState>
            )}
          </Card>
        </div>
        {owner && (
          <aside className="split-side">
            <GettingSetUp checklist={checklist} />
          </aside>
        )}
      </div>
    </AppShell>
  )
}
