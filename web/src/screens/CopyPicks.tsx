import { useEffect, useRef, useState, type ReactNode } from 'react'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { AppShell } from '../components/navigation'
import { Button } from '../components/ui'
import {
  canCopyToFolder,
  checkOutside,
  chooseFolder,
  copyJobs,
  isEmpty,
  matchPicks,
  missingCSV,
  picksToCopy,
  planJobs,
  scanSource,
  type DirHandle,
  type ExportPick,
  type Progress,
  type SourceScan,
  type Summary,
} from '../copyPicks'
import { chipFor, type GalleryPage as Page } from '../galleries'
import { getJSON } from '../session'
import { sizeText, timeLeft } from '../upload/sizes'

const n = (x: number) => x.toLocaleString('en')
const plural = (x: number, one: string, many: string) => `${n(x)} ${x === 1 ? one : many}`
const api = (id: string) => `/api/galleries/${encodeURIComponent(id)}`

/** The note for browsers that can't write to a folder (CopyPicks design, last panel). */
export const UNSUPPORTED_NOTE = 'Open this page in Chrome or Edge on a computer to copy picks automatically.'

function Cookie({ size, children }: { size: number; children?: ReactNode }) {
  return (
    <span className="copy-cookie" style={{ width: size, height: size }}>
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 100 100">
        <path d={COOKIE_PATH} />
      </svg>
      {children}
    </span>
  )
}

function StepHead({ step, title }: { step: number; title: string }) {
  return (
    <span className="copy-step-head">
      <Cookie size={32}>{step}</Cookie>
      <h2>{title}</h2>
    </span>
  )
}

function FolderTile(props: { label: string; name: string; sub: string; chosen: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <div className="copy-folder">
      <span className="copy-label">{props.label}</span>
      <button type="button" className="copy-folder-tile" disabled={props.disabled} onClick={props.onClick}>
        <Icon name="folder" />
        <span>
          <b>{props.name}</b>
          <span>{props.sub}</span>
        </span>
        {props.chosen && (
          <svg className="copy-folder-check" aria-hidden="true" width="24" height="24" viewBox="0 0 100 100">
            <path d={COOKIE_PATH} />
            <path d="M33 51l11 11 23-24" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
    </div>
  )
}

function download(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** Adds a "Copy missing" run to the summary before it. */
const merge = (a: Summary, b: Summary): Summary => ({
  copied: a.copied + b.copied,
  skipped: a.skipped + b.skipped,
  rawCopied: a.rawCopied + b.rawCopied,
  moved: a.moved + b.moved,
  failed: [...a.failed, ...b.failed],
  missing: b.missing,
  stopped: b.stopped,
})

/** /galleries/<id>/copy: copy the picked originals from the event folder into another folder, in the browser. */
export function CopyPicks({ id, onLogout }: { id: string; onLogout: () => void }) {
  const supported = canCopyToFolder()
  const [page, setPage] = useState<Page | null>(null)
  const [picks, setPicks] = useState<ExportPick[] | null>(null)
  const [error, setError] = useState('')
  const [source, setSource] = useState<SourceScan | 'reading' | null>(null)
  const [dest, setDest] = useState<{ handle: DirHandle; empty: boolean } | null>(null)
  const [problem, setProblem] = useState('')
  const [keepFunctions, setKeepFunctions] = useState(true)
  const [raw, setRaw] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  /** "about 2 min left" */
  const [left, setLeft] = useState('')
  const [summary, setSummary] = useState<Summary | null>(null)
  const [running, setRunning] = useState(false)
  const stop = useRef<AbortController | null>(null)
  // Destination names already planned, for "Copy missing" into the same folder.
  const taken = useRef(new Set<string>())

  useEffect(() => {
    void getJSON<Page>(api(id)).then((res) => ('data' in res ? setPage(res.data) : setError(res.error.error)))
    void getJSON<{ picks: ExportPick[] }>(`${api(id)}/export.json`).then((res) => ('data' in res ? setPicks(picksToCopy(res.data.picks)) : setError(res.error.error)))
  }, [id])

  // Closing the tab mid-copy stops it: ask first.
  useEffect(() => {
    if (!running) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [running])

  const scan = source && source !== 'reading' ? source : null
  const fail = (e: unknown) => setProblem(e instanceof Error ? e.message : String(e))

  /** Asks for the event folder (read only) and reads it; null when the picker is closed. */
  async function pickSource(onReading = () => {}): Promise<SourceScan | null> {
    const h = await chooseFolder({ id: 'chuno-event-folder', mode: 'read' })
    if (!h) return null
    if (dest) await checkOutside(h, dest.handle)
    onReading()
    return scanSource(h)
  }

  async function chooseSource() {
    setProblem('')
    const before = source
    try {
      setSource((await pickSource(() => setSource('reading'))) ?? before)
    } catch (e) {
      setSource(before)
      fail(e)
    }
  }

  async function chooseDest() {
    setProblem('')
    try {
      const h = await chooseFolder({ id: 'chuno-album-picks', mode: 'readwrite', startIn: scan?.root })
      if (!h) return
      if (scan) await checkOutside(scan.root, h)
      taken.current = new Set()
      setSummary(null)
      setDest({ handle: h, empty: await isEmpty(h) })
    } catch (e) {
      fail(e)
    }
  }

  async function copy(list: ExportPick[], from: SourceScan, before: Summary | null) {
    if (!dest) return
    const ctl = new AbortController()
    stop.current = ctl
    setProblem('')
    setRunning(true)
    setProgress(null)
    setLeft('')
    const startedAt = Date.now()
    const onProgress = (p: Progress) => {
      setProgress(p)
      const t = timeLeft(p.bytesDone, p.bytesTotal, Date.now() - startedAt)
      setLeft(t && t.charAt(0).toLowerCase() + t.slice(1))
    }
    // A full run plans every pick again; "Copy missing" keeps the names already planned.
    if (!before) taken.current = new Set()
    try {
      const { matches, missing } = await matchPicks(list, from, { raw })
      const jobs = planJobs(matches, keepFunctions, taken.current)
      const done = await copyJobs(jobs, missing, from.root, dest.handle, { signal: ctl.signal, onProgress, keepFunctions })
      setSummary(before ? merge(before, done) : done)
    } catch (e) {
      // The destination turned out to be (in) the event folder, or reading it failed.
      fail(e)
    } finally {
      setRunning(false)
    }
  }

  async function copyMissing() {
    if (!summary) return
    setProblem('')
    try {
      const from = await pickSource()
      if (from) await copy(summary.missing, from, summary)
    } catch (e) {
      fail(e)
    }
  }

  const head = (
    <div className="page-head">
      <a className="page-back" href={`/galleries/${encodeURIComponent(id)}`}>
        <Icon name="back" size={18} />
        {page ? `${page.name} · ${chipFor(page).label}` : 'Back to gallery'}
      </a>
      <h1 className="page-title copy-title">Copy picks to a folder</h1>
    </div>
  )

  if (!supported) {
    return (
      <AppShell active="galleries" onLogout={onLogout}>
        {head}
        <p className="copy-unsupported">{UNSUPPORTED_NOTE}</p>
      </AppShell>
    )
  }

  const total = picks?.length ?? 0
  const browser = /Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome'
  const functions = page?.functions.map((f) => `${f.name}/`) ?? []
  const p = progress ?? { done: 0, total, bytesDone: 0, bytesTotal: 0, recent: [] }

  return (
    <AppShell active="galleries" onLogout={onLogout}>
      {head}
      {error && (
        <p role="alert" className="form-notice">
          {error}
        </p>
      )}
      {problem && (
        <p role="alert" className="form-notice">
          {problem}
        </p>
      )}
      {picks && (
        <div className="copy-steps">
          <section className="card copy-step" aria-label="Choose folders">
            <StepHead step={1} title="Choose folders" />
            <FolderTile
              label="Original event folder (read only)"
              name={scan?.root.name ?? 'Choose the event folder'}
              sub={
                source === 'reading'
                  ? 'Reading the folder…'
                  : scan
                    ? `${plural(scan.functions, 'function', 'functions')} · ${plural(scan.photos, 'photo', 'photos')} found`
                    : 'The folder you uploaded the photos from'
              }
              chosen={!!scan}
              disabled={running || source === 'reading'}
              onClick={() => void chooseSource()}
            />
            <FolderTile
              label="Copy picks into"
              name={dest?.handle.name ?? 'Choose a folder'}
              sub={dest ? (dest.empty ? 'Empty folder' : 'Has files: any already there are skipped') : 'Pick a folder, or make a new one'}
              chosen={!!dest}
              disabled={running}
              onClick={() => void chooseDest()}
            />
            <label className="copy-option">
              <input type="checkbox" checked={keepFunctions} disabled={running} onChange={(e) => setKeepFunctions(e.target.checked)} />
              <span>
                Keep function folders
                <span>{functions.length ? `${functions.slice(0, 3).join(', ')}${functions.length > 3 ? '…' : ''}` : 'Haldi/, Wedding/, Reception/…'}</span>
              </span>
            </label>
            <label className="copy-option">
              <input type="checkbox" checked={raw} disabled={running} onChange={(e) => setRaw(e.target.checked)} />
              <span>
                Also copy RAW files with the same name
                <span>.CR3, .NEF, .ARW, .DNG</span>
              </span>
            </label>
            <span className="muted">{browser} will ask you to allow access to each folder. Chuno Photos only copies. It never moves, renames or deletes your originals.</span>
            <Button className="copy-go" disabled={!scan || !dest || !total || running} onClick={() => scan && void copy(picks, scan, null)}>
              {total ? `Copy ${plural(total, 'pick', 'picks')}` : 'No picks to copy yet'}
            </Button>
          </section>

          <section className="card copy-step" aria-label="Copying">
            <StepHead step={2} title="Copying" />
            <span className="copy-count">
              {n(p.done)} <span>of {n(p.total)}</span>
            </span>
            <div className="copy-bar" role="progressbar" aria-label="Copy progress" aria-valuenow={p.done} aria-valuemin={0} aria-valuemax={p.total}>
              <div style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} />
            </div>
            {progress && (
              <span className="copy-bytes">
                {sizeText(p.bytesDone)} of {sizeText(p.bytesTotal)}
                {running && left && ` · ${left}`}
              </span>
            )}
            {p.recent.length > 0 && (
              <ul className="copy-files" aria-label="Just copied">
                {p.recent.map((r, i) => (
                  <li key={i}>
                    <span>{r.function}</span>
                    <span>{r.filename}</span>
                    <Icon name="check" size={16} />
                  </li>
                ))}
              </ul>
            )}
            <span className="muted">Keep this tab open. If it closes, start again: files already copied are skipped.</span>
            <Button variant="outlined" className="copy-stop" disabled={!running} onClick={() => stop.current?.abort()}>
              Stop
            </Button>
          </section>

          <section className="card copy-step" aria-label="Done" aria-live="polite">
            <StepHead step={3} title={summary?.stopped ? 'Stopped' : 'Done'} />
            {!summary ? (
              <span className="muted">When the copy finishes, this shows what was copied and anything not found.</span>
            ) : (
              <Result summary={summary} running={running} onCopyMissing={() => void copyMissing()} galleryName={page?.name ?? 'Gallery'} />
            )}
          </section>
        </div>
      )}
    </AppShell>
  )
}

function Result({ summary: s, running, onCopyMissing, galleryName }: { summary: Summary; running: boolean; onCopyMissing: () => void; galleryName: string }) {
  return (
    <>
      <div className="copy-tiles">
        <div className="copy-tile-copied">
          <b>{n(s.copied)}</b>
          <span>copied</span>
        </div>
        {s.skipped > 0 && (
          <div className="copy-tile-skipped">
            <b>{n(s.skipped)}</b>
            <span>already there</span>
          </div>
        )}
        <div className="copy-tile-missing">
          <b>{n(s.missing.length)}</b>
          <span>not found</span>
        </div>
      </div>
      {s.stopped && <span className="muted">Stopped before the end. Copy again to finish: files already copied are skipped.</span>}
      {s.rawCopied > 0 && <span className="muted">Also copied {plural(s.rawCopied, 'RAW file', 'RAW files')}.</span>}
      {s.moved > 0 && (
        <span className="muted">
          {plural(s.moved, 'pick has', 'picks have')} the same name as another pick, so {s.moved === 1 ? 'it is' : 'they are'} in a subfolder named after where{' '}
          {s.moved === 1 ? 'it was' : 'they were'}.
        </span>
      )}
      {s.failed.length > 0 && (
        <div className="copy-missing">
          <span className="copy-label">Couldn’t copy</span>
          <ul>
            {s.failed.map((f, i) => (
              <li key={i}>
                <span>{f.pick.function}</span>
                {f.name}: {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.missing.length > 0 && (
        <>
          <div className="copy-missing">
            <span className="copy-label">Not found in the event folder</span>
            <ul>
              {s.missing.map((m, i) => (
                <li key={i}>
                  <span>{m.function}</span>
                  {m.filename}
                </li>
              ))}
            </ul>
            <span className="muted">Renamed or moved? Pick the folder that has them and copy again. Already copied files are skipped.</span>
          </div>
          <div className="copy-result-actions">
            <Button variant="tonal" className="btn-medium" disabled={running} onClick={onCopyMissing}>
              Copy missing
            </Button>
            <Button variant="text" className="btn-medium" onClick={() => download(`${galleryName} - not found.csv`, missingCSV(s.missing))}>
              Download list
            </Button>
          </div>
        </>
      )}
    </>
  )
}
