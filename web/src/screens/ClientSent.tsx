import { useEffect, useState } from 'react'
import { formatCount, minutesLabel, photosLabel, reviewPath, sentMessage, shortDate, studioChat, type ClientView } from '../client'
import { useConfig } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { ClientHeader } from './ClientLink'
import { DownloadAll } from './DownloadAll'
import { unsentChanges } from '../usePickSync'
import type { QueuedChange } from '../pickQueue'

/** The cookie badge with a check: filled on Selection sent, quiet on the other phones. */
function SentBadge({ size, filled }: { size: number; filled: boolean }) {
  return (
    <svg className="sent-badge" aria-hidden="true" width={size} height={size} viewBox="0 0 100 100">
      <path d={COOKIE_PATH} fill={filled ? 'var(--md-primary)' : 'var(--md-primary-container)'} />
      <path
        d="M31 51l13 13 26-27"
        fill="none"
        stroke={filled ? 'var(--md-on-primary)' : 'var(--md-on-surface)'}
        strokeWidth="9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** In place of the selection's link once the photos were removed (#29): the picks are kept, the photos are not. */
function PhotosRemovedNote({ at, studio }: { at: string; studio: string }) {
  return (
    <p className="client-removed">
      Photos removed on {shortDate(at)}. Your picks are saved with {studio}.
    </p>
  )
}

/** Selection sent: this phone sent the family's picks. */
export function ClientDone({ token, view }: { token: string; view: ClientView }) {
  const { branding } = useConfig()
  const studio = branding.studioName
  const s = view.submission!
  const chat = studioChat(branding.whatsapp, sentMessage(studio, view))
  return (
    <main className="client-page sent-page sent-done">
      <div className="sent-body">
        <SentBadge size={120} filled />
        <h1>Selection sent</h1>
        <p>
          {studio} has your picks and will start designing the album.
          {!view.photosRemovedAt && ' Need changes later? Ask them to reopen it.'}
        </p>
        <dl className="sent-stats">
          <div className="sent-stat-primary">
            <dt>photos picked</dt>
            <dd>{formatCount(view.picks ?? 0)}</dd>
          </div>
          <div className="sent-stat-neutral">
            <dt>photos seen</dt>
            <dd>{formatCount(s.seen)}</dd>
          </div>
          <div className="sent-stat-tertiary">
            <dt>total time</dt>
            <dd>{minutesLabel(s.seconds)}</dd>
          </div>
        </dl>
        {chat && (
          <a className="btn btn-filled client-message" href={chat} target="_blank" rel="noreferrer">
            Tell {studio} on WhatsApp
          </a>
        )}
        {view.downloads && <DownloadAll token={token} view={view} />}
        {view.photosRemovedAt ? (
          <PhotosRemovedNote at={view.photosRemovedAt} studio={studio} />
        ) : (
          <a className="client-ask" href={reviewPath(token)}>
            View my selection
          </a>
        )}
        {branding.showMadeWith && <span className="client-made">Made with Chuno Photos</span>}
      </div>
    </main>
  )
}

/** "3 picks" or, when some aren't picks (Maybe, skip, unpick), "3 changes". */
function unsentLabel(changes: QueuedChange[]): string {
  const n = changes.length
  const word = changes.every((c) => c.status === 'picked') ? 'pick' : 'change'
  return `${formatCount(n)} ${word}${n === 1 ? '' : 's'}`
}

/** Your family already submitted: another phone sent the picks. */
export function ClientSentOther({ token, view }: { token: string; view: ClientView }) {
  const { branding } = useConfig()
  const studio = branding.studioName
  const chat = studioChat(branding.whatsapp)
  // Changes this phone saved but hadn't sent when the selection went: they
  // weren't included. null until read; a preview never sends anything.
  const [unsent, setUnsent] = useState<QueuedChange[] | null>(view.preview ? [] : null)
  useEffect(() => {
    if (view.preview) return
    let live = true
    unsentChanges(token).then(
      (c) => live && setUnsent(c),
      () => live && setUnsent([]),
    )
    return () => {
      live = false
    }
  }, [token, view.preview])
  const missed = unsent?.length ?? 0
  return (
    <main className="client-page sent-page sent-other">
      <ClientHeader />
      <div className="sent-body">
        <SentBadge size={104} filled={false} />
        <h1>Your family already submitted</h1>
        <p>
          {photosLabel(view.picks ?? 0)} {view.picks === 1 ? 'was' : 'were'} sent to {studio} from another phone on{' '}
          {shortDate(view.submission!.at)}.{unsent && !missed && ' Your picks on this phone were included.'}
        </p>
        {missed > 0 && (
          <p>
            {unsentLabel(unsent!)} on this phone hadn’t synced yet and {missed === 1 ? 'wasn’t' : 'weren’t'} included.
            {!view.photosRemovedAt && ` Ask ${studio} to reopen the selection, then open this link again to add ${missed === 1 ? 'it' : 'them'}.`}
          </p>
        )}
        {!view.photosRemovedAt && !missed && <p>Want to change something? Ask the studio to reopen the selection.</p>}
      </div>
      {chat && (
        <a className="btn btn-filled client-message" href={chat} target="_blank" rel="noreferrer">
          Message {studio}
        </a>
      )}
      {view.downloads && <DownloadAll token={token} view={view} />}
      {view.photosRemovedAt ? (
        <PhotosRemovedNote at={view.photosRemovedAt} studio={studio} />
      ) : (
        <a className="client-ask" href={reviewPath(token)}>
          View the selection
        </a>
      )}
    </main>
  )
}
