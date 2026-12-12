import { useEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react'
import { useConfig } from '../config'
import { loadImage } from './photoCache'
import type { WatermarkSettings } from '../watermark'
import { COOKIE_PATH } from './cookie'
import { blockSize, fitPhoto, placeBlock, placementArea, TILE_ANGLE, tileCentres, watermarkSizes, type Box } from './watermarkLayout'

export interface Zoom {
  scale: number
  x: number
  y: number
}

export interface WatermarkedPhotoProps {
  /** A signed link to the photo (400 px for grids, 1600 px for swiping). */
  src: string
  /** Read out by screen readers. */
  alt: string
  /** The gallery's "Watermark" switch. Default on. */
  watermark?: boolean
  /** Default: the studio's saved watermark from /api/config. The editor passes its draft. */
  settings?: WatermarkSettings
  /** Default: the Branding logo. '' draws the default mark. */
  logoUrl?: string
  /** For the "Studio colour" option. Default: the Branding colour. */
  studioColor?: string
  /** cover fills the box (grids); contain shows the whole photo (swiping). */
  fit?: 'cover' | 'contain'
  /**
   * Draws the photo larger: scale from the box's centre, then moved by x, y
   * (CSS pixels). Drawn from the full image, so a bigger copy shows more
   * detail; the watermark stays its size over the part that shows.
   */
  zoom?: Zoom
  /**
   * CSS pixels at the bottom of the box that a single watermark stays out
   * of, because something (like the swipe caption) sits over the photo there.
   * Default 0.
   */
  clearBottom?: number
  /** Load only once near the screen. Default on. */
  lazy?: boolean
  className?: string
  style?: CSSProperties
}

const COLORS = { white: '#FFFFFF', black: '#22191C' }
const FONT = '"Roboto Flex Variable", Roboto, system-ui, sans-serif'
/** Sharp enough on every phone; more only costs memory. */
const MAX_DPR = 3

// Also in components.css; inline so it holds wherever the component is used.
const NO_SAVE: CSSProperties = { WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }

/** Long-press save, right-click "Save image" and dragging the photo out all start here. */
const block = (e: SyntheticEvent) => e.preventDefault()

/**
 * Every client photo. Draws the photo on a canvas, never as an <img>, with
 * the studio watermark on top. Long-press, right-click and drag find no image
 * to save. This discourages copying; it can't stop someone with technical
 * skills (a screenshot, or the network tab).
 *
 * Size it with CSS (className or style, e.g. an aspect-ratio); the canvas
 * follows the box and the screen's pixel density.
 */
export function WatermarkedPhoto({
  src,
  alt,
  watermark = true,
  settings,
  logoUrl,
  studioColor,
  fit = 'cover',
  zoom,
  clearBottom = 0,
  lazy = true,
  className,
  style,
}: WatermarkedPhotoProps) {
  const config = useConfig()
  const wm = settings ?? config.watermark
  const logo = logoUrl ?? config.branding.logoUrl
  const color = wm.color === 'studio' ? (studioColor ?? config.branding.primaryColor) : COLORS[wm.color]

  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(!lazy || typeof IntersectionObserver === 'undefined')
  const [size, setSize] = useState<Box | null>(null)
  // Loaded images with their links, so a changed link shows nothing stale.
  const [loaded, setLoaded] = useState<{ url: string; img: HTMLImageElement } | null>(null)
  const [loadedLogo, setLoadedLogo] = useState<{ url: string; img: HTMLImageElement | null } | null>(null)
  const photo = loaded?.url === src ? loaded.img : null
  const [fontsReady, setFontsReady] = useState(0)

  // Lazy: start loading a screen or so before the photo scrolls in.
  useEffect(() => {
    if (near) return
    const el = boxRef.current
    if (!el) return
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      rootMargin: '600px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [near])

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!near || !src) return
    let live = true
    loadImage(src).then(
      (img) => live && setLoaded({ url: src, img }),
      () => {},
    )
    return () => {
      live = false
    }
  }, [near, src])

  const wantLogo = watermark && wm.content !== 'text' && !!logo
  // Until the logo has loaded the photo isn't shown, so it never shows
  // without its watermark. A logo that won't load: the default mark.
  const logoDone = !wantLogo || loadedLogo?.url === logo
  const logoImg = wantLogo && loadedLogo?.url === logo ? loadedLogo.img : null
  useEffect(() => {
    if (!near || !wantLogo) return
    let live = true
    loadImage(logo).then(
      (img) => live && setLoadedLogo({ url: logo, img }),
      () => live && setLoadedLogo({ url: logo, img: null }),
    )
    return () => {
      live = false
    }
  }, [near, wantLogo, logo])

  // The text may be drawn before the web font loads: draw again once it has.
  useEffect(() => {
    let live = true
    void document.fonts?.ready.then(() => live && setFontsReady((n) => n + 1))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !size || !size.width || !size.height) return
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    const g = canvas.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, size.width, size.height)
    if (!photo || !logoDone) return
    const fitted = fitPhoto({ width: photo.naturalWidth, height: photo.naturalHeight }, size, fit)
    const z = zoom ?? { scale: 1, x: 0, y: 0 }
    const at = {
      x: size.width / 2 + (fitted.x - size.width / 2) * z.scale + z.x,
      y: size.height / 2 + (fitted.y - size.height / 2) * z.scale + z.y,
      width: fitted.width * z.scale,
      height: fitted.height * z.scale,
    }
    g.drawImage(photo, at.x, at.y, at.width, at.height)
    if (!watermark) return
    // The part of the photo that shows.
    const x0 = Math.max(0, at.x)
    const y0 = Math.max(0, at.y)
    const area = { width: Math.min(size.width, at.x + at.width) - x0, height: Math.min(size.height, at.y + at.height) - y0 }
    g.save()
    g.beginPath()
    g.rect(x0, y0, area.width, area.height)
    g.clip()
    g.translate(x0, y0)
    drawWatermark(g, area, placementArea(area, y0, size.height, clearBottom), wm, color, logoImg, dpr)
    g.restore()
  }, [size, photo, logoDone, logoImg, watermark, wm, color, fit, zoom, clearBottom, fontsReady])

  return (
    <div
      ref={boxRef}
      role="img"
      aria-label={alt}
      className={className ? `wm-photo ${className}` : 'wm-photo'}
      style={{ ...style, ...NO_SAVE }}
      data-loaded={photo && logoDone ? 'true' : undefined}
      onContextMenu={block}
      onDragStart={block}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  )
}

/**
 * Draws the watermark on a photo of size `photo`, at the canvas origin. A
 * single watermark is placed in `place`, the top part of the photo.
 */
function drawWatermark(
  g: CanvasRenderingContext2D,
  photo: Box,
  place: Box,
  wm: WatermarkSettings,
  color: string,
  logo: HTMLImageElement | null,
  dpr: number,
) {
  const sizes = watermarkSizes(photo, wm)
  const showText = wm.content !== 'logo' && wm.text.trim() !== ''
  const content = showText ? wm.content : 'logo'
  g.font = `800 ${sizes.font}px ${FONT}`
  if ('letterSpacing' in g) g.letterSpacing = `${sizes.letterSpacing}px`
  const textWidth = showText ? g.measureText(wm.text).width : 0
  const box = blockSize(sizes, content, textWidth)
  const mark = content === 'text' ? null : tintedMark(logo, color, sizes.mark, dpr)

  g.globalAlpha = wm.opacity / 100
  // The design's drop shadow keeps white readable on light photos, and dark on dark ones.
  g.shadowColor = wm.color === 'white' ? 'rgba(0,0,0,0.4)' : 'rgba(255,255,255,0.35)'
  g.shadowBlur = 2
  g.shadowOffsetY = 1
  g.fillStyle = color
  g.textAlign = 'center'
  g.textBaseline = 'top'

  // Draws one watermark with its box's top-left at the origin.
  const one = () => {
    if (mark) g.drawImage(mark, (box.width - sizes.mark) / 2, 0, sizes.mark, sizes.mark)
    if (showText) g.fillText(wm.text, box.width / 2, content === 'both' ? sizes.mark + sizes.gap : 0)
  }
  if (wm.repeat) {
    for (const c of tileCentres(photo)) {
      g.save()
      g.translate(c.x, c.y)
      g.rotate((TILE_ANGLE * Math.PI) / 180)
      g.translate(-box.width / 2, -box.height / 2)
      one()
      g.restore()
    }
  } else {
    const p = placeBlock(wm.position, place, box)
    g.translate(p.x, p.y)
    one()
  }
}

/**
 * The mark in one colour: the logo's shape filled with `color`, or the
 * default mark (the cookie outline) when there is no logo. Drawn on its own
 * canvas; a logo from the bucket taints it, which is fine (nothing reads it).
 */
function tintedMark(logo: HTMLImageElement | null, color: string, side: number, dpr: number): HTMLCanvasElement | null {
  const c = document.createElement('canvas')
  const px = Math.max(1, Math.round(side * dpr))
  c.width = px
  c.height = px
  const g = c.getContext('2d')
  if (!g) return null
  if (logo && logo.naturalWidth && logo.naturalHeight) {
    const at = fitPhoto({ width: logo.naturalWidth, height: logo.naturalHeight }, { width: px, height: px }, 'contain')
    g.drawImage(logo, at.x, at.y, at.width, at.height)
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = color
    g.fillRect(0, 0, px, px)
    return c
  }
  g.scale(px / 100, px / 100)
  g.strokeStyle = color
  g.fillStyle = color
  g.lineWidth = 5
  g.stroke(new Path2D(COOKIE_PATH))
  g.lineWidth = 7
  g.beginPath()
  g.arc(48, 53, 20, 0, Math.PI * 2)
  g.stroke()
  g.beginPath()
  g.arc(48, 53, 6, 0, Math.PI * 2)
  g.moveTo(75.5, 30)
  g.arc(70, 30, 5.5, 0, Math.PI * 2)
  g.fill()
  return c
}
