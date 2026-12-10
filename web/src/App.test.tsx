import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { ConfigContext, FALLBACK_CONFIG, loadConfig, type AppConfig } from './config'
import { SettingsTabs } from './components/navigation'
import { SegmentedGroup, Switch } from './components/ui'
import { SessionContext, type Permission, type Role, type Session } from './session'

const withConfig = (patch: Partial<AppConfig>): AppConfig => ({ ...FALLBACK_CONFIG, ...patch })

describe('App', () => {
  it('shows SITE_NOTICE as a banner when set', () => {
    render(<App config={withConfig({ siteNotice: 'Demo install, data resets nightly' })} path="/" />)
    expect(screen.getByRole('status')).toHaveTextContent('Demo install, data resets nightly')
  })

  it('shows no banner without a notice', () => {
    render(<App config={FALLBACK_CONFIG} path="/" />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders the dev components page in dev', async () => {
    render(<App config={FALLBACK_CONFIG} path="/dev/components" />)
    expect(await screen.findByRole('heading', { name: 'Components' })).toBeInTheDocument()
  })
})

describe('loadConfig', () => {
  it('returns the server config', async () => {
    const cfg = withConfig({ siteNotice: 'hi' })
    const fetchFn = vi.fn().mockResolvedValue(new Response(JSON.stringify(cfg)))
    expect(await loadConfig(fetchFn)).toEqual(cfg)
    expect(fetchFn).toHaveBeenCalledWith('/api/config', expect.anything())
  })

  it('falls back when the server fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchFn = vi.fn().mockResolvedValue(new Response('', { status: 500 }))
    expect(await loadConfig(fetchFn)).toEqual(FALLBACK_CONFIG)
  })
})

describe('SettingsTabs', () => {
  it('hides Storage when storage settings are switched off', () => {
    const features = { ...FALLBACK_CONFIG.features, storageSettingsEditable: false }
    render(
      <ConfigContext.Provider value={withConfig({ features })}>
        <SettingsTabs active="branding" />
      </ConfigContext.Provider>,
    )
    expect(screen.queryByRole('link', { name: 'Storage' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Branding' })).toHaveAttribute('aria-current', 'page')
  })

  const as = (role: Role, permissions: Permission[]): Session => ({
    setupOpen: false,
    user: { id: '1', name: 'A', email: 'a@example.com', role, permissions },
  })

  it('shows Storage to the owner by default', () => {
    render(
      <SessionContext.Provider value={as('owner', ['storage.manage'])}>
        <SettingsTabs active="account" />
      </SessionContext.Provider>,
    )
    expect(screen.getByRole('link', { name: 'Storage' })).toBeInTheDocument()
  })

  it('hides Storage from everyone but the owner', () => {
    render(
      <SessionContext.Provider value={as('editor', ['galleries.manage', 'exports.read', 'photos.upload'])}>
        <SettingsTabs active="account" />
      </SessionContext.Provider>,
    )
    expect(screen.queryByRole('link', { name: 'Storage' })).toBeNull()
  })
})

describe('controls', () => {
  it('Switch toggles', async () => {
    const onChange = vi.fn()
    render(<Switch label="Watermark" checked={false} onChange={onChange} />)
    await userEvent.click(screen.getByRole('switch', { name: 'Watermark' }))
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('SegmentedGroup picks an option', async () => {
    const onChange = vi.fn()
    const options = [
      { value: 'a', label: 'Their picks' },
      { value: 'b', label: 'All photos' },
    ]
    render(<SegmentedGroup label="They can download" options={options} value="a" onChange={onChange} />)
    expect(screen.getByRole('radio', { name: 'Their picks' })).toBeChecked()
    await userEvent.click(screen.getByRole('radio', { name: 'All photos' }))
    expect(onChange).toHaveBeenCalledWith('b')
  })
})
