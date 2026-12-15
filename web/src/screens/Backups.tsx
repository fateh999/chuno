import { useEffect, useState } from 'react'
import { Button, Chip, Switch } from '../components/ui'
import { dayAndTime, fileSize, type BackupDownload, type BackupStatus } from '../backups'
import { getJSON, nav, requestJSON, type ApiResult } from '../session'

/** How often the card checks on a backup that is running. */
const POLL_MS = 1500

/** The Backups card on the Storage page. Shown only when BACKUPS_ENABLED is on. */
export function BackupsCard() {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Load on open; then, while a backup runs, check again every POLL_MS.
  useEffect(() => {
    if (status && !status.running) return
    let live = true
    const t = setTimeout(
      () =>
        void getJSON<BackupStatus>('/api/backups').then((res) => {
          if (!live) return
          if ('error' in res) {
            if (res.error.status === 401) return nav.go('/login')
            setError(res.error.error)
            return
          }
          setStatus(res.data)
        }),
      status ? POLL_MS : 0,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [status])

  /** Sends a change and shows the new status, or the error. */
  const act = async (call: Promise<ApiResult<BackupStatus>>) => {
    setBusy(true)
    setError(null)
    const res = await call
    setBusy(false)
    if (res.error) {
      if (res.status === 401) return nav.go('/login')
      setError(res.error.error)
      return
    }
    setStatus(res.data)
  }
  const download = async () => {
    setBusy(true)
    setError(null)
    const res = await requestJSON<BackupDownload>('/api/backups/latest', undefined, 'GET')
    setBusy(false)
    if (res.error) {
      if (res.status === 401) return nav.go('/login')
      setError(res.error.error)
      return
    }
    // A short-lived link straight to the bucket; it downloads, so the page stays.
    nav.go(res.data.url)
  }

  if (!status) {
    return error ? (
      <p role="alert" className="form-error">
        {error}
      </p>
    ) : null
  }
  const chip = status.error ? (
    <Chip tone="error">Failing</Chip>
  ) : status.on ? (
    <Chip tone="success">On</Chip>
  ) : (
    <Chip tone="neutral">Off</Chip>
  )
  return (
    <section className="card backups-card" aria-label="Backups">
      <div className="card-head">
        <h2>Backups</h2>
        {chip}
      </div>
      <span className="storage-how">
        Every night your galleries, selections and settings are saved to your bucket. The last 14 are kept.
      </span>
      {status.error && (
        <div className="storage-error" role="alert">
          <b>Backup failed</b>
          {status.failedAt && ` (${dayAndTime(status.failedAt)})`}. {status.error} Chuno Photos will try again.
        </div>
      )}
      <div className="backup-facts">
        <div>
          <span>Last backup</span>
          <b>{status.lastBackupAt ? dayAndTime(status.lastBackupAt) : 'None yet'}</b>
        </div>
        <div>
          <span>Size</span>
          <b>{status.lastBackupAt ? fileSize(status.lastBackupBytes) : '–'}</b>
        </div>
      </div>
      <Switch
        label="Back up every night"
        description="At 2 AM, server time."
        checked={status.on}
        onChange={(on) => void act(requestJSON<BackupStatus>('/api/backups', { on }, 'PUT'))}
      />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="storage-actions">
        <Button
          variant="tonal"
          small
          disabled={busy || status.running}
          onClick={() => void act(requestJSON<BackupStatus>('/api/backups/run'))}
        >
          {status.running ? 'Backing up…' : 'Back up now'}
        </Button>
        <Button variant="outlined" small href="/settings/storage/restore">
          Restore…
        </Button>
        <Button variant="text" small disabled={busy || !status.lastBackupAt} onClick={() => void download()}>
          Download latest
        </Button>
      </div>
    </section>
  )
}
