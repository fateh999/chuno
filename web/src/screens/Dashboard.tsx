import { useEffect, useState } from 'react'
import { useConfig, useFeature } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { UpdateNotice } from '../components/UpdateNotice'
import { Button, Card, Chip, EmptyState } from '../components/ui'
import {
  chipFor,
  expiryText,
  filterGalleries,
  galleryHref,
  gallerySub,
  type GalleriesResponse,
  type Gallery,
  type GalleryFilter,
} from '../galleries'
import { can, getJSON, nav, useSession, type Checklist } from '../session'
import { gigabytes } from '../storage'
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

function GalleryRow({ gallery, index }: { gallery: Gallery; index: number }) {
  const chip = chipFor(gallery)
  const href = galleryHref(gallery)
  return (
    <li className="gallery-row">
      {/* Photos arrive with uploads (#11); until then a plain tile, round and square in turn as in the design. */}
      <span className={`gallery-thumb${index % 2 ? ' gallery-thumb-square' : ''}`} aria-hidden="true">
        <Icon name="galleries" size={24} />
      </span>
      <span className="gallery-text">
        <a className="gallery-name" href={href}>
          {gallery.name}
        </a>
        <span className="gallery-sub">{gallerySub(gallery)}</span>
      </span>
      <span className="gallery-chips">
        {gallery.new && <span className="chip chip-new">New</span>}
        <Chip tone={chip.tone}>{chip.label}</Chip>
      </span>
      <span className="gallery-expiry">{expiryText(gallery)}</span>
      <a className="gallery-open" href={href} aria-label={`Open ${gallery.name}`}>
        <Icon name="forward" size={20} />
      </a>
    </li>
  )
}

const FILTER_EMPTY: Record<Exclude<GalleryFilter, 'all'>, string> = {
  waiting: 'No galleries are waiting on clients.',
  ready: 'No galleries are ready for the album yet.',
}

/** The galleries list with its storage card, filters and header counts. */
function GalleryList({ data, manages }: { data: GalleriesResponse; manages: boolean }) {
  const { branding } = useConfig()
  const [filter, setFilter] = useState<GalleryFilter>('all')
  const toggle = (f: GalleryFilter) => setFilter((cur) => (cur === f ? 'all' : f))
  const shown = filterGalleries(data.galleries, filter)
  const { counts, usage } = data
  return (
    <>
      <div className="page-head-row">
        <div className="page-head page-head-tight">
          <span className="page-eyebrow">{branding.studioName}</span>
          <h1 className="page-title">Galleries</h1>
          <span className="page-sub">
            {counts.active} active · {counts.waiting} waiting on clients
          </span>
        </div>
        {manages && (
          <Button variant="fab" icon="plus" href="/galleries/new">
            New gallery
          </Button>
        )}
      </div>
      <div className="gallery-stats">
        <div className="gallery-storage">
          <div>
            <span className="gallery-storage-label">Storage</span>
            <span>
              <b>{gigabytes(usage.bytes)}</b> used
            </span>
          </div>
          <span className="muted">
            {data.storageConnected
              ? `${usage.photos.toLocaleString('en')} photos in your bucket · ${data.limitGB ? `limit ${data.limitGB} GB` : 'no limit'}`
              : 'Storage is not connected'}
          </span>
        </div>
        <button type="button" className="gallery-stat gallery-stat-waiting" aria-pressed={filter === 'waiting'} onClick={() => toggle('waiting')}>
          <b>{counts.waiting}</b>
          <span>waiting on clients</span>
        </button>
        <button type="button" className="gallery-stat gallery-stat-ready" aria-pressed={filter === 'ready'} onClick={() => toggle('ready')}>
          <b>{counts.ready}</b>
          <span>ready for album</span>
        </button>
      </div>
      {shown.length ? (
        <ul className="gallery-list" aria-label="Galleries">
          {shown.map((g, i) => (
            <GalleryRow key={g.id} gallery={g} index={i} />
          ))}
        </ul>
      ) : (
        <p className="gallery-none">{filter !== 'all' && FILTER_EMPTY[filter]}</p>
      )}
    </>
  )
}

/**
 * The galleries page. Before the first gallery it shows the empty state;
 * what that offers depends on the role: only people who manage galleries can
 * create one, and only the owner sees the "Getting set up" checklist.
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
  const [data, setData] = useState<GalleriesResponse | null>(null)
  const [error, setError] = useState('')
  // Show the welcome once: a reload lands on the plain galleries page.
  useEffect(() => {
    if (welcome) window.history.replaceState(null, '', '/')
  }, [welcome])
  useEffect(() => {
    let live = true
    void getJSON<GalleriesResponse>('/api/galleries').then((res) => {
      if (!live) return
      if ('data' in res) setData(res.data)
      else if (res.error.status === 401) nav.go('/login')
      else setError(res.error.error)
    })
    return () => {
      live = false
    }
  }, [])
  const manages = can(session, 'galleries.manage')
  const owner = session.user?.role === 'owner'
  let content
  if (data?.galleries.length) {
    content = <GalleryList data={data} manages={manages} />
  } else {
    content = (
      <>
        <div className="page-head">
          <h1 className="page-title">Galleries</h1>
          {data && <span className="page-sub">No galleries yet</span>}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
        </div>
        {data && (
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
        )}
      </>
    )
  }
  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <UpdateNotice />
      {welcome && <Welcome kind={welcome} />}
      {content}
    </AppShell>
  )
}
