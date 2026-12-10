import { lazy, Suspense } from 'react'
import { ConfigContext, type AppConfig } from './config'
import { AppShell } from './components/navigation'
import { SiteNotice } from './components/ui'

// Only in `vite dev`: production builds drop this import entirely.
const DevComponents = import.meta.env.DEV ? lazy(() => import('./dev/Components')) : null

function Page({ path }: { path: string }) {
  if (DevComponents && path === '/dev/components') {
    return (
      <Suspense>
        <DevComponents />
      </Suspense>
    )
  }
  // Real screens arrive with later issues.
  return (
    <AppShell active="galleries">
      <h1 className="page-title">Chuno</h1>
    </AppShell>
  )
}

export function App({ config, path = window.location.pathname }: { config: AppConfig; path?: string }) {
  return (
    <ConfigContext.Provider value={config}>
      <SiteNotice text={config.siteNotice} />
      <Page path={path} />
    </ConfigContext.Provider>
  )
}
