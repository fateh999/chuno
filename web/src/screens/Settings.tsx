import { AppShell, SettingsTabs, type SettingsTab } from '../components/navigation'
import { EmptyState } from '../components/ui'
import type { Session } from '../session'
import { Account } from './Account'
import { Storage } from './Storage'

const TITLES: Record<SettingsTab, string> = {
  branding: 'Branding',
  watermark: 'Watermark',
  storage: 'Storage',
  account: 'Account',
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
      </div>
      {tab === 'account' ? (
        <Account user={user} />
      ) : tab === 'storage' ? (
        <Storage />
      ) : (
        // Branding (#15) and Watermark (#16) arrive later.
        <EmptyState icon="settings" title="Coming soon">
          {TITLES[tab]} settings arrive in a later update.
        </EmptyState>
      )}
    </AppShell>
  )
}
