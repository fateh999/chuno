import { COOKIE_PATH } from './components/cookie'
import { DEFAULT_PRIMARY, isColor, readablePrimary } from './theme'

/** The default mark as an SVG file, in the given colour: the same drawing as StudioMark. */
export function markSvg(primary: string): string {
  const fill = isColor(primary) ? readablePrimary(primary) : readablePrimary(DEFAULT_PRIMARY)
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
    `<path d="${COOKIE_PATH}" fill="${fill}"/>` +
    '<circle cx="48" cy="53" r="20" fill="none" stroke="#fff" stroke-width="8"/>' +
    '<circle cx="48" cy="53" r="6" fill="#fff"/>' +
    '<circle cx="70" cy="30" r="5.5" fill="#fff"/>' +
    '</svg>'
  )
}

/**
 * Sets the browser tab's icon to what the page shows: the studio logo, or the
 * default mark in the theme colour. A favicon is an image, so an SVG logo
 * can't run scripts there either.
 */
export function setFavicon(logoUrl: string, primary: string, doc: Document = document): void {
  let link = doc.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) {
    link = doc.createElement('link')
    link.rel = 'icon'
    doc.head.appendChild(link)
  }
  if (logoUrl) {
    link.removeAttribute('type')
    link.href = logoUrl
  } else {
    link.type = 'image/svg+xml'
    link.href = `data:image/svg+xml,${encodeURIComponent(markSvg(primary))}`
  }
}
