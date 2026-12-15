import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { COOKIE_PATH } from '../components/cookie'
import { Icon } from '../components/Icon'
import { Button, Card, Field, Switch } from '../components/ui'
import { useFeature, useReloadConfig } from '../config'
import { uploadLogo, type BrandingData, type BrandingSettings } from '../branding'
import { getJSON, nav, requestJSON, useCan, type ApiError } from '../session'
import { buildTheme, isColor, PRESETS, readablePrimary } from '../theme'

const settingsOf = (d: BrandingData): BrandingSettings => ({
  studioName: d.studioName,
  primaryColor: d.primaryColor,
  logoKey: d.logoKey,
  whatsapp: d.whatsapp,
  showMadeWith: d.showMadeWith,
  dashboardTheme: d.dashboardTheme,
})

const isPreset = (c: string) => PRESETS.some((p) => p.color.toLowerCase() === c.toLowerCase())

/** The logo as an <img> (never inline, so an SVG can't run code), or the default mark in the colour. */
function BrandMark({ logo, color, size, label }: { logo: string; color: string; size: number; label: string }) {
  if (logo) return <img className="studio-logo" src={logo} alt={label} width={size} height={size} />
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox="0 0 100 100" style={{ flexShrink: 0 }}>
      <path d={COOKIE_PATH} fill={color} />
      <circle cx="48" cy="53" r="20" fill="none" stroke="#fff" strokeWidth="8" />
      <circle cx="48" cy="53" r="6" fill="#fff" />
      <circle cx="70" cy="30" r="5.5" fill="#fff" />
    </svg>
  )
}

/** The client link's welcome screen on a phone, in the draft theme. */
function Preview({ draft, logo }: { draft: BrandingSettings; logo: string }) {
  const theme = buildTheme(draft.primaryColor) as CSSProperties
  const name = draft.studioName.trim() || 'Your studio'
  return (
    <aside className="split-side brand-preview" aria-label="Live preview">
      <span className="brand-preview-label">Live preview · client link</span>
      <div className="brand-phone" style={theme} data-testid="preview">
        <div className="brand-cover">
          <span className="brand-chip">
            <BrandMark logo={logo} color="var(--md-primary)" size={28} label={`${name} logo`} />
            <span>{name}</span>
          </span>
        </div>
        <div className="brand-phone-body">
          <span className="brand-couple">Riya &amp; Kabir</span>
          <span className="brand-sub">Pick your favourite photos for the wedding album.</span>
          <div className="brand-tags">
            <span className="brand-tag-primary">Pick up to 300</span>
            <span className="brand-tag-tertiary">6 days left</span>
          </div>
          <div className="brand-blocks" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <span className="brand-grow" />
          <span className="brand-start">Start selecting</span>
          {draft.showMadeWith && <span className="brand-made">Made with Chuno Photos</span>}
        </div>
      </div>
    </aside>
  )
}

/** Settings → Branding. Owner only. */
export function Branding() {
  const reloadConfig = useReloadConfig()
  const storageEditable = useFeature('storageSettingsEditable')
  const canStorage = useCan('storage.manage') && storageEditable
  const [saved, setSaved] = useState<BrandingData | null>(null)
  const [draft, setDraft] = useState<BrandingSettings | null>(null)
  // The draft logo: the saved link, or the picked file while it waits for Save.
  const [logo, setLogo] = useState('')
  const [custom, setCustom] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const show = (d: BrandingData) => {
    setSaved(d)
    setDraft(settingsOf(d))
    setLogo(d.logoUrl)
    setCustom(isPreset(d.primaryColor) ? '' : d.primaryColor)
  }

  useEffect(() => {
    let live = true
    void getJSON<BrandingData>('/api/branding').then((res) => {
      if (!live) return
      if ('error' in res) {
        if (res.error.status === 401) return nav.go('/login')
        setLoadError(res.error.error)
        return
      }
      show(res.data)
    })
    return () => {
      live = false
    }
  }, [])

  // Free the picked file's preview when it is replaced.
  useEffect(() => () => (logo.startsWith('blob:') ? URL.revokeObjectURL(logo) : undefined), [logo])

  if (loadError) {
    return (
      <p role="alert" className="form-error">
        {loadError}
      </p>
    )
  }
  if (!saved || !draft) return null

  const edit = (patch: Partial<BrandingSettings>) => {
    setDraft({ ...draft, ...patch })
    setDone(false)
  }
  const fieldError = (name: string) => (error?.field === name ? error.error : undefined)

  const pickFile = async (file: File | undefined) => {
    if (!file) return
    setUploading(true)
    setError(null)
    const res = await uploadLogo(file)
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
    if ('error' in res) {
      if (res.error.status === 401) return nav.go('/login')
      setError({ ...res.error, field: 'logo' })
      return
    }
    edit({ logoKey: res.key })
    setLogo(URL.createObjectURL(file))
  }

  const pickCustom = (value: string) => {
    setCustom(value)
    const hex = value.trim().startsWith('#') ? value.trim() : `#${value.trim()}`
    if (isColor(hex)) edit({ primaryColor: hex.toUpperCase() })
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setDone(false)
    const res = await requestJSON<BrandingData>('/api/branding', draft)
    setBusy(false)
    if (res.error) {
      if (res.status === 401) return nav.go('/login')
      setError(res.error)
      return
    }
    show(res.data)
    setDone(true)
    await reloadConfig()
  }

  const reset = () => {
    show(saved)
    setError(null)
    setDone(false)
  }

  const shown = readablePrimary(draft.primaryColor)
  const adjusted = shown !== draft.primaryColor.toLowerCase()
  const name = draft.studioName.trim() || 'Your studio'

  return (
    <div className="split">
      <form className="split-main" onSubmit={submit} noValidate>
        <Card title="Logo & name">
          <div className="brand-logo-row">
            <span className="brand-logo-box">
              <BrandMark logo={logo} color={shown} size={72} label={`${name} logo`} />
            </span>
            <div className="brand-logo-text">
              <div className="brand-logo-actions">
                <Button
                  variant="tonal"
                  small
                  icon="upload"
                  disabled={!saved.storageReady || uploading}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? 'Uploading…' : 'Upload logo'}
                </Button>
                {draft.logoKey && (
                  <Button variant="text" small onClick={() => (edit({ logoKey: '' }), setLogo(''))}>
                    Remove
                  </Button>
                )}
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/svg+xml,.svg,.png"
                  aria-label="Logo file"
                  hidden
                  onChange={(e) => void pickFile(e.target.files?.[0])}
                />
              </div>
              {saved.storageReady ? (
                <span className="muted">PNG or SVG, square works best. Shown on client links, invites and your dashboard.</span>
              ) : (
                <span className="muted">
                  A logo is kept in your storage.{' '}
                  {canStorage ? <a href="/settings/storage">Connect storage</a> : 'Connect storage'} to add one.
                </span>
              )}
              {fieldError('logo') && (
                <span role="alert" className="form-error">
                  {fieldError('logo')}
                </span>
              )}
            </div>
          </div>
          <Field
            label="Studio name"
            value={draft.studioName}
            maxLength={100}
            onChange={(e) => edit({ studioName: e.target.value })}
            error={fieldError('studioName')}
          />
        </Card>

        <Card>
          <div className="brand-card-head">
            <h2>Theme colour</h2>
            <span className="muted">Pick one colour. The full theme (buttons, chips, backgrounds) is built from it.</span>
          </div>
          <div className="brand-swatches">
            <div role="radiogroup" aria-label="Theme colour" className="brand-swatch-list">
              {PRESETS.map((p) => {
                const on = p.color.toLowerCase() === draft.primaryColor.toLowerCase()
                return (
                  <button
                    key={p.name}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className="brand-swatch"
                    onClick={() => (edit({ primaryColor: p.color }), setCustom(''))}
                  >
                    <span style={{ background: p.color, outlineColor: buildTheme(p.color)['--md-primary-container'] }}>
                      {on && <Icon name="check" size={22} strokeWidth={2.6} />}
                    </span>
                    {p.name}
                  </button>
                )
              })}
            </div>
            <div className="field brand-custom">
              <label htmlFor="brand-custom">Custom</label>
              <span className="brand-custom-input">
                {custom && isColor(draft.primaryColor) && !isPreset(draft.primaryColor) && (
                  <span className="brand-custom-dot" style={{ background: draft.primaryColor }} aria-hidden="true" />
                )}
                <input
                  id="brand-custom"
                  placeholder="#9C2B5C"
                  value={custom}
                  maxLength={7}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={!!fieldError('primaryColor')}
                  onChange={(e) => pickCustom(e.target.value)}
                />
              </span>
            </div>
          </div>
          {adjusted && (
            <span role="status" className="muted brand-adjusted">
              {draft.primaryColor} is too light for white text, so buttons use {shown.toUpperCase()}. Text stays
              readable.
            </span>
          )}
          {fieldError('primaryColor') && (
            <span role="alert" className="form-error">
              {fieldError('primaryColor')}
            </span>
          )}
        </Card>

        <Card title="Client link">
          <Field label="Link address" value={saved.linkAddress} readOnly hint="Set on the server with BASE_URL." />
          <Field
            label="WhatsApp number for “Message studio”"
            type="tel"
            placeholder="+91 98765 43210"
            autoComplete="tel"
            value={draft.whatsapp}
            onChange={(e) => edit({ whatsapp: e.target.value })}
            hint="With + and the country code. Families tap “Message studio” to chat with you on WhatsApp."
            error={fieldError('whatsapp')}
          />
          <Switch
            label="Show “Made with Chuno Photos”"
            description="Small line at the bottom of client pages"
            checked={draft.showMadeWith}
            onChange={(on) => edit({ showMadeWith: on })}
          />
          <Switch
            label="Use theme in my dashboard"
            description="Your team sees the same logo and colours"
            checked={draft.dashboardTheme}
            onChange={(on) => edit({ dashboardTheme: on })}
          />
        </Card>

        {error && !error.field && (
          <p role="alert" className="form-error">
            {error.error}
          </p>
        )}
        {done && (
          <p role="status" className="form-done">
            Branding saved.
          </p>
        )}
        <div className="brand-save">
          <Button type="submit" disabled={busy || uploading}>
            {busy ? 'Saving…' : 'Save branding'}
          </Button>
          <Button variant="outlined" onClick={reset}>
            Reset
          </Button>
        </div>
      </form>
      <Preview draft={{ ...draft, studioName: name }} logo={logo} />
    </div>
  )
}
