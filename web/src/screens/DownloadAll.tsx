import { useEffect, useRef, useState } from 'react'
import type { ClientView } from '../client'
import { Icon } from '../components/Icon'
import { buildZip, downloadAllLabel, downloadList, pickZipFile, saveBlob, sizeLabel, zipName } from '../downloads'

type Progress =
  | { step: 'idle' }
  | { step: 'starting' }
  | { step: 'zipping'; done: number; total: number; files: number }
  | { step: 'saved'; files: number }
  | { step: 'failed'; message: string }

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

/**
 * "Download my 300 photos": the phone fetches each clean photo from the
 * bucket and zips them itself, with a folder per function. Progress shows
 * as it goes. Only when the gallery allows downloads.
 */
export function DownloadAll({ token, view }: { token: string; view: ClientView }) {
  const [p, setP] = useState<Progress>({ step: 'idle' })
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])

  const start = async () => {
    const name = zipName(view.name)
    const ctl = new AbortController()
    stop.current = ctl
    setP({ step: 'starting' })
    try {
      // First, while the tap still counts: where to save, on browsers that ask.
      const target = await pickZipFile(name)
      const list = await downloadList(token)
      if (list.error) {
        if (target.kind === 'file') await target.writable.abort()
        setP({ step: 'failed', message: list.error.error })
        return
      }
      const files = list.data.files
      setP({ step: 'zipping', done: 0, total: list.data.bytes, files: files.length })
      const blob = await buildZip(files, target, (done, total) => setP({ step: 'zipping', done, total, files: files.length }), ctl.signal)
      if (blob) saveBlob(blob, name)
      setP({ step: 'saved', files: files.length })
    } catch (e) {
      if (isAbort(e) || ctl.signal.aborted) setP({ step: 'idle' })
      else setP({ step: 'failed', message: 'The download stopped. Check your internet and try again.' })
    }
  }

  if (p.step === 'zipping' || p.step === 'starting') {
    const pct = p.step === 'zipping' && p.total ? Math.floor((p.done / p.total) * 100) : 0
    return (
      <div className="download-all">
        <div className="btn btn-tonal download-progress" role="status">
          <span className="download-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
          <span>{p.step === 'starting' ? 'Getting your photos ready…' : `Downloading ${p.files.toLocaleString('en-IN')} photos · ${pct}%`}</span>
        </div>
        <p className="download-note">
          {p.step === 'zipping' && `${sizeLabel(p.done)} of ${sizeLabel(p.total)}. `}Keep this page open until it's saved.{' '}
          <button type="button" className="download-cancel" onClick={() => stop.current?.abort()}>
            Cancel
          </button>
        </p>
      </div>
    )
  }
  return (
    <div className="download-all">
      <button type="button" className="btn btn-tonal" onClick={() => void start()}>
        <Icon name="download" size={20} />
        {p.step === 'saved' ? 'Download again' : downloadAllLabel(view)}
      </button>
      {p.step === 'saved' && (
        <p className="download-note" role="status">
          Saved {p.files.toLocaleString('en-IN')} {p.files === 1 ? 'photo' : 'photos'} as a zip. Look in your Downloads or Files.
        </p>
      )}
      {p.step === 'failed' && (
        <p className="download-note download-error" role="alert">
          {p.message}
        </p>
      )}
    </div>
  )
}
