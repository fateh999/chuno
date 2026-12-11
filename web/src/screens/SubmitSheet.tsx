import { useState } from 'react'
import { formatCount, photosLabel } from '../client'
import { useConfig } from '../config'
import { COOKIE_PATH } from '../components/cookie'

/**
 * "Send N photos to the studio?": the last step before the picks lock for
 * every phone. Maybe photos aren't sent, and the dialog says so.
 */
export function SubmitSheet({
  picks,
  maybe,
  waiting,
  error,
  onSend,
  onClose,
}: {
  picks: number
  maybe: number
  /** Picks on this phone not saved yet: sending waits for them. */
  waiting: boolean
  error: string
  onSend: () => Promise<void>
  onClose: () => void
}) {
  const { branding } = useConfig()
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    await onSend()
    setBusy(false)
  }
  return (
    <div className="submit-backdrop" onClick={busy ? undefined : onClose}>
      <div className="submit-sheet" role="dialog" aria-modal="true" aria-labelledby="submit-title" onClick={(e) => e.stopPropagation()}>
        <svg aria-hidden="true" width="56" height="56" viewBox="0 0 100 100">
          <path d={COOKIE_PATH} fill="var(--md-primary)" />
          <path d="M33 51l11 11 23-24" fill="none" stroke="var(--md-on-primary)" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <h2 id="submit-title">
          Send {photosLabel(picks)} to {branding.studioName}?
        </h2>
        <p>After sending, you can't change your picks.</p>
        {maybe > 0 && (
          <p className="submit-maybe">
            {formatCount(maybe)} {maybe === 1 ? 'photo is' : 'photos are'} still in Maybe and won't be sent.
          </p>
        )}
        {error && (
          <p className="submit-error" role="alert">
            {error}
          </p>
        )}
        <div className="submit-actions">
          <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
            Go back
          </button>
          <button type="button" className="btn btn-filled" onClick={() => void send()} disabled={busy || waiting} autoFocus>
            {waiting ? 'Saving your picks…' : busy ? 'Sending…' : 'Send selection'}
          </button>
        </div>
      </div>
    </div>
  )
}
