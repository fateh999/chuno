import { useState, type FormEvent } from 'react'
import { backupSummary, dayAndTime, type SetupBackups } from '../backups'
import { useFeature } from '../config'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { Button, Chip, Field } from '../components/ui'
import { nav, requestJSON, type ApiError } from '../session'
import { BackupList } from './Restore'

const EMPTY = { code: '', endpoint: '', bucket: '', accessKeyId: '', secretAccessKey: '' }

/** "Latest: today, 2:00 AM" */
const latestLine = (iso: string) => {
  const when = dayAndTime(iso)
  return `Latest: ${when.charAt(0).toLowerCase()}${when.slice(1)}`
}

/**
 * First run, moving or recovering: the setup code and the bucket where the
 * backups are, then restore. With S3_* set, the bucket comes from the
 * install and only the code is asked for.
 */
export function SetupRestore() {
  const installStorage = useFeature('installStorage')
  const [values, setValues] = useState(EMPTY)
  const [found, setFound] = useState<SetupBackups | null>(null)
  const [picked, setPicked] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  const field = (name: keyof typeof EMPTY) => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => {
      setValues((v) => ({ ...v, [name]: e.target.value }))
      // Other details: look again before restoring.
      setFound(null)
    },
    error: error?.field === name ? error.error : undefined,
  })

  const body = () => (installStorage ? { code: values.code } : values)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    if (!found) {
      const res = await requestJSON<SetupBackups>('/api/setup/backups', body())
      setBusy(false)
      if (res.error) return setError(res.error)
      setFound(res.data)
      setPicked(res.data.backups[0]?.key ?? '')
      return
    }
    const res = await requestJSON('/api/setup/restore', { ...body(), key: picked })
    if (!res.error) return nav.go('/login')
    setBusy(false)
    setError(res.error)
  }

  const latest = found?.backups[0]
  const pick = found?.backups.find((b) => b.key === picked)
  const action = !found ? 'Find backups' : pick && pick !== latest ? `Restore ${dayAndTime(pick.createdAt)}` : 'Restore latest backup'
  const formError = error && !error.field ? error.error : null

  return (
    <main className="auth-page">
      <div className="auth-card auth-card-restore">
        <a className="page-back" href="/setup">
          <Icon name="back" size={18} />
          Back to setup
        </a>
        <h1 className="auth-title auth-title-restore">Restore your studio</h1>
        <span className="auth-lead">
          Moving to a new server or lost your database? Connect the bucket where your backups are saved.
        </span>
        <form className="auth-form" onSubmit={submit} noValidate>
          <Field label="Setup code" placeholder="From the server logs" autoComplete="off" autoCapitalize="characters" spellCheck={false} {...field('code')} />
          {installStorage ? (
            <span className="muted">Your backups are read from the storage set up during install.</span>
          ) : (
            <>
              <Field label="Bucket endpoint" type="url" placeholder="https://…r2.cloudflarestorage.com" autoComplete="off" spellCheck={false} {...field('endpoint')} />
              <Field label="Bucket" placeholder="friendstudios-photos" autoComplete="off" spellCheck={false} {...field('bucket')} />
              <div className="field-row field-row-tight">
                <Field label="Access key ID" autoComplete="off" spellCheck={false} {...field('accessKeyId')} />
                <Field label="Secret key" type="password" autoComplete="new-password" {...field('secretAccessKey')} />
              </div>
            </>
          )}
          {found && latest && (
            <div className="setup-found" aria-label="Backups found" role="region">
              <span className="setup-found-head">
                <b>
                  Found {found.backups.length} {found.backups.length === 1 ? 'backup' : 'backups'}
                </b>
                {found.bucket && <Chip tone="neutral">{found.bucket}</Chip>}
              </span>
              <span className="setup-found-latest">
                <svg aria-hidden="true" width="28" height="28" viewBox="0 0 100 100">
                  <path d={COOKIE_PATH} fill="var(--md-primary)" />
                  <path d="M33 51l11 11 23-24" fill="none" stroke="var(--md-on-primary)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>
                  <b>{latestLine(latest.createdAt)}</b>
                  {found.latest && (
                    <>
                      <br />
                      <span className="muted-inline">{backupSummary(found.latest)}</span>
                    </>
                  )}
                </span>
              </span>
              {found.backups.length > 1 &&
                (choosing ? (
                  <BackupList backups={found.backups} picked={picked} onPick={setPicked} />
                ) : (
                  <button type="button" className="auth-link setup-found-more" onClick={() => setChoosing(true)}>
                    Pick another backup
                  </button>
                ))}
            </div>
          )}
          {formError && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <Button type="submit" className="auth-submit" disabled={busy}>
            {busy && found ? 'Restoring…' : action}
          </Button>
        </form>
        <span className="auth-foot">After restoring, log in with your old email and password.</span>
      </div>
    </main>
  )
}
