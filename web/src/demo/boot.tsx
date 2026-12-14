// Draws the app as main.tsx does, once per "page": navigating draws it again
// with the new path and a fresh config and session, like a page load, but the
// in-memory studio carries over.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/roboto-flex/opsz.css'
import '../styles/tokens.css'
import '../styles/components.css'
import './demo.css'
import { App } from '../App'
import { applyDashboardTheme, loadConfig } from '../config'
import { loadSession, nav } from '../session'
import { DemoLinks } from './DemoLinks'
import { appPath, installNavigation } from './routing'
import type { DemoServer } from './server'

/** Saves a file the API answered with, as the browser would for a download link. */
async function save(res: Response) {
  const name = /filename\*=utf-8''([^;]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1]
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name ? decodeURIComponent(name) : 'download'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export async function boot(server: DemoServer) {
  const root = createRoot(document.getElementById('root')!)
  let page = 0

  async function render() {
    const [config, session] = await Promise.all([loadConfig(), loadSession()])
    applyDashboardTheme(config)
    page++
    const path = appPath(location.pathname)
    root.render(
      <StrictMode>
        <App key={page} config={config} session={session} path={path} />
        <DemoLinks path={path} server={server} />
      </StrictMode>,
    )
  }

  installNavigation({
    render: () => void render(),
    async openApi(path) {
      const res = await server.handle('GET', path)
      const to = res.headers.get('Location')
      if (to) nav.go(to)
      else if (res.ok) await save(res)
    },
  })
  await render()
}
