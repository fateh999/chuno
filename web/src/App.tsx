import { lazy, Suspense, useEffect } from 'react'
import { ConfigContext, type AppConfig } from './config'
import { SiteNotice } from './components/ui'
import { nav, postJSON, redirectFor, SIGNED_OUT, type Session } from './session'
import { Dashboard } from './screens/Dashboard'
import type { SettingsTab } from './components/navigation'
import { Login } from './screens/Login'
import { Recover } from './screens/Recover'
import { Settings } from './screens/Settings'
import { Setup } from './screens/Setup'

// Only in `vite dev`: production builds drop this import entirely.
const DevComponents = import.meta.env.DEV ? lazy(() => import('./dev/Components')) : null

async function logout() {
  await postJSON('/api/logout')
  nav.go('/login')
}

function Page({ path, session }: { path: string; session: Session }) {
  if (path === '/setup') return <Setup />
  if (path === '/recover') return <Recover />
  if (path === '/login' || !session.user) return <Login />
  if (path.startsWith('/settings/')) {
    return <Settings tab={path.split('/')[2] as SettingsTab} user={session.user} onLogout={logout} />
  }
  // Real screens for the other paths arrive with later issues.
  return (
    <Dashboard
      checklist={session.checklist ?? { studioCreated: true, brandingAdded: false, storageReady: false, teamInvited: false }}
      onLogout={logout}
    />
  )
}

export function App({
  config,
  session = SIGNED_OUT,
  path = window.location.pathname,
}: {
  config: AppConfig
  session?: Session
  path?: string
}) {
  const dev = DevComponents && path === '/dev/components'
  // Send signed-out visitors to Login (or Setup on a fresh install), and
  // signed-in ones away from those screens.
  const redirect = dev
    ? null
    : redirectFor(path, session, config.features.setupCode, config.features.storageSettingsEditable)
  const shown = redirect ?? path
  useEffect(() => {
    if (redirect) window.history.replaceState(null, '', redirect)
  }, [redirect])

  return (
    <ConfigContext.Provider value={config}>
      <SiteNotice text={config.siteNotice} />
      {dev ? (
        <Suspense>
          <DevComponents />
        </Suspense>
      ) : (
        <Page path={shown} session={session} />
      )}
    </ConfigContext.Provider>
  )
}
