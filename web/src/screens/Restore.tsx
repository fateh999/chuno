import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { dayAndTime, fileSize, type BackupFile } from '../backups'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button, Card, Field } from '../components/ui'
import { getJSON, nav, requestJSON, type ApiError } from '../session'

/** One radio row per backup, newest first. Arrow keys move the pick. */
export function BackupList({
  backups,
  picked,
  onPick,
}: {
  backups: BackupFile[]
  picked: string
  onPick: (key: string) => void
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const i = backups.findIndex((b) => b.key === picked)
    const next = backups[(i + step + backups.length) % backups.length]
    onPick(next.key)
    e.currentTarget.querySelector<HTMLElement>(`[data-key="${next.key}"]`)?.focus()
  }
  return (
    <div role="radiogroup" aria-label="Backups" className="backup-list" onKeyDown={onKeyDown}>
      {backups.map((b) => (
        <button
          key={b.key}
          type="button"
          role="radio"
          data-key={b.key}
          aria-checked={b.key === picked}
          tabIndex={b.key === picked ? 0 : -1}
          className="backup-row"
          onClick={() => onPick(b.key)}
        >
          <span className="backup-dot" aria-hidden="true" />
          <span className="backup-row-text">
            <b>{dayAndTime(b.createdAt)}</b>
            <span>{fileSize(b.bytes)}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

const WARNINGS: [string, string, string][] = [
  [
    'Anything changed after the backup time is lost, including client picks.',
    'var(--md-primary-container)',
    'var(--md-on-primary-container)',
  ],
  [
    'We save a backup of right now first, so you can undo.',
    'var(--md-secondary-container)',
    'var(--md-on-secondary-container)',
  ],
  [
    "Photos in your bucket aren't touched. Only the database is restored.",
    'var(--md-tertiary-container)',
    'var(--md-on-tertiary-container)',
  ],
]

/** The last step: type RESTORE. Esc or Cancel closes it. */
function ConfirmRestore({ backup, when, onClose }: { backup: string; when: string; onClose: () => void }) {
  const titleId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [word, setWord] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => input.current?.focus(), [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const res = await requestJSON('/api/backups/restore', { key: backup, confirm: word })
    // Everyone is logged out now, this device too.
    if (!res.error || res.status === 401) return nav.go('/login')
    setBusy(false)
    setError(res.error)
  }

  return (
    <div className="dialog-scrim" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="dialog restore-dialog"
        onSubmit={submit}
        onKeyDown={(e) => e.key === 'Escape' && !busy && onClose()}
        noValidate
      >
        <span className="restore-dialog-mark" aria-hidden="true">
          <svg width="56" height="56" viewBox="0 0 100 100">
            <path d={COOKIE_PATH} fill="var(--md-error-container)" />
          </svg>
          <span>!</span>
        </span>
        <h2 id={titleId}>Restore {when}?</h2>
        <p className="restore-dialog-text">Changes made after this time will be lost. Everyone is logged out.</p>
        <Field
          ref={input}
          label="Type RESTORE to confirm"
          placeholder="RESTORE"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={word}
          onChange={(e) => setWord(e.target.value)}
          error={error?.field === 'confirm' ? error.error : undefined}
        />
        {error && error.field !== 'confirm' && (
          <p role="alert" className="form-error">
            {error.error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="button" variant="text" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={busy || word.trim() !== 'RESTORE'}>
            {busy ? 'Restoring…' : 'Restore'}
          </Button>
        </div>
      </form>
    </div>
  )
}

/** Settings → Storage → Restore a backup. Owner only. */
export function Restore({ onLogout }: { onLogout: () => void }) {
  const [backups, setBackups] = useState<BackupFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState('')
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    let live = true
    void getJSON<{ backups: BackupFile[] }>('/api/backups/files').then((res) => {
      if (!live) return
      if ('error' in res) {
        if (res.error.status === 401) return nav.go('/login')
        setError(res.error.error)
        return
      }
      setBackups(res.data.backups)
      setPicked(res.data.backups[0]?.key ?? '')
    })
    return () => {
      live = false
    }
  }, [])
  const pick = backups?.find((b) => b.key === picked)
  const when = pick ? dayAndTime(pick.createdAt) : ''

  return (
    <AppShell active="settings" onLogout={onLogout}>
      <div className="page-head">
        <a className="page-back" href="/settings/storage">
          <Icon name="back" size={18} />
          Storage
        </a>
        <h1 className="page-title page-title-44">Restore a backup</h1>
        <span className="page-sub">Puts galleries, selections, team and settings back to how they were at that time.</span>
      </div>
      <div className="split">
        <div className="split-main">
          <Card title="Pick a backup">
            {error ? (
              <p role="alert" className="form-error">
                {error}
              </p>
            ) : backups && backups.length === 0 ? (
              <span className="storage-how">There's no backup in this bucket yet.</span>
            ) : backups ? (
              <BackupList backups={backups} picked={picked} onPick={setPicked} />
            ) : null}
            <span className="muted">The last 14 nights are kept in your bucket.</span>
          </Card>
        </div>
        <aside className="split-side">
          <Card title="Before you restore" tight>
            <ol className="restore-steps">
              {WARNINGS.map(([text, fill, color], i) => (
                <li key={text}>
                  <span className="setup-step-badge" style={{ color }}>
                    <svg aria-hidden="true" width="28" height="28" viewBox="0 0 100 100">
                      <path d={COOKIE_PATH} fill={fill} />
                    </svg>
                    <span>{i + 1}</span>
                  </span>
                  {text}
                </li>
              ))}
            </ol>
            <Button disabled={!pick} onClick={() => setConfirming(true)}>
              {pick ? `Restore ${when}` : 'Restore'}
            </Button>
          </Card>
        </aside>
      </div>
      {confirming && pick && (
        <ConfirmRestore backup={pick.key} when={when} onClose={() => setConfirming(false)} />
      )}
    </AppShell>
  )
}
