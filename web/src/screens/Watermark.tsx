import { useEffect, useState, type FormEvent } from 'react'
import { Button, Card, Field, SegmentedGroup, Switch } from '../components/ui'
import { WatermarkedPhoto } from '../components/WatermarkedPhoto'
import { useConfig, useReloadConfig } from '../config'
import { getJSON, nav, requestJSON, type ApiError } from '../session'
import {
  POSITIONS,
  type WatermarkColor,
  type WatermarkContent,
  type WatermarkPosition,
  type WatermarkSettings,
  type WatermarkSize,
} from '../watermark'
// Generated pictures (drawn by a script, no one else's photos), so they are free to ship.
import landscape from '../assets/sample-landscape.jpg'
import portrait from '../assets/sample-portrait.jpg'

const POSITION_NAMES: Record<WatermarkPosition, string> = {
  'top-left': 'Top left',
  'top-center': 'Top centre',
  'top-right': 'Top right',
  'middle-left': 'Middle left',
  center: 'Centre',
  'middle-right': 'Middle right',
  'bottom-left': 'Bottom left',
  'bottom-center': 'Bottom centre',
  'bottom-right': 'Bottom right',
}

const CONTENTS: { value: WatermarkContent; label: string }[] = [
  { value: 'both', label: 'Logo + text' },
  { value: 'logo', label: 'Logo' },
  { value: 'text', label: 'Text' },
]
const SIZES: { value: WatermarkSize; label: string }[] = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
]
const OPACITIES = [30, 50, 70, 90].map((o) => ({ value: String(o), label: `${o}%` }))
const COLOURS: { value: WatermarkColor; label: string }[] = [
  { value: 'white', label: 'White' },
  { value: 'black', label: 'Black' },
  { value: 'studio', label: 'Studio colour' },
]
const SHAPES = [
  { value: 'landscape', label: 'Landscape' },
  { value: 'portrait', label: 'Portrait' },
] as const

/** Settings → Watermark. Owner only. */
export function Watermark() {
  const reloadConfig = useReloadConfig()
  const { branding } = useConfig()
  const [saved, setSaved] = useState<WatermarkSettings | null>(null)
  const [draft, setDraft] = useState<WatermarkSettings | null>(null)
  const [shape, setShape] = useState<(typeof SHAPES)[number]['value']>('landscape')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let live = true
    void getJSON<WatermarkSettings>('/api/watermark').then((res) => {
      if (!live) return
      if ('error' in res) {
        if (res.error.status === 401) return nav.go('/login')
        setLoadError(res.error.error)
        return
      }
      setSaved(res.data)
      setDraft(res.data)
    })
    return () => {
      live = false
    }
  }, [])

  if (loadError) {
    return (
      <p role="alert" className="form-error">
        {loadError}
      </p>
    )
  }
  if (!saved || !draft) return null

  const edit = (patch: Partial<WatermarkSettings>) => {
    setDraft({ ...draft, ...patch })
    setDone(false)
  }
  const fieldError = (name: string) => (error?.field === name ? error.error : undefined)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setDone(false)
    const res = await requestJSON<WatermarkSettings>('/api/watermark', draft)
    setBusy(false)
    if (res.error) {
      if (res.status === 401) return nav.go('/login')
      setError(res.error)
      return
    }
    setSaved(res.data)
    setDraft(res.data)
    setDone(true)
    // Client pages read the watermark from /api/config.
    await reloadConfig()
  }

  const reset = () => {
    setDraft(saved)
    setError(null)
    setDone(false)
  }

  return (
    <form className="split wm-editor" onSubmit={submit} noValidate>
      <div className="split-main">
        <Card tight>
          <div className="card-head">
            <h2>Preview</h2>
            <div className="wm-shape">
              <SegmentedGroup label="Preview photo" hideLabel options={[...SHAPES]} value={shape} onChange={setShape} />
            </div>
          </div>
          <div className="wm-stage">
            <WatermarkedPhoto
              key={shape}
              src={shape === 'landscape' ? landscape : portrait}
              alt={`Preview: ${shape} photo with the watermark`}
              settings={draft}
              lazy={false}
              className={`wm-sample wm-sample-${shape}`}
            />
          </div>
          <span className="muted">
            Family sees this on every preview. Downloads, when you allow them, come without it. It discourages copying.
            It can't stop someone with technical skills.
          </span>
        </Card>
      </div>

      <aside className="split-side">
        <Card title="What it shows" tight>
          <SegmentedGroup
            label="What it shows"
            hideLabel
            options={CONTENTS}
            value={draft.content}
            onChange={(content) => edit({ content })}
          />
          <Field
            label="Text"
            value={draft.text}
            maxLength={40}
            disabled={draft.content === 'logo'}
            onChange={(e) => edit({ text: e.target.value })}
            error={fieldError('text')}
          />
          <span className="muted">
            The mark is your logo from <a href="/settings/branding">Branding</a>.
            {branding.logoUrl
              ? ' It is drawn in one colour, so a logo on a clear background works best.'
              : ' Until you add one, the Chuno Photos mark is used.'}
          </span>
        </Card>

        <Card title="Position" tight>
          <div className="wm-position">
            <div role="group" aria-label="Position" className="wm-grid">
              {POSITIONS.map((p) => {
                const on = !draft.repeat && draft.position === p
                return (
                  <button
                    key={p}
                    type="button"
                    aria-label={POSITION_NAMES[p]}
                    aria-pressed={on}
                    onClick={() => edit({ position: p, repeat: false })}
                  >
                    <span />
                  </button>
                )
              })}
            </div>
            <span className="wm-position-note">Pick a spot, or repeat it across the whole photo.</span>
          </div>
          <Switch
            label="Repeat across photo"
            description="Harder to crop out"
            checked={draft.repeat}
            onChange={(repeat) => edit({ repeat })}
          />
        </Card>

        <Card title="Look">
          <SegmentedGroup label="Size" options={SIZES} value={draft.size} onChange={(size) => edit({ size })} />
          <SegmentedGroup
            label="Opacity"
            options={OPACITIES}
            value={String(draft.opacity)}
            onChange={(o) => edit({ opacity: Number(o) })}
          />
          <SegmentedGroup label="Colour" options={COLOURS} value={draft.color} onChange={(color) => edit({ color })} />
        </Card>

        {error && error.field !== 'text' && (
          <p role="alert" className="form-error">
            {error.error}
          </p>
        )}
        {done && (
          <p role="status" className="form-done">
            Watermark saved.
          </p>
        )}
        <div className="brand-save">
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save watermark'}
          </Button>
          <Button variant="text" onClick={reset}>
            Reset
          </Button>
        </div>
        <span className="muted">Applies to every gallery right away, including links already shared.</span>
      </aside>
    </form>
  )
}
