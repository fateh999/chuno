import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useFeature } from '../config'
import { getJSON, postJSON, useCan } from '../session'
import { COOKIE_PATH } from './cookie'
import { Icon } from './Icon'
import { Button } from './ui'

/** What GET /api/update returns when a newer release is out. */
export interface Update {
  /** The new version and the running one, without the v: "1.4.0". */
  version: string
  current: string
  /** The release's tag and image tag: "v1.4.0". */
  tag: string
  /** The release's page on GitHub, with its notes. */
  url: string
  /** The Docker image, like ghcr.io/fateh999/chuno. */
  image: string
}

/**
 * The owner's "new version" banner on the dashboard. It asks the API only
 * when the update check is on and the user may see it (the owner); the API
 * refuses everyone else too. Closing it hides that version for good.
 */
export function UpdateNotice() {
  const allowed = useCan('updates.view')
  const enabled = useFeature('updateCheck')
  const [update, setUpdate] = useState<Update | null>(null)
  const [howTo, setHowTo] = useState(false)
  const howToButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!allowed || !enabled) return
    let live = true
    void getJSON<{ update: Update | null }>('/api/update').then((res) => {
      if (live && 'data' in res) setUpdate(res.data.update)
    })
    return () => {
      live = false
    }
  }, [allowed, enabled])

  if (!update) return null
  const dismiss = () => {
    setUpdate(null)
    void postJSON('/api/update/dismiss', { tag: update.tag })
  }
  const closeHowTo = () => {
    setHowTo(false)
    howToButton.current?.focus()
  }
  return (
    <>
      <div role="status" className="update-notice">
        <span className="update-notice-icon" aria-hidden="true">
          <svg width="32" height="32" viewBox="0 0 100 100">
            <path d={COOKIE_PATH} fill="var(--md-tertiary)" />
          </svg>
          <span>
            <Icon name="arrowUp" size={16} strokeWidth={2.6} />
          </span>
        </span>
        <span className="update-notice-text">
          <b>Version {update.version} is available.</b> You're on {update.current}.
        </span>
        <a className="update-notice-link" href={update.url} target="_blank" rel="noopener noreferrer">
          What's new
        </a>
        <button ref={howToButton} type="button" className="update-notice-link" onClick={() => setHowTo(true)}>
          How to update
        </button>
        <button type="button" className="update-notice-close" aria-label="Dismiss update notice" onClick={dismiss}>
          <Icon name="close" size={18} />
        </button>
      </div>
      {howTo && <HowToUpdate update={update} onClose={closeHowTo} />}
    </>
  )
}

/** Short steps per host. Database updates run by themselves on start. */
export function HowToUpdate({ update, onClose }: { update: Update; onClose: () => void }) {
  const titleId = useId()
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('button')?.focus()
  }, [])
  // Esc closes; Tab stays inside the dialog.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab' || !dialog.current) return
    const items = dialog.current.querySelectorAll<HTMLElement>('a[href], button')
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }
  const image = (
    <code>
      {update.image}:{update.tag}
    </code>
  )
  return (
    <div className="dialog-scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog" onKeyDown={onKeyDown}>
        <div className="dialog-head">
          <h2 id={titleId}>How to update to {update.version}</h2>
          <button type="button" className="update-notice-close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
        <p>
          Chuno Photos runs from the Docker image <code>{update.image}</code>. Get the new version and restart. Galleries, picks
          and settings stay as they are.
        </p>
        <ol className="how-to-steps">
          <li>
            <h3>Railway</h3>
            <p>Open your Chuno Photos service, then Settings. Under Source, press the update button, or redeploy the service.</p>
          </li>
          <li>
            <h3>DigitalOcean</h3>
            <p>
              App Platform: open your app, then Settings. Edit the Source, pick the tag <code>{update.tag}</code> and save.
              On a Droplet, follow the VPS steps.
            </p>
          </li>
          <li>
            <h3>VPS</h3>
            <p>
              In the folder with your <code>docker-compose.yml</code>, run:
            </p>
            <pre>{'docker compose pull && docker compose up -d'}</pre>
            <p>If the file pins a version, change the image to {image} first.</p>
          </li>
        </ol>
        <p className="how-to-note">
          <Icon name="info" size={20} />
          <span>
            Database updates run automatically when the new version starts. Read What's new first: a major version (like
            2.0.0) says what to do before you update.
          </span>
        </p>
        <div className="dialog-actions">
          <a className="btn btn-text btn-small" href={update.url} target="_blank" rel="noopener noreferrer">
            What's new
          </a>
          <Button small onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </div>
  )
}
