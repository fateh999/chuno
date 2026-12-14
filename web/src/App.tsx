import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { applyDashboardTheme, ConfigContext, loadConfig, ReloadConfigContext, type AppConfig } from './config'
import { SiteNotice } from './components/ui'
import { areaOf, startRouting } from './routing'
import { loadSession, nav, postJSON, redirectFor, SessionContext, SIGNED_OUT, type Session } from './session'
import { ClientLink } from './screens/ClientLink'
import { ClientPrivacy } from './screens/ClientPrivacy'
import { CopyPicks } from './screens/CopyPicks'
import { Dashboard } from './screens/Dashboard'
import type { SettingsTab } from './components/navigation'
import { GalleryPage } from './screens/GalleryPage'
import { GallerySettings } from './screens/GallerySettings'
import { GalleryUpload } from './screens/GalleryUpload'
import { InviteFlow } from './screens/InviteFlow'
import { Join } from './screens/Join'
import { Login } from './screens/Login'
import { NewGallery } from './screens/NewGallery'
import { Recover } from './screens/Recover'
import { Reset } from './screens/Reset'
import { Restore } from './screens/Restore'
import { Settings } from './screens/Settings'
import { Setup } from './screens/Setup'
import { SetupRestore } from './screens/SetupRestore'
import { TeamPage } from './screens/Team'

// Only in `vite dev`: production builds drop this import entirely.
const DevComponents = import.meta.env.DEV ? lazy(() => import('./dev/Components')) : null
const DevWatermark = import.meta.env.DEV ? lazy(() => import('./dev/Watermark')) : null

async function logout() {
  await postJSON('/api/logout')
  nav.go('/login')
}

function Page({ path, session }: { path: string; session: Session }) {
  const client = /^\/s\/([^/]+)(?:\/(pick|review|privacy))?$/.exec(path)
  if (client?.[2] === 'privacy') return <ClientPrivacy token={client[1]} />
  if (client) return <ClientLink token={client[1]} page={client[2] as 'pick' | 'review' | undefined} />
  if (path.startsWith('/join/')) return <Join token={path.slice('/join/'.length)} />
  if (path.startsWith('/reset/')) return <Reset token={path.slice('/reset/'.length)} />
  if (path === '/setup/restore') return <SetupRestore />
  if (path === '/setup') return <Setup />
  if (path === '/recover') return <Recover />
  if (path === '/login' || !session.user) return <Login />
  if (path === '/settings/storage/restore') return <Restore onLogout={logout} />
  if (path.startsWith('/settings/')) {
    return <Settings tab={path.split('/')[2] as SettingsTab} user={session.user} onLogout={logout} />
  }
  // redirectFor keeps everyone but the owner out of /team.
  if (path === '/team') return <TeamPage onLogout={logout} />
  if (path === '/team/invite') return <InviteFlow />
  // redirectFor keeps people who can't make galleries out of /galleries/new.
  if (path === '/galleries/new') return <NewGallery onLogout={logout} />
  const upload = /^\/galleries\/([^/]+)\/upload$/.exec(path)
  if (upload) return <GalleryUpload id={upload[1]} onLogout={logout} />
  const settings = /^\/galleries\/([^/]+)\/settings$/.exec(path)
  if (settings) return <GallerySettings id={settings[1]} onLogout={logout} />
  const copy = /^\/galleries\/([^/]+)\/copy$/.exec(path)
  if (copy) return <CopyPicks id={copy[1]} onLogout={logout} />
  const gallery = /^\/galleries\/([^/]+)$/.exec(path)
  if (gallery) return <GalleryPage id={gallery[1]} onLogout={logout} />
  // Real screens for the other paths arrive with later issues.
  return (
    <Dashboard
      checklist={session.checklist ?? { studioCreated: true, brandingAdded: false, storageReady: false, teamInvited: false }}
      onLogout={logout}
      welcome={path === '/welcome' ? 'joined' : path === '/password-saved' ? 'password' : undefined}
    />
  )
}

export function App({
  config: initialConfig,
  session: initialSession = SIGNED_OUT,
  path: fixedPath,
}: {
  config: AppConfig
  session?: Session
  /** Shows this page and leaves moving around to the caller (tests, the demo). Without it, the app follows the address. */
  path?: string
}) {
  const [config, setConfig] = useState(initialConfig)
  const [session, setSession] = useState(initialSession)
  // n counts the pages opened: each one starts fresh, as after a page load.
  const [page, setPage] = useState(() => ({ path: window.location.pathname, n: 0 }))
  const path = fixedPath ?? page.path

  // The config and session as they are now. Only the newest answer counts, and
  // without one the old values stay.
  const now = useRef({ config: initialConfig, session: initialSession, loads: 0 })
  const refresh = useCallback(async () => {
    const load = ++now.current.loads
    const [config, session] = await Promise.all([loadConfig(fetch, now.current.config), loadSession(fetch, now.current.session)])
    if (load !== now.current.loads) return
    now.current = { config, session, loads: load }
    // Client pages theme themselves.
    if (!areaOf(window.location.pathname)?.startsWith('s/')) applyDashboardTheme(config)
    setConfig(config)
    setSession(session)
  }, [])

  const routed = fixedPath === undefined
  useEffect(() => {
    if (!routed) return
    return startRouting(
      () => {
        setPage(({ n }) => ({ path: window.location.pathname, n: n + 1 }))
        void refresh()
      },
      () => now.current.config.version !== initialConfig.version,
    )
  }, [routed, refresh, initialConfig.version])

  const DevPage = path === '/dev/components' ? DevComponents : path === '/dev/watermark' ? DevWatermark : null
  const dev = !!DevPage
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
      <ReloadConfigContext.Provider value={refresh}>
        <SessionContext.Provider value={session}>
          <SiteNotice text={config.siteNotice} />
          {DevPage ? (
            <Suspense>
              <DevPage />
            </Suspense>
          ) : (
            <Page key={page.n} path={shown} session={session} />
          )}
        </SessionContext.Provider>
      </ReloadConfigContext.Provider>
    </ConfigContext.Provider>
  )
}
