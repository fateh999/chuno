import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  albumOf,
  daysLeftLabel,
  enterPin,
  openLink,
  photosLabel,
  shortDate,
  startSelecting,
  studioChat,
  formatCount,
  pickPath,
  useClientTheme,
  type ClientView,
} from '../client'
import { useConfig } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { WatermarkedPhoto } from '../components/WatermarkedPhoto'
import { nav, type ApiError } from '../session'
import { ClientResume } from './ClientResume'
import { ClientReview } from './ClientReview'
import { ClientDone, ClientSentOther } from './ClientSent'
import { ClientSwipe } from './ClientSwipe'

/** The studio's logo as an <img>, or the default mark in the studio colour. */
export function ClientMark({ size }: { size: number }) {
  const { branding } = useConfig()
  const label = `${branding.studioName} logo`
  if (branding.logoUrl) return <img className="studio-logo" src={branding.logoUrl} alt={label} width={size} height={size} />
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox="0 0 100 100" style={{ flexShrink: 0 }}>
      <path d={COOKIE_PATH} fill="var(--md-primary)" />
      <circle cx="48" cy="53" r="20" fill="none" stroke="var(--md-on-primary)" strokeWidth="8" />
      <circle cx="48" cy="53" r="6" fill="var(--md-on-primary)" />
      <circle cx="70" cy="30" r="5.5" fill="var(--md-on-primary)" />
    </svg>
  )
}

/** The studio's logo and name, at the top of client screens. */
export function ClientHeader({ children }: { children?: ReactNode }) {
  const { branding } = useConfig()
  return (
    <header className="client-header">
      <span className="client-studio">
        <ClientMark size={40} />
        <span>{branding.studioName}</span>
      </span>
      {children}
    </header>
  )
}

/** A message screen: expired, closed or unknown links. */
function Notice({ icon, title, children, action }: { icon: 'clock' | 'link'; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <main className="client-page client-notice">
      <ClientHeader />
      <div className="client-notice-body">
        <span className="client-notice-art" aria-hidden="true">
          <svg width="120" height="120" viewBox="0 0 100 100">
            <path d={COOKIE_PATH} fill="var(--md-surface-highest)" />
          </svg>
          <span>
            <Icon name={icon} size={44} strokeWidth={1.8} />
          </span>
        </span>
        <h1>{title}</h1>
        <p>{children}</p>
      </div>
      {action}
    </main>
  )
}

function MessageStudio({ label }: { label: string }) {
  const { branding } = useConfig()
  const chat = studioChat(branding.whatsapp)
  if (!chat) return null
  return (
    <a className="btn btn-filled client-message" href={chat} target="_blank" rel="noreferrer">
      {label}
    </a>
  )
}

/** The link ran out. Picks are kept; the studio can extend it. */
export function ClientExpired({ view }: { view: ClientView }) {
  const { branding } = useConfig()
  const studio = branding.studioName
  const picks =
    view.picks === undefined ? 'Your picks are saved. ' : view.picks > 0 ? `Your ${formatCount(view.picks)} picks are saved. ` : ''
  return (
    <Notice icon="clock" title="This selection link has expired" action={<MessageStudio label={`Message ${studio}`} />}>
      {view.expiresAt && `It ended on ${shortDate(view.expiresAt)}. `}
      {picks}Ask {studio} to extend the link.
    </Notice>
  )
}

/** The studio closed selections. */
export function ClientClosed() {
  const { branding } = useConfig()
  const studio = branding.studioName
  return (
    <Notice icon="clock" title="Selections are closed" action={<MessageStudio label={`Message ${studio}`} />}>
      {studio} has closed this link. Your picks are saved. Message them if you need it opened again.
    </Notice>
  )
}

/** A made-up, mistyped or deleted link. */
export function ClientNotFound() {
  return (
    <Notice icon="link" title="This link isn't valid">
      Check that you opened the whole link, or ask the studio to send it again.
    </Notice>
  )
}

const STEPS = ['Swipe right to keep, left to skip', 'Not sure? Tap Maybe', "Review and submit when you're done"]
const STEP_TONES = ['primary', 'secondary', 'tertiary']

/** The branded welcome. Before the PIN it shows nothing about the photos. */
export function ClientWelcome({
  view,
  token,
  onStart,
  busy,
}: {
  view: ClientView
  token: string
  onStart: () => void
  busy?: boolean
}) {
  const { branding } = useConfig()
  const studio = branding.studioName
  const chat = studioChat(branding.whatsapp)
  return (
    <main className="client-page client-welcome">
      <div className="client-cover">
        {view.cover ? (
          <WatermarkedPhoto
            src={view.cover.url}
            alt=""
            watermark={view.watermark}
            fit="cover"
            lazy={false}
            className="client-cover-photo"
          />
        ) : (
          <span className="client-cover-empty">
            <Icon name="galleries" size={64} strokeWidth={1.4} />
          </span>
        )}
        <span className="client-chip">
          <ClientMark size={36} />
          <span>{studio}</span>
        </span>
      </div>
      <div className="client-body">
        <div className="client-title">
          <h1>{view.name}</h1>
          <span>Pick your favourite photos for the {albumOf(view)}.</span>
        </div>
        <div className="client-tags">
          {view.photos !== undefined && <span className="client-tag">{photosLabel(view.photos)}</span>}
          <span className="client-tag client-tag-primary">Pick up to {formatCount(view.albumLimit)}</span>
          {view.daysLeft !== null && <span className="client-tag client-tag-tertiary">{daysLeftLabel(view.daysLeft)}</span>}
        </div>
        <ol className="client-steps">
          {STEPS.map((step, i) => (
            <li key={step}>
              <span className={`client-step client-step-${STEP_TONES[i]}`} aria-hidden="true">
                <svg width="32" height="32" viewBox="0 0 100 100">
                  <path d={COOKIE_PATH} />
                </svg>
                <span>{i + 1}</span>
              </span>
              {step}
            </li>
          ))}
        </ol>
        <span className="client-grow" />
        <button type="button" className="btn btn-filled client-cta" onClick={onStart} disabled={busy}>
          Start selecting
        </button>
        {chat && (
          <a className="client-ask" href={chat} target="_blank" rel="noreferrer">
            Questions? Message {studio}
          </a>
        )}
        <p className="client-privacy">
          Photos shared privately by {studio}.{' '}
          {branding.showMadeWith ? 'Chuno Photos hosts this gallery for them and saves only your picks.' : 'This gallery saves only your picks.'}{' '}
          <a href={`/s/${token}/privacy`}>Privacy</a>
        </p>
        {branding.showMadeWith && <span className="client-made">Made with Chuno Photos</span>}
      </div>
    </main>
  )
}

const PIN_LENGTH = 4
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del']

/** The 4-digit PIN, on a big keypad. It is sent as soon as it's complete. */
export function ClientPin({ view, token, onOpen }: { view: ClientView; token: string; onOpen: (v: ClientView) => void }) {
  const { branding } = useConfig()
  const chat = studioChat(branding.whatsapp)
  const [pin, setPin] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  // Keys can come faster than renders (fast typing, a pasted PIN, the moment
  // after a wrong one). Read the latest PIN and busy here, not a render's copy.
  const latest = useRef({ pin: '', busy: false })

  const submit = useCallback(
    async (full: string) => {
      latest.current.busy = true
      setBusy(true)
      const res = await enterPin(token, full)
      latest.current.busy = false
      setBusy(false)
      if (res.data) onOpen(res.data)
      else {
        setError(res.error)
        latest.current.pin = ''
        setPin('')
      }
    },
    [token, onOpen],
  )

  const press = useCallback(
    (key: string) => {
      const { pin, busy } = latest.current
      if (busy) return
      setError(null)
      const next = key === 'del' ? pin.slice(0, -1) : pin.length < PIN_LENGTH ? pin + key : pin
      latest.current.pin = next
      setPin(next)
      if (next.length === PIN_LENGTH && pin.length < PIN_LENGTH) void submit(next)
    },
    [submit],
  )

  // A keyboard works too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') press('del')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [press])

  return (
    <main className="client-page client-pin">
      <ClientHeader />
      <div className="client-pin-title">
        <h1>{view.name}</h1>
        <span>Enter the 4-digit PIN {branding.studioName} sent you</span>
      </div>
      <div className="client-pin-boxes" role="status" aria-label={`${pin.length} of ${PIN_LENGTH} digits entered`}>
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span key={i} className={i < pin.length ? 'filled' : i === pin.length ? 'current' : undefined}>
            {i < pin.length ? '•' : ''}
          </span>
        ))}
      </div>
      {error && (
        <p className="client-pin-error" role="alert">
          {error.error}
        </p>
      )}
      <span className="client-grow" />
      <div className="client-keypad">
        {KEYS.map((key, i) =>
          key === '' ? (
            <span key={i} />
          ) : (
            <button
              key={key}
              type="button"
              className={key === 'del' ? 'client-key-del' : undefined}
              aria-label={key === 'del' ? 'Delete' : key}
              onClick={() => press(key)}
              disabled={busy}
            >
              {key === 'del' ? '⌫' : key}
            </button>
          ),
        )}
      </div>
      {chat && (
        <a className="client-ask" href={chat} target="_blank" rel="noreferrer">
          Don't have the PIN? Ask the studio
        </a>
      )}
    </main>
  )
}

type Load = { view: ClientView } | { error: ApiError } | { notFound: true } | null

/** /s/<token> and /s/<token>/pick: the family's link. */
export function ClientLink({ token, page }: { token: string; page?: 'pick' | 'review' }) {
  const [load, setLoad] = useState<Load>(null)
  const [askPin, setAskPin] = useState(!!page)
  const [busy, setBusy] = useState(false)
  const view = load && 'view' in load ? load.view : null
  useClientTheme(view?.name ?? '')

  const fetchView = useCallback(() => {
    let live = true
    void openLink(token).then((res) => {
      if (!live) return
      if (res.data) setLoad({ view: res.data })
      else if (res.status === 404) setLoad({ notFound: true })
      else setLoad({ error: res.error })
    })
    return () => {
      live = false
    }
  }, [token])
  useEffect(fetchView, [fetchView])

  const start = async (functionId?: string) => {
    // A preview isn't a phone starting: nothing to record.
    if (view?.preview) return nav.go(pickPath(token, functionId))
    setBusy(true)
    const res = await startSelecting(token)
    setBusy(false)
    if (res.status === 204) nav.go(pickPath(token, functionId))
    else if (res.data?.state) setLoad({ view: res.data as ClientView })
    else if (res.status === 403) setAskPin(true)
    else if (res.error) setLoad({ error: res.error })
  }

  const onUnlocked = useCallback(
    (v: ClientView) => {
      setLoad({ view: v })
      if (v.state === 'open' && !page) {
        void startSelecting(token).then(() => nav.go(pickPath(token)))
      }
    },
    [token, page],
  )

  if (!load) return <main className="client-page" aria-busy="true" />
  if ('notFound' in load) return <ClientNotFound />
  if ('error' in load) {
    return (
      <Notice
        icon="link"
        title="Can't open the gallery"
        action={
          <button type="button" className="btn btn-filled client-message" onClick={() => {
              setLoad(null)
              fetchView()
            }}>
            Try again
          </button>
        }
      >
        {load.error.error}
      </Notice>
    )
  }
  const v = load.view
  const screen = clientScreen(v)
  if (!v.preview) return screen
  return (
    <div className="client-preview">
      <p className="preview-banner" role="status">
        Preview: your swipes aren't saved
      </p>
      {screen}
    </div>
  )

  function clientScreen(v: ClientView) {
    if (v.state === 'expired') return <ClientExpired view={v} />
    if (v.state === 'closed') return <ClientClosed />
    if (v.state === 'pin' && askPin) return <ClientPin view={v} token={token} onOpen={onUnlocked} />
    if (page === 'review' && (v.state === 'open' || v.state === 'submitted')) return <ClientReview token={token} view={v} />
    if (v.state === 'submitted') return v.submission?.byThisPhone ? <ClientDone token={token} view={v} /> : <ClientSentOther token={token} view={v} />
    if (page === 'pick' && v.state === 'open') {
      const query = new URLSearchParams(window.location.search)
      return <ClientSwipe token={token} view={v} startFunction={query.get('function') ?? undefined} startPhoto={query.get('photo') ?? undefined} />
    }
    if (v.state === 'open' && v.returning) return <ClientResume view={v} busy={busy} onContinue={(fn) => void start(fn)} />
    return <ClientWelcome view={v} token={token} busy={busy} onStart={v.state === 'pin' ? () => setAskPin(true) : () => void start()} />
  }
}
