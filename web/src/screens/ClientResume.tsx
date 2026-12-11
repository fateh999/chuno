import { COOKIE_PATH } from '../components/cookie'
import { currentFunction, daysLeftLabel, formatCount, type ClientFunction, type ClientView } from '../client'
import { ClientHeader } from './ClientLink'

const WAVE_WIDTH = 310

/** The picks bar: a wavy line for the part picked, a flat track for the rest. */
function PicksBar({ share }: { share: number }) {
  const end = Math.round(Math.min(1, Math.max(0, share)) * WAVE_WIDTH)
  const points: string[] = []
  for (let x = 0; x <= end; x += 2) points.push(`${x === 0 ? 'M' : 'L'}${x} ${(8 + 3 * Math.sin((x / 18) * 2 * Math.PI)).toFixed(1)}`)
  return (
    <svg aria-hidden="true" width="100%" height="16" viewBox={`0 0 ${WAVE_WIDTH} 16`} preserveAspectRatio="none">
      <line x1={end} y1="8" x2={WAVE_WIDTH} y2="8" stroke="var(--md-secondary-container)" strokeWidth="4" strokeLinecap="round" />
      {end > 0 && <path d={points.join(' ')} fill="none" stroke="var(--md-primary)" strokeWidth="4" strokeLinecap="round" />}
    </svg>
  )
}

function FunctionRow({ fn, current }: { fn: ClientFunction; current: boolean }) {
  const done = fn.photos > 0 && fn.seen >= fn.photos
  const share = fn.photos ? Math.min(100, Math.round((fn.seen / fn.photos) * 100)) : 0
  return (
    <li className={done ? 'done' : undefined}>
      <div>
        <span>
          <b>{fn.name}</b>
          <span>
            {formatCount(fn.seen)} of {formatCount(fn.photos)} seen
          </span>
        </span>
        {done ? (
          <svg role="img" aria-label="Done" width="28" height="28" viewBox="0 0 100 100">
            <path d={COOKIE_PATH} fill="var(--md-success)" />
            <path d="M33 51l11 11 23-24" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : current ? (
          <span className="client-tag client-tag-strong">Continue</span>
        ) : (
          <span className="client-fn-state">{fn.seen ? 'Started' : 'Not started'}</span>
        )}
      </div>
      <span className="client-fn-bar">
        <span style={{ width: `${share}%` }} />
      </span>
    </li>
  )
}

/**
 * Welcome back, for a phone that started selecting before: picks so far
 * (over every phone) and each function's progress. Picks and progress are 0
 * until swiping (#18) records them.
 */
export function ClientResume({ view, onContinue, busy }: { view: ClientView; onContinue: (functionId?: string) => void; busy?: boolean }) {
  const fns = view.functions ?? []
  const current = currentFunction(fns)
  const picks = view.picks ?? 0
  return (
    <main className="client-page client-resume">
      <ClientHeader>
        {view.daysLeft !== null && <span className="client-tag client-tag-tertiary">{daysLeftLabel(view.daysLeft)}</span>}
      </ClientHeader>
      <div className="client-title client-resume-title">
        <h1>Welcome back</h1>
        <span>Pick up where you left off.</span>
      </div>
      <div className="client-picks">
        <span>
          <b>{formatCount(picks)}</b> of {formatCount(view.albumLimit)} picked
        </span>
        <PicksBar share={picks / view.albumLimit} />
      </div>
      <ul className="client-fns" aria-label="Functions">
        {fns.map((fn) => (
          <FunctionRow key={fn.id} fn={fn} current={fn === current} />
        ))}
      </ul>
      <span className="client-grow" />
      <button type="button" className="btn btn-filled client-cta" disabled={busy} onClick={() => onContinue(current?.id)}>
        {current ? `Continue with ${current.name}` : 'Continue'}
      </button>
    </main>
  )
}
