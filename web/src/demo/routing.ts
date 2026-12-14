// Moving around the demo without reloading the page, which would start the
// demo over. The app links and navigates with full page loads and absolute
// paths (/galleries/…, /s/<token>); here those become history entries under
// the demo's base path (/chuno/ on GitHub Pages), and the page is drawn again
// as a fresh load would draw it.
import { nav } from '../session'

/** The base path without its last slash: "/chuno", or "" at the site's root. */
export const ROOT = import.meta.env.BASE_URL.replace(/\/$/, '')

/** Whether a path is already a page address under the base path. */
const underRoot = (path: string) => !!ROOT && (path === ROOT || path.startsWith(ROOT + '/'))

/** The app's path for a page address: /chuno/galleries/x → /galleries/x. */
export const appPath = (pathname: string) => (underRoot(pathname) ? pathname.slice(ROOT.length) || '/' : pathname)

/** The page address for an app path: /galleries/x → /chuno/galleries/x. */
export const siteURL = (path: string) => (path.startsWith('/') && !path.startsWith('//') && !underRoot(path) ? ROOT + path : path)

/** pushState and replaceState take app paths, as the app gives them. */
function shimHistory() {
  for (const name of ['pushState', 'replaceState'] as const) {
    const real = history[name].bind(history)
    history[name] = (data, unused, url) => real(data, unused, typeof url === 'string' ? siteURL(url) : url)
  }
}

export interface Navigation {
  /** Draws the page for the current address. */
  render(): void
  /** Opens an /api/… link: a redirect or a file to save. */
  openApi(path: string): void
}

function go(path: string, n: Navigation) {
  // Log out (and a logged-out device) starts the demo over.
  if (path === '/login') return location.assign(siteURL('/'))
  if (/^\/api(\/|$)/.test(path)) return n.openApi(path)
  history.pushState(null, '', path)
  n.render()
  window.scrollTo(0, 0)
}

/** Links within the app open here, in this tab, so the demo's state carries over. */
function onClick(e: MouseEvent, n: Navigation) {
  if (e.defaultPrevented || e.button !== 0) return
  const a = (e.target as Element | null)?.closest?.('a[href]')
  if (!(a instanceof HTMLAnchorElement)) return
  const href = a.getAttribute('href') ?? ''
  // A bucket link to save, like Content-Disposition: attachment.
  const save = /#download=([^&]*)$/.exec(href)
  if (save) {
    a.download = decodeURIComponent(save[1])
    return
  }
  if (!href.startsWith('/') || href.startsWith('//') || underRoot(href)) return
  e.preventDefault()
  // A new tab is a new page load: a fresh demo.
  if (e.metaKey || e.ctrlKey || e.shiftKey) window.open(siteURL(href), '_blank', 'noopener')
  else go(href, n)
}

export function installNavigation(n: Navigation) {
  shimHistory()
  nav.go = (path) => go(path, n)
  document.addEventListener('click', (e) => onClick(e, n))
  window.addEventListener('popstate', () => n.render())
}
