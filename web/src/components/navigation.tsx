import type { ReactNode } from 'react'
import { useConfig } from '../config'
import { can, useSession, type Permission } from '../session'
import { COOKIE_PATH } from './cookie'
import { Button } from './ui'
import { Icon, type IconName } from './Icon'

/**
 * The studio logo, or the default mark drawn in the theme colour. With "Use
 * theme in my dashboard" off, the dashboard shows the default mark. The logo
 * is only ever an <img>: an SVG can't run scripts there.
 */
export function StudioMark({ size = 48 }: { size?: number }) {
  const { branding } = useConfig()
  const label = `${branding.studioName} logo`
  if (branding.logoUrl && branding.dashboardTheme) {
    return <img className="studio-logo" src={branding.logoUrl} alt={label} width={size} height={size} />
  }
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox="0 0 100 100" style={{ flexShrink: 0 }}>
      <path d={COOKIE_PATH} fill="var(--md-primary)" />
      <circle cx="48" cy="53" r="20" fill="none" stroke="var(--md-on-primary)" strokeWidth="8" />
      <circle cx="48" cy="53" r="6" fill="var(--md-on-primary)" />
      <circle cx="70" cy="30" r="5.5" fill="var(--md-on-primary)" />
    </svg>
  )
}

export type RailSection = 'galleries' | 'team' | 'settings'

const RAIL: { id: RailSection; label: string; href: string; icon: IconName; needs?: Permission }[] = [
  { id: 'galleries', label: 'Galleries', href: '/', icon: 'galleries' },
  { id: 'team', label: 'Team', href: '/team', icon: 'team', needs: 'team.manage' },
  { id: 'settings', label: 'Settings', href: '/settings', icon: 'settings' },
]

/** The rail. Items the user's role can't use are left out. */
export function NavRail({ active, onLogout }: { active?: RailSection; onLogout?: () => void }) {
  const { branding } = useConfig()
  const session = useSession()
  return (
    <nav className="rail" aria-label="Main">
      <span className="rail-brand">
        <StudioMark />
        <span>{branding.studioName}</span>
      </span>
      {can(session, 'galleries.manage') && <Button variant="fab" icon="plus" href="/galleries/new" aria-label="New gallery" />}
      {RAIL.filter((item) => !item.needs || can(session, item.needs)).map((item) => (
        <a key={item.id} className="rail-item" href={item.href} aria-current={item.id === active ? 'page' : undefined}>
          <span>
            <Icon name={item.icon} />
          </span>
          {item.label}
        </a>
      ))}
      {onLogout && (
        <button type="button" className="rail-item rail-logout" onClick={onLogout}>
          <span>
            <Icon name="logout" />
          </span>
          Log out
        </button>
      )}
    </nav>
  )
}

export type SettingsTab = 'branding' | 'watermark' | 'storage' | 'email' | 'account'

/**
 * Settings sections. Branding and Storage are for the owner only. With
 * STORAGE_SETTINGS_EDITABLE=false, Storage shows usage and backups but no
 * bucket form.
 */
export function SettingsTabs({ active }: { active: SettingsTab }) {
  const session = useSession()
  const storage = can(session, 'storage.manage')
  const branding = can(session, 'branding.manage')
  const email = can(session, 'email.manage')
  const tabs: [SettingsTab, string][] = [
    ['branding', 'Branding'],
    ['watermark', 'Watermark'],
    ['storage', 'Storage'],
    ['email', 'Email'],
    ['account', 'Account'],
  ]
  return (
    <nav aria-label="Settings sections" className="segmented segmented-scroll">
      {tabs
        .filter(([id]) => (id !== 'storage' || storage) && (id !== 'branding' || branding) && (id !== 'email' || email))
        .map(([id, label]) => (
          <a
            key={id}
            className="segment"
            href={`/settings/${id}`}
            aria-current={id === active ? 'page' : undefined}
            // On phones the tabs scroll sideways: keep the open one in view.
            ref={id === active ? (el) => el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) : undefined}
          >
            {label}
          </a>
        ))}
    </nav>
  )
}

/** The photographer layout: rail on the left, rounded surface for the page. */
export function AppShell({
  active,
  onLogout,
  children,
}: {
  active?: RailSection
  onLogout?: () => void
  children: ReactNode
}) {
  return (
    <div className="shell">
      <NavRail active={active} onLogout={onLogout} />
      <main className="shell-main">
        <div className="shell-content">{children}</div>
      </main>
    </div>
  )
}
