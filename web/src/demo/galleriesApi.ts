// The dashboard, the gallery page and its settings (galleries.go,
// gallerypage.go, gallerysettings.go, export.go) in memory.
import type { ExportPick } from '../copyPicks'
import { MSG, type GalleriesResponse, type Gallery, type GalleryPage, type GalleryPhoto, type GallerySettings, type NewGalleryRequest, type PhotosPage, type Thumbnail } from '../galleries'
import type { DemoDb, GalleryRow } from './db'
import { copySize, DAY, fail, iso, json, naturalCompare, newPIN, noContent, notFound, offsetOf, ok, page, type Ctx, type Route } from './http'

const MAX_EXPIRY_DAYS = 365
const UPLOADING_FOR = 2 * 60_000

export const expiresAt = (g: GalleryRow) => (g.firstSharedAt === null ? null : g.firstSharedAt + g.expiryDays * DAY)

/** galleryState in galleries.go. */
export function galleryState(g: GalleryRow, picks: number, now: number): Gallery['state'] {
  if (g.status === 'closed') return 'closed'
  if (g.status === 'submitted') return 'submitted'
  const exp = expiresAt(g)
  if (g.status === 'draft' || exp === null) return 'draft'
  if (now >= exp) return 'expired'
  return picks > 0 ? 'in_progress' : 'not_started'
}

/** toGallery in galleries.go. */
export function toGallery(db: DemoDb, g: GalleryRow, picks = db.countPicks(g.id)): Gallery {
  const now = db.now()
  const exp = expiresAt(g)
  const submittedAt = g.status === 'submitted' ? g.submittedAt : null
  return {
    id: g.id,
    name: g.name,
    eventType: g.eventType,
    eventDate: g.eventDate,
    albumLimit: g.albumLimit,
    expiryDays: g.expiryDays,
    firstSharedAt: g.firstSharedAt === null ? null : iso(g.firstSharedAt),
    expiresAt: exp === null ? null : iso(exp),
    pin: g.pinEnabled,
    allowMaybe: g.allowMaybe,
    watermark: g.watermark,
    fullQuality: g.fullQuality,
    downloads: g.downloads,
    status: g.status,
    state: galleryState(g, picks, now),
    photos: db.galleryPhotos(g.id).length,
    picks,
    uploading: g.lastUploadAt !== null && now - g.lastUploadAt < UPLOADING_FOR,
    submittedAt: submittedAt === null ? null : iso(submittedAt),
    new: submittedAt !== null && (g.submissionSeenAt === null || g.submissionSeenAt < submittedAt),
    photosRemovedAt: null,
    createdAt: iso(g.createdAt),
  }
}

/** The newest picks' 400 px copies (LatestPicks). */
function latest(c: Ctx, g: GalleryRow, count: number): Thumbnail[] {
  const picks = c.db
    .galleryPicks(g.id)
    .filter((k) => k.status === 'picked')
    .sort((a, b) => b.setAt - a.setAt || (a.photoId < b.photoId ? -1 : 1))
    .slice(0, count)
  return picks.map((k) => thumbnail(c, c.db.photos.find((p) => p.id === k.photoId)!))
}

function thumbnail(c: Ctx, p: DemoDb['photos'][number]): Thumbnail {
  const [width, height] = copySize(p.width, p.height, 400)
  return { id: p.id, filename: p.filename, url: c.bucket.getURL(p.key400), width, height }
}

/** A photo in the gallery page's grid (galleryPhoto in gallerypage.go). */
function galleryPhoto(c: Ctx, p: DemoDb['photos'][number]): GalleryPhoto {
  const [width, height] = copySize(p.width, p.height, 1600)
  const status = c.db.galleryPicks(p.galleryId).find((k) => k.photoId === p.id)?.status ?? 'unseen'
  return {
    ...thumbnail(c, p),
    full: { url: c.bucket.getURL(p.key1600), width, height },
    ...(p.key3000 ? { hdUrl: c.bucket.getURL(p.key3000) } : {}),
    status,
  }
}

/** GET /api/galleries/{id}'s answer for g (page in gallerypage.go). The owner sees the link and PIN. */
export function galleryPage(c: Ctx, g: GalleryRow): GalleryPage {
  const { db } = c
  const base = toGallery(db, g)
  const devices = db.galleryDevices(g.id)
  const seconds = devices.reduce((s, d) => s + d.activeSeconds, 0)
  const lastSeen = Math.max(...devices.map((d) => d.lastSeenAt))
  return {
    ...base,
    functions: db.galleryFunctions(g.id).map((f) => ({ id: f.id, name: f.name, photos: f.photos })),
    link: `${c.baseURL}/s/${g.linkToken}`,
    pinCode: g.pin ?? '',
    devices: devices.length,
    submission: base.submittedAt !== null ? { seconds, latest: latest(c, g, 8) } : null,
    progress:
      base.submittedAt === null && (base.state === 'not_started' || base.state === 'in_progress')
        ? {
            maybe: db.countMaybe(g.id),
            seen: db.seen(g.id),
            lastActivityAt: devices.length ? iso(lastSeen) : null,
            latest: latest(c, g, 16),
          }
        : null,
  }
}

function galleryOf(c: Ctx) {
  return c.db.gallery(c.params.id)
}

/** change in gallerypage.go: fn on an open gallery, answered with its page. */
function change(c: Ctx, fn: (g: GalleryRow) => Response | void): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  if (g.status === 'closed') return fail(409, 'This gallery is closed.')
  const refused = fn(g)
  return refused ?? ok(galleryPage(c, g))
}

/** expiry_days counted from the first share to now, as ExtendGallery and ReopenGallery do. */
const daysSoFar = (g: GalleryRow, now: number) => Math.ceil((now - (g.firstSharedAt ?? now)) / DAY)

function list(c: Ctx): Response {
  const { db } = c
  const galleries = [...db.galleries].sort((a, b) => b.createdAt - a.createdAt).map((g) => toGallery(db, g))
  const body: GalleriesResponse = {
    galleries,
    counts: {
      active: galleries.filter((g) => g.state !== 'closed').length,
      waiting: galleries.filter((g) => g.state === 'not_started' || g.state === 'in_progress').length,
      ready: galleries.filter((g) => g.state === 'submitted').length,
    },
    usage: db.usage(),
    limitGB: 0,
    maxExpiryDays: MAX_EXPIRY_DAYS,
    blocked: '',
    storageConnected: true,
  }
  return ok(body)
}

function create(c: Ctx): Response {
  const req = c.body as Partial<NewGalleryRequest>
  const name = typeof req.name === 'string' ? req.name.trim() : ''
  const date = typeof req.eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.eventDate) ? req.eventDate : ''
  const whole = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max
  if (!name) return fail(400, MSG.name, 'name')
  if ([...name].length > 100) return fail(400, MSG.nameLong, 'name')
  if (!['wedding', 'engagement', 'pre_wedding', 'other'].includes(req.eventType ?? '')) return fail(400, 'Pick an event.', 'eventType')
  if (!date) return fail(400, MSG.eventDate, 'eventDate')
  if (!whole(req.albumLimit, 10000)) return fail(400, MSG.albumLimit, 'albumLimit')
  if (!whole(req.expiryDays, MAX_EXPIRY_DAYS)) return fail(400, MSG.expiryDays(MAX_EXPIRY_DAYS), 'expiryDays')
  const downloads = req.downloads || 'off'
  if (!['off', 'picks', 'all'].includes(downloads)) return fail(400, 'Pick what the family can download.', 'downloads')
  const g: GalleryRow = {
    id: crypto.randomUUID(),
    name,
    eventType: req.eventType!,
    eventDate: date,
    albumLimit: req.albumLimit!,
    expiryDays: req.expiryDays!,
    firstSharedAt: null,
    pinEnabled: !!req.pin,
    pin: req.pin ? newPIN() : null,
    allowMaybe: true,
    watermark: !!req.watermark,
    fullQuality: !!req.fullQuality,
    downloads,
    status: 'draft',
    linkToken: crypto.randomUUID().replaceAll('-', '').slice(0, 22),
    submittedAt: null,
    submittedDeviceId: null,
    submissionSeenAt: null,
    lastUploadAt: null,
    createdAt: c.db.now(),
  }
  c.db.galleries.push(g)
  return json(201, toGallery(c.db, g, 0))
}

function get(c: Ctx): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  const body = galleryPage(c, g)
  // Opening the page is seeing the sent selection (SeeSubmission).
  if (g.status === 'submitted' && (g.submissionSeenAt === null || g.submissionSeenAt < (g.submittedAt ?? 0))) g.submissionSeenAt = c.db.now()
  return ok(body)
}

function photos(c: Ctx): Response {
  const g = galleryOf(c)
  const fn = c.url.searchParams.get('function')
  if (!g || !fn) return notFound()
  const rows = c.db.photos.filter((p) => p.galleryId === g.id && p.functionId === fn).sort((a, b) => naturalCompare(a.filename, b.filename))
  const { rows: shown, next } = page(rows, offsetOf(c.url), 120)
  const body: PhotosPage = { photos: shown.map((p) => galleryPhoto(c, p)), total: rows.length, next }
  return ok(body)
}

function share(c: Ctx): Response {
  return change(c, (g) => {
    if (!c.db.galleryPhotos(g.id).length) return fail(409, 'Add photos before sharing the link.')
    if (g.status === 'draft') g.status = 'shared'
    g.firstSharedAt ??= c.db.now()
  })
}

function extend(c: Ctx): Response {
  return change(c, (g) => {
    g.expiryDays = g.firstSharedAt === null ? g.expiryDays + 7 : Math.max(g.expiryDays, daysSoFar(g, c.db.now())) + 7
  })
}

function reopen(c: Ctx): Response {
  return change(c, (g) => {
    if (g.status !== 'submitted') return
    g.status = 'shared'
    g.submittedAt = null
    g.submittedDeviceId = null
    g.expiryDays = Math.max(g.expiryDays, daysSoFar(g, c.db.now())) + 3
  })
}

/** "Preview as client": a link that previews the gallery, opened in this tab (fetch.ts). */
function preview(c: Ctx): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  return new Response(null, { status: 303, headers: { Location: `/s/preview.${g.id}` } })
}

function saveSettings(c: Ctx): Response {
  const req = c.body as Partial<GallerySettings>
  return change(c, (g) => {
    const now = c.db.now()
    if (!Number.isInteger(req.albumLimit) || req.albumLimit! < 1 || req.albumLimit! > 10000) return fail(400, MSG.albumLimit, 'albumLimit')
    const days = req.expiryDays!
    if (days !== g.expiryDays) {
      if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) return fail(400, MSG.expiryDays(MAX_EXPIRY_DAYS), 'expiryDays')
      if (g.firstSharedAt !== null && g.firstSharedAt + days * DAY <= now) return fail(400, 'Pick a later date: the link would already be closed.', 'expiryDays')
    }
    if (!['off', 'picks', 'all'].includes(req.downloads ?? '')) return fail(400, 'Pick what the family can download.', 'downloads')
    Object.assign(g, {
      albumLimit: req.albumLimit,
      allowMaybe: !!req.allowMaybe,
      expiryDays: days,
      pinEnabled: !!req.pin,
      pin: req.pin && g.pin === null ? newPIN() : g.pin,
      watermark: !!req.watermark,
      fullQuality: !!req.fullQuality,
      downloads: req.downloads,
    })
  })
}

function close(c: Ctx): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  g.status = 'closed'
  return ok(galleryPage(c, g))
}

function remove(c: Ctx): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  const { db } = c
  db.galleries = db.galleries.filter((x) => x !== g)
  db.photos = db.photos.filter((p) => p.galleryId !== g.id)
  db.functions = db.functions.filter((f) => f.galleryId !== g.id)
  for (const k of db.galleryPicks(g.id)) db.picks.delete(k.photoId)
  db.devices = db.devices.filter((d) => d.galleryId !== g.id)
  return noContent()
}

/** ExportPicks, sorted by function, then filename. */
function exportPicks(db: DemoDb, g: GalleryRow) {
  const fns = db.galleryFunctions(g.id)
  return db
    .galleryPicks(g.id)
    .filter((k) => k.status === 'picked' || k.status === 'maybe')
    .map((k) => {
      const p = db.photos.find((x) => x.id === k.photoId)!
      const f = fns.find((x) => x.id === p.functionId)!
      return { f, p, k }
    })
    .sort((a, b) => a.f.position - b.f.position || a.f.name.localeCompare(b.f.name) || naturalCompare(a.p.filename, b.p.filename))
}

/** utf8BOM in export.go: Excel reads the CSV as UTF-8. */
const BOM = '﻿'

const csvCell =(s: string) => (/[",\n\r]/.test(s) || s.startsWith(' ') ? `"${s.replaceAll('"', '""')}"` : s)

/** export.go: the CSV of picks, with a BOM so Excel reads it as UTF-8. */
function exportCSV(c: Ctx): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  const lines = [['function', 'filename', 'status', 'picked_at']]
  for (const { f, p, k } of exportPicks(c.db, g)) lines.push([f.name, p.filename, k.status, iso(k.setAt).replace(/\.\d+Z$/, 'Z')])
  // exportName in export.go: characters files can't have become "-".
  const safe = [...g.name.trim()].map((ch) => ('/\\:*?"<>|'.includes(ch) || ch < ' ' ? '-' : ch)).join('')
  const name = (safe || 'Gallery') + ' - picks.csv'
  return new Response(BOM + lines.map((l) => l.map(csvCell).join(',')).join('\n') + '\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename*=utf-8''${encodeURIComponent(name)}` },
  })
}

function exportJSON(c: Ctx): Response {
  const g = galleryOf(c)
  if (!g) return notFound()
  const picks: ExportPick[] = exportPicks(c.db, g).map(({ f, p, k }) => ({
    function: f.name,
    filename: p.filename,
    status: k.status as ExportPick['status'],
    originalBytes: p.originalBytes ?? 0,
  }))
  return ok({ picks })
}

/** A new PIN for the link. */
function pin(c: Ctx): Response {
  return change(c, (g) => {
    g.pin = newPIN()
  })
}

export const galleryRoutes: Route[] = [
  ['GET', '/api/galleries', list],
  ['POST', '/api/galleries', create],
  ['GET', '/api/galleries/:id', get],
  ['DELETE', '/api/galleries/:id', remove],
  ['GET', '/api/galleries/:id/photos', photos],
  ['GET', '/api/galleries/:id/export.csv', exportCSV],
  ['GET', '/api/galleries/:id/export.json', exportJSON],
  ['POST', '/api/galleries/:id/share', share],
  ['POST', '/api/galleries/:id/extend', extend],
  ['POST', '/api/galleries/:id/reopen', reopen],
  ['GET', '/api/galleries/:id/preview', preview],
  ['PUT', '/api/galleries/:id/settings', saveSettings],
  ['POST', '/api/galleries/:id/pin', pin],
  ['POST', '/api/galleries/:id/close', close],
]
