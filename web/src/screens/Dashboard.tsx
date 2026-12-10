import { useFeature } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { AppShell } from '../components/navigation'
import { Button, Card, EmptyState } from '../components/ui'
import type { Checklist } from '../session'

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

/** The galleries page before the first gallery. */
export function Dashboard({ checklist, onLogout }: { checklist: Checklist; onLogout: () => void }) {
  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <div className="page-head">
        <h1 className="page-title">Galleries</h1>
        <span className="page-sub">No galleries yet</span>
      </div>
      <div className="split">
        <div className="split-main">
          <Card>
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
          </Card>
        </div>
        <aside className="split-side">
          <GettingSetUp checklist={checklist} />
        </aside>
      </div>
    </AppShell>
  )
}
