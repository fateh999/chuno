import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button, Card, Chip } from '../components/ui'
import { useFeature } from '../config'
import { eventLabel } from '../galleries'
import { getJSON, nav, requestJSON, useCan } from '../session'
import { uploadApi, type UploadStatus } from '../upload/api'
import { FAIL_TEXT, type FunctionProgress, matchKey, type Progress, UploadQueue } from '../upload/queue'
import { canDecode, resizerPool, workerCount } from '../upload/resizer'
import { filesFromDrop, filesFromInput, scanFiles, type FolderCheck, type PathFile } from '../upload/scan'
import { idbStore, savedIds, snapshot, type SavedUpload } from '../upload/saved'
import { sizeText, timeLeft } from '../upload/sizes'
import { GalleryHead } from './NewGallery'

/** "5 Dec 2026" */
const longDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

const n = (x: number) => x.toLocaleString('en')
const photosText = (x: number) => `${n(x)} ${x === 1 ? 'photo' : 'photos'}`

/** One upload: a dropped folder on its way to the bucket. */
interface Run {
  check: FolderCheck
  /** This browser can't open HEIC: those photos will fail as "format not supported". */
  heicUnsupported: boolean
  progress: Progress
  startedAt: number
  /** Time since the start, at the last progress update. */
  elapsed: number
  /** Storage in use when the upload started. */
  usedBefore: number
  /** Picking up an upload the tab closed on. */
  resumed: boolean
}

/** The wavy progress line from the design: a wave up to the progress, a flat track after. */
export function WaveProgress({ value, moving }: { value: number; moving: boolean }) {
  const W = 700
  const x = Math.max(0, Math.min(1, value)) * W
  const points: string[] = []
  for (let t = 0; t <= x; t += 2) points.push(`${t.toFixed(1)} ${(moving ? 10 + 4 * Math.sin((2 * Math.PI * t) / 22) : 10).toFixed(1)}`)
  return (
    <svg className="wave" role="progressbar" aria-label="Upload progress" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100} width="100%" height="20" viewBox={`0 0 ${W} 20`} preserveAspectRatio="none">
      {x < W && <line x1={Math.min(W, x > 0 ? x + 9 : 0)} y1="10" x2={W} y2="10" stroke="var(--md-secondary-container)" strokeWidth="4" strokeLinecap="round" />}
      {points.length > 1 && <path d={`M${points.join(' L')}`} fill="none" stroke="var(--md-primary)" strokeWidth="4" strokeLinecap="round" />}
    </svg>
  )
}

function functionChip(f: FunctionProgress) {
  if (f.done === f.total) return <Chip tone="success">Done</Chip>
  if (f.failed && f.done + f.failed === f.total) return <Chip tone="error">{n(f.failed)} failed</Chip>
  if (f.done === 0) return <Chip tone="neutral">Waiting</Chip>
  return <Chip tone="primary">{Math.floor((f.done / f.total) * 100)}%</Chip>
}

function FunctionRows({ functions }: { functions: FunctionProgress[] }) {
  return (
    <ul className="fn-list">
      {functions.map((f) => (
        <li key={f.name} className="fn-row">
          <div className="fn-head">
            <span>
              <b>{f.name}</b> <span className="fn-count">{`${n(f.done)} of ${n(f.total)}`}</span>
            </span>
            {functionChip(f)}
          </div>
          <div className="fn-bar">
            <div className={f.done === f.total ? 'fn-bar-done' : undefined} style={{ width: `${(f.done / f.total) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

/** How much of a saved upload is in: the server's word, or what this browser saw if that's more. */
function savedDone(saved: SavedUpload, uploaded: UploadStatus['uploaded']) {
  const there = new Set(uploaded.map((u) => matchKey(u.function, u.filename, u.bytes)))
  return Math.max(saved.done, saved.photos.filter((p) => there.has(p.key)).length)
}

/** What a folder dropped again skipped. */
function skippedText(p: Progress, resumed: boolean) {
  if (resumed) return `Picked up where it stopped: ${photosText(p.skipped)} ${p.skipped === 1 ? 'was' : 'were'} already uploaded.`
  if (p.skipped === p.total) return `Nothing new to upload: ${p.total === 1 ? 'this photo is' : `all ${photosText(p.total)} in this folder are`} already in the gallery.`
  return `Skipped ${photosText(p.skipped)} already in the gallery.`
}

const RAW_NOTE = "RAW files (.CR3, .NEF, .ARW) can't be opened in the browser. If some photos only exist as RAW, export them as JPEG and drop the folder again."
const HEIC_NOTE = "This browser can't open HEIC photos. Open Chuno Photos in Safari to upload them, or export them as JPEG."

function FolderCheckCard({ check, heicUnsupported }: { check: FolderCheck; heicUnsupported: boolean }) {
  const rows: [string, number][] = [['JPEG photos', check.jpeg]]
  if (check.heic) rows.push(['HEIC photos', check.heic])
  if (check.raw) rows.push(['RAW files skipped', check.raw])
  if (check.other) rows.push(['Other files skipped', check.other])
  return (
    <Card title="Folder check" tight>
      <ul className="check-rows">
        {rows.map(([label, count]) => (
          <li key={label}>
            <span>{label}</span>
            <b>{n(count)}</b>
          </li>
        ))}
      </ul>
      {check.raw > 0 && <span className="muted">{RAW_NOTE}</span>}
      {heicUnsupported && <span className="muted">{HEIC_NOTE}</span>}
    </Card>
  )
}

function FailedCard({ failed, onRetry, retrying }: { failed: Progress['failed']; onRetry: () => void; retrying: boolean }) {
  const shown = failed.slice(0, 8)
  return (
    <Card tight>
      <div className="failed-head">
        <span className="failed-mark">!</span>
        <h2>{failed.length === 1 ? '1 photo failed' : `${n(failed.length)} photos failed`}</h2>
      </div>
      <span className="failed-list">
        {shown.map((f, i) => (
          <span key={i}>{`${f.filename} · ${FAIL_TEXT[f.reason]}`}</span>
        ))}
        {failed.length > shown.length && <span>{`and ${n(failed.length - shown.length)} more`}</span>}
      </span>
      <Button variant="tonal" className="btn-retry" disabled={retrying} onClick={onRetry}>
        Retry failed
      </Button>
    </Card>
  )
}

/** Storage: what this upload added (none before an upload starts) and the total. */
function StorageCard({ added, used, limitGB }: { added?: number; used: number; limitGB: number }) {
  // When the server fixes the storage, the studio may not be the one paying for it.
  const ownBill = useFeature('storageSettingsEditable')
  const total = limitGB ? `${sizeText(used)} of ${n(limitGB)} GB used.` : `${sizeText(used)} used in total.`
  return (
    <Card title="Storage" tight>
      {added === undefined ? (
        <span className="storage-added">
          <b>{sizeText(used)}</b> used{limitGB ? ` of ${n(limitGB)} GB` : ''}
        </span>
      ) : (
        <span className="storage-added">
          <b>+{sizeText(added)}</b> to your bucket
        </span>
      )}
      {(added !== undefined || ownBill) && (
        <span className="muted">
          {added !== undefined && `${total} `}
          {ownBill && 'Your storage provider bills you directly.'}
        </span>
      )}
    </Card>
  )
}

/** /galleries/<id>/upload: drop the event folder; the browser resizes and uploads every photo straight to the bucket. */
export function GalleryUpload({ id, onLogout }: { id: string; onLogout: () => void }) {
  const [status, setStatus] = useState<UploadStatus | null>(null)
  const [error, setError] = useState('')
  const [run, setRun] = useState<Run | null>(null)
  const [notice, setNotice] = useState('')
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const queue = useRef<{ q: UploadQueue; close: () => void; driving: boolean; folder: string } | null>(null)
  const [retrying, setRetrying] = useState(false)
  // The upload this gallery's tab closed on, saved in this browser.
  const store = useMemo(() => idbStore(), [])
  const [saved, setSaved] = useState<SavedUpload | null>(null)
  const lastSave = useRef(0)
  // Under way or paused: not finished and not stopped by the server.
  const running = !!run && !run.progress.finished && !run.progress.blocked
  const paused = running && run.progress.paused
  const canShare = useCan('galleries.manage')
  const [sharing, setSharing] = useState(false)

  // "Share links": the photos are in, so the link can go out. Sharing starts the expiry clock; the gallery page has the link.
  async function share() {
    setSharing(true)
    const res = await requestJSON(`/api/galleries/${encodeURIComponent(id)}/share`)
    setSharing(false)
    if (res.error) setNotice(res.error.error)
    else nav.go(`/galleries/${id}`)
  }

  const load = useCallback(
    () =>
      getJSON<UploadStatus>(`/api/galleries/${encodeURIComponent(id)}/upload`).then((res) => {
        if ('data' in res) setStatus(res.data)
        else setError(res.error.error)
      }),
    [id],
  )
  useEffect(() => {
    void load()
    void store.load(id).then((s) => setSaved(s && s.done < s.total ? s : null))
  }, [load, store, id])

  // Closing the tab: save where it got to.
  useEffect(() => {
    const save = () => persist(true)
    window.addEventListener('pagehide', save)
    return () => window.removeEventListener('pagehide', save)
  })

  /** Saves where the queue stands. A finished upload is forgotten unless a photo failed for the connection: retrying can't open an unreadable file. */
  function persist(now = false) {
    const cur = queue.current
    if (!cur || (!now && Date.now() - lastSave.current < 2000)) return
    lastSave.current = Date.now()
    const p = cur.q.progress()
    if (p.finished && !p.failed.some((f) => f.reason === 'connection')) void store.clear(id)
    else void store.save(snapshot(id, cur.folder, cur.q))
  }

  // Closing the tab stops the upload: ask first.
  useEffect(() => {
    if (!running || paused) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [running, paused])

  async function start(files: PathFile[]) {
    if (!status || running) return
    const scan = scanFiles(files)
    const photos = scan.photos
    // HEIC opens in Safari only. Elsewhere each HEIC photo fails as "format not supported"; say why up front.
    const heic = photos.find((p) => p.kind === 'heic')
    const heicUnsupported = !!heic && !(await canDecode(heic.file))
    if (!photos.length) {
      setRun(null)
      setNotice(files.length ? 'There are no JPEG or HEIC photos in this folder.' : 'That folder is empty.')
      return
    }
    setNotice('')
    const pool = resizerPool(workerCount())
    let timer: ReturnType<typeof setTimeout> | undefined
    const q: UploadQueue = new UploadQueue(photos, {
      sizes: status.sizes,
      resize: pool.resize,
      api: uploadApi(id),
      workers: workerCount(),
      uploaded: status.uploaded.map((u) => matchKey(u.function, u.filename, u.bytes)),
      // Picking up after the tab closed: photos cut off mid-upload keep their ids.
      ids: savedIds(saved ?? undefined),
      onChange: () => {
        timer ??= setTimeout(() => {
          timer = undefined
          setRun((r) => r && { ...r, progress: q.progress(), elapsed: Date.now() - r.startedAt })
          persist()
        }, 150)
      },
    })
    const folder = files[0].path.split('/')[0] || 'Photos'
    const resumed = !!saved && saved.folder === folder
    setSaved(null)
    queue.current = { q, close: pool.close, driving: false, folder }
    persist(true)
    setRun({ check: scan.check, heicUnsupported, progress: q.progress(), startedAt: Date.now(), elapsed: 0, usedBefore: status.usedBytes, resumed })
    await drive(() => q.run())
  }

  /** Runs the queue until it settles (done, stopped or paused), then shows where it stands. */
  async function drive(go: (q: UploadQueue) => Promise<void>) {
    const cur = queue.current
    if (!cur || cur.driving) return
    cur.driving = true
    await go(cur.q)
    cur.driving = false
    const p = cur.q.progress()
    // The workers hold memory: let them go while nothing runs. They start again on the next photo.
    cur.close()
    persist(true)
    setRun((r) => r && { ...r, progress: p })
    if (!p.paused) await load()
  }

  /** "Retry failed": photos the server has since got count as done, the rest go round again. */
  async function retryFailed() {
    const cur = queue.current
    if (!cur) return
    setRetrying(true)
    const res = await getJSON<UploadStatus>(`/api/galleries/${encodeURIComponent(id)}/upload`)
    setRetrying(false)
    const keys = 'data' in res ? res.data.uploaded.map((u) => matchKey(u.function, u.filename, u.bytes)) : []
    cur.q.retry(keys)
    setRun((r) => r && { ...r, progress: cur.q.progress() })
    // Already running: the queue picks them up. Otherwise start it.
    await drive((q) => q.resume())
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void filesFromDrop(e.dataTransfer.items).then(start)
  }

  const g = status?.gallery
  const p = run?.progress
  let sub: string | undefined
  if (g && p && running) sub = `${eventLabel(g.eventType)} · ${paused ? 'paused' : 'uploading'} ${photosText(p.total)}`
  else if (g) sub = `${eventLabel(g.eventType)} · ${longDate(g.eventDate)} · ${g.photos ? photosText(g.photos) : 'No photos yet'}`

  const picker = (
    <input
      ref={input}
      type="file"
      hidden
      multiple
      // Folder picking: every browser supports this attribute, React doesn't type it.
      {...{ webkitdirectory: '' }}
      onChange={(e) => {
        if (e.target.files) void start(filesFromInput(e.target.files))
        e.target.value = ''
      }}
    />
  )

  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <div className="page-head-row">
        <GalleryHead title={g?.name ?? (error ? 'Gallery not found' : '')} sub={sub} />
        <div className="page-head-actions">
          {running && (
            <Button
              variant="outlined"
              className="btn-medium"
              onClick={() => {
                const cur = queue.current
                if (!cur) return
                if (paused) void drive((q) => q.resume())
                else {
                  cur.q.pause()
                  persist(true)
                }
                // Time left counts time spent uploading, not paused.
                setRun((r) => r && { ...r, progress: cur.q.progress(), startedAt: Date.now() - r.elapsed })
              }}
            >
              {paused ? 'Resume' : 'Pause'}
            </Button>
          )}
          {p && !running && (
            <Button variant="tonal" className="btn-medium" icon="upload" disabled={!!status?.blocked} onClick={() => input.current?.click()}>
              Add another folder
            </Button>
          )}
          {canShare && g && g.status !== 'closed' && (
            <Button variant="tonal" className="btn-medium" disabled={running || sharing || !g.photos} onClick={() => void share()}>
              Share links
            </Button>
          )}
        </div>
      </div>
      {notice && run && (
        <p role="alert" className="form-notice">
          {notice}
        </p>
      )}
      {picker}
      {status && !run && (
        <div className="split">
          <div className="split-main">
            <section
              className={`card drop-zone${dragging ? ' drop-zone-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <span className="empty-art">
                <svg aria-hidden="true" width="140" height="140" viewBox="0 0 100 100">
                  <path d={COOKIE_PATH} fill="var(--md-primary-container)" />
                </svg>
                <span>
                  <Icon name="upload" size={56} strokeWidth={1.6} />
                </span>
              </span>
              {saved ? (
                <>
                  <h2>Pick up where you stopped</h2>
                  <p>{`${n(savedDone(saved, status.uploaded))} of ${photosText(saved.total)} from “${saved.folder}” are uploaded. Choose the same folder to upload the rest: photos already in the gallery are skipped.`}</p>
                </>
              ) : (
                <>
                  <h2>Drop the event folder here</h2>
                  <p>Each subfolder becomes a function. Photos are resized on your computer and go straight to your storage.</p>
                </>
              )}
              {(status.blocked || notice) && (
                <p role="alert" className="form-notice">
                  {status.blocked || notice}
                </p>
              )}
              <Button icon="upload" disabled={!!status.blocked} onClick={() => input.current?.click()}>
                Choose folder
              </Button>
              {saved && (
                <Button
                  variant="text"
                  onClick={() => {
                    void store.clear(id)
                    setSaved(null)
                  }}
                >
                  Start over
                </Button>
              )}
            </section>
          </div>
          <aside className="split-side">
            <StorageCard used={status.usedBytes} limitGB={status.limitGB} />
          </aside>
        </div>
      )}
      {status && run && p && (
        <div className="split">
          <div className="split-main">
            <section className="card upload-card">
              <div className="upload-count">
                <span>
                  <b>{n(p.done)}</b> of {n(p.total)} uploaded
                </span>
                <span className="upload-left">
                  {paused ? 'Paused' : running ? `${timeLeft(p.done - p.skipped, p.total - p.skipped, run.elapsed)} · keep this tab open` : p.blocked ? 'Stopped' : p.failed.length ? 'Finished' : 'All done'}
                </span>
              </div>
              <WaveProgress value={p.total ? p.done / p.total : 0} moving={running && !paused} />
              {p.blocked && (
                <p role="alert" className="form-notice">
                  {p.blocked}
                </p>
              )}
              {p.skipped > 0 && <span className="muted">{skippedText(p, run.resumed)}</span>}
              {(p.done > p.skipped || running) && (
                <span className="muted">
                  {[p.done > p.skipped && `Resized on your computer: ${sizeText(p.uploadedBytes)} instead of ${sizeText(p.originalBytes)}.`, running && 'If the tab closes, it picks up where it stopped.']
                    .filter(Boolean)
                    .join(' ')}
                </span>
              )}
              <FunctionRows functions={p.functions} />
            </section>
          </div>
          <aside className="split-side">
            {p.failed.length > 0 && <FailedCard failed={p.failed} retrying={retrying} onRetry={() => void retryFailed()} />}
            <FolderCheckCard check={run.check} heicUnsupported={run.heicUnsupported} />
            <StorageCard added={p.uploadedBytes} used={running ? run.usedBefore + p.uploadedBytes : status.usedBytes} limitGB={status.limitGB} />
          </aside>
        </div>
      )}
    </AppShell>
  )
}
