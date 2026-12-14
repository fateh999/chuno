// The demo's own links, at the right of the "Demo: nothing is saved" notice:
// between a gallery and its client link (in this tab, so the family's picks
// show up on the gallery page), and the photo credits.
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { DemoDb } from './db'
import type { DemoServer } from './server'

function jumpFor(path: string, db: DemoDb) {
  const gallery = /^\/galleries\/([^/]+)/.exec(path)
  if (gallery) {
    const g = db.gallery(gallery[1])
    if (!g || g.firstSharedAt === null || g.status === 'closed') return null
    return { href: `/s/${g.linkToken}`, long: "Open the family's link", short: "Family's link" }
  }
  const client = /^\/s\/([^/]+)/.exec(path)
  if (client) {
    const t = client[1]
    const g = t.startsWith('preview.') ? db.gallery(t.slice('preview.'.length)) : db.galleries.find((x) => x.linkToken === t)
    if (g) return { href: `/galleries/${g.id}`, long: 'Back to the studio', short: 'Studio' }
  }
  return null
}

export function DemoLinks({ path, server }: { path: string; server: DemoServer }) {
  // Drawn again after each change: sharing a gallery gives it a link to open.
  useSyncExternalStore(server.subscribe, server.version)
  const ref = useRef<HTMLElement>(null)
  // The notice leaves room for the links, however wide they are.
  useLayoutEffect(() => {
    const el = ref.current!
    const fit = () => document.documentElement.style.setProperty('--demo-links', `${el.offsetWidth}px`)
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const jump = jumpFor(path, server.db)
  return (
    <nav className="demo-links" ref={ref} aria-label="Demo">
      {jump && (
        <a href={jump.href}>
          <span className="demo-long">{jump.long}</span>
          <span className="demo-short">{jump.short}</span>
        </a>
      )}
      <a href={`${import.meta.env.BASE_URL}credits.html`} target="_blank" rel="noopener">
        <span className="demo-long">Photos: Pexels · credits</span>
        <span className="demo-short">Credits</span>
      </a>
    </nav>
  )
}
