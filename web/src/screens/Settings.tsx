import { AppShell, SettingsTabs, type SettingsTab } from '../components/navigation'
import type { Session } from '../session'
import { Account } from './Account'
import { Branding } from './Branding'
import { EmailSettings } from './EmailSettings'
import { Storage } from './Storage'
import { Watermark } from './Watermark'

const TITLES: Record<SettingsTab, string> = {
  branding: 'Branding',
  watermark: 'Watermark',
  storage: 'Storage',
  email: 'Email',
  account: 'Account',
}

const SUBTITLES: Partial<Record<SettingsTab, string>> = {
  branding: 'How your studio looks on client links and in your dashboard.',
  email: 'How the studio sends email notifications.',
}

/** /settings/<tab>: the settings tabs, then the tab's page. */
export function Settings({
  tab,
  user,
  onLogout,
}: {
  tab: SettingsTab
  user: NonNullable<Session['user']>
  onLogout: () => void
}) {
  return (
    <AppShell active="settings" onLogout={onLogout}>
      <div className="settings-head">
        <SettingsTabs active={tab} />
        <h1 className="settings-title">{TITLES[tab]}</h1>
        {SUBTITLES[tab] && <span className="page-sub">{SUBTITLES[tab]}</span>}
      </div>
      {tab === 'account' ? (
        <Account user={user} />
      ) : tab === 'storage' ? (
        <Storage />
      ) : tab === 'branding' ? (
        <Branding />
      ) : tab === 'email' ? (
        <EmailSettings />
      ) : (
        <Watermark />
      )}
    </AppShell>
  )
}
