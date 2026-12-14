// Moving between pages without loading the app again. The studio's pages are
// one area and each client link is another: within an area a link only draws
// the next page. Everything else is a page load: logging in or out, setup,
// invites and /api/ downloads.
import { nav } from './session'

/** The area a path is in, or null when opening it takes a page load. */
export function areaOf(path: string): string | null {
  const client = /^\/s\/([^/]+)(?:\/(?:pick|review|privacy))?$/.exec(path)
  if (client) return `s/${client[1]}`
  if (['/', '/welcome', '/password-saved'].includes(path) || /^\/(galleries|team|settings)(\/|$)/.test(path)) return 'studio'
  return null
}

/** Asks the page what the browser asks before a page load: is an upload or a copy running? */
const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

/** Scrolls to where the page was, as soon as it has loaded enough to be that tall. */
function restoreScroll(y: number) {
  window.scrollTo(0, y)
  if (!y) return
  const grown = new ResizeObserver(() => {
    window.scrollTo(0, y)
    if (window.scrollY >= y - 1) stop()
  })
  const stop = () => {
    grown.disconnect()
    clearTimeout(timer)
    for (const type of ['wheel', 'touchstart', 'keydown']) window.removeEventListener(type, stop)
  }
  const timer = setTimeout(stop, 3000)
  // Whoever scrolls first wins.
  for (const type of ['wheel', 'touchstart', 'keydown']) window.addEventListener(type, stop, { passive: true })
  grown.observe(document.body)
}

/**
 * Takes over links, nav.go and the Back button. draw shows the page for the
 * current address. While outdated (the server has a newer web app) every move
 * is a page load. Returns a function that undoes it.
 */
export function startRouting(draw: () => void, outdated: () => boolean): () => void {
  let here = window.location.href
  const load = nav.go

  const opensHere = (to: URL) => {
    const area = to.origin === window.location.origin ? areaOf(to.pathname) : null
    return !!area && area === areaOf(window.location.pathname) && !outdated() && canLeave()
  }

  const open = (to: URL) => {
    if (to.href === window.location.href) window.history.replaceState(null, '', to.href)
    else {
      window.history.replaceState({ scrollY: window.scrollY }, '')
      window.history.pushState(null, '', to.href)
    }
    here = to.href
    draw()
    restoreScroll(0)
  }

  const go = (path: string) => {
    const to = new URL(path, window.location.href)
    if (opensHere(to)) open(to)
    else load(path)
  }

  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const a = (e.target as Element | null)?.closest?.('a[href]')
    if (!(a instanceof HTMLAnchorElement) || a.target || a.hasAttribute('download')) return
    const to = new URL(a.href)
    if (!opensHere(to)) return
    e.preventDefault()
    open(to)
  }

  // Back and Forward. The address has already changed.
  const onPop = (e: PopStateEvent) => {
    const to = window.location.href
    if (to === here) return
    if (outdated()) return window.location.reload()
    if (!canLeave()) {
      // Put the address back, then leave with a page load: the browser asks first.
      window.history.pushState(null, '', here)
      return load(to)
    }
    here = to
    draw()
    restoreScroll((e.state as { scrollY?: number } | null)?.scrollY ?? 0)
  }

  nav.go = go
  document.addEventListener('click', onClick)
  window.addEventListener('popstate', onPop)
  return () => {
    nav.go = load
    document.removeEventListener('click', onClick)
    window.removeEventListener('popstate', onPop)
  }
}
