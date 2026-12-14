// The family's side of a client link (client.go, clientpicks.go,
// clientreview.go, clientsubmit.go, clientdownloads.go) in memory.
import type { ClientView } from '../client'
import type { DownloadFile, DownloadList } from '../downloads'
import type { PickChange, PickStatus, ReviewPage, Selection, SelectionSync, SwipePhotos } from '../picks'
import type { DemoDb, GalleryRow, PhotoRow } from './db'
import { expiresAt, galleryState } from './galleriesApi'
import { copySize, DAY, fail, iso, naturalCompare, noContent, notFound, offsetOf, ok, page, type Ctx, type Route } from './http'

const MSG = {
  needPIN: 'Enter the PIN first.',
  wrongPIN: "That PIN isn't right. Try again.",
  badDevice: 'Reload the page and try again.',
  preview: "Preview: your swipes aren't saved.",
  shut: 'Selections for this gallery are closed.',
  submitted: 'Your family already sent the selection. Ask the studio to reopen it to make changes.',
  badPick: "That change can't be saved. Reload the page and try again.",
  noMaybe: 'Maybe is turned off for this gallery.',
  nothingPicked: 'Select at least one photo before sending.',
  downloadsOff: "This gallery doesn't allow downloads.",
  notPicked: 'Only selected photos can be downloaded from this gallery.',
}

const PREVIEW = 'preview.'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isPreview = (c: Ctx) => c.params.token.startsWith(PREVIEW)

/** The link's gallery: a family's link, or a preview of one. */
function galleryOf(c: Ctx): GalleryRow | undefined {
  const t = c.params.token
  return t.startsWith(PREVIEW) ? c.db.gallery(t.slice(PREVIEW.length)) : c.db.galleries.find((g) => g.linkToken === t)
}

/** Whether this browser may see the photos: no PIN, the PIN entered, or a preview. */
const unlocked = (c: Ctx, g: GalleryRow) => isPreview(c) || !g.pinEnabled || c.db.unlocked.has(g.id)

/** clientState in client.go. */
function clientState(g: GalleryRow, open: boolean, now: number): ClientView['state'] {
  const state = galleryState(g, 0, now)
  if (state === 'closed') return 'closed'
  if (state === 'expired') return 'expired'
  if (!open) return 'pin'
  return state === 'submitted' ? 'submitted' : 'open'
}

/** Picks over every phone, how far each function was seen, and the phones picking now (selection in clientpicks.go). */
function selection(db: DemoDb, g: GalleryRow): Selection {
  const now = db.now()
  const seen: Record<string, number> = {}
  for (const k of db.galleryPicks(g.id)) {
    if (k.status === 'unseen') continue
    const fn = db.photos.find((p) => p.id === k.photoId)!.functionId
    seen[fn] = (seen[fn] ?? 0) + 1
  }
  const phones = db.galleryDevices(g.id).filter((d) => d.startedAt !== null && d.lastSeenAt > now - 60_000).length
  return { picks: db.countPicks(g.id), seen, phones, albumLimit: g.albumLimit }
}

/** view in client.go. Open galleries record the device, when one is given. */
function view(c: Ctx, g: GalleryRow, open: boolean, device: string): ClientView {
  const { db } = c
  const now = db.now()
  const preview = isPreview(c)
  const v: ClientView = { state: clientState(g, open, now), name: g.name, eventType: g.eventType, albumLimit: g.albumLimit, expiresAt: null, daysLeft: null }
  if (preview) v.preview = true
  const exp = expiresAt(g)
  if (exp !== null) {
    v.expiresAt = iso(exp)
    v.daysLeft = Math.max(0, Math.ceil((exp - now - 60_000) / DAY))
  }
  const sel = selection(db, g)
  if (open && v.state !== 'closed') v.picks = sel.picks
  if ((v.state === 'open' || v.state === 'submitted') && g.downloads !== 'off') v.downloads = g.downloads
  if (v.state === 'submitted') {
    const devices = db.galleryDevices(g.id)
    v.submission = {
      at: iso(g.submittedAt!),
      byThisPhone: !!device && device === g.submittedDeviceId,
      seen: db.seen(g.id),
      seconds: devices.reduce((s, d) => s + d.activeSeconds, 0),
    }
    return v
  }
  if (v.state !== 'open') return v
  if (g.watermark) v.watermark = true
  if (g.allowMaybe) v.allowMaybe = true
  const fns = db.galleryFunctions(g.id)
  v.functions = fns.map((f) => ({ id: f.id, name: f.name, photos: f.photos, seen: sel.seen[f.id] ?? 0 }))
  v.photos = fns.reduce((s, f) => s + f.photos, 0)
  if (device && !preview && db.openDevice(g.id, device)) v.returning = true
  const first = fns.flatMap((f) => db.photos.filter((p) => p.functionId === f.id).sort((a, b) => naturalCompare(a.filename, b.filename)))[0]
  if (first) {
    const [width, height] = copySize(first.width, first.height, 1600)
    v.cover = { url: c.bucket.getURL(first.key1600), width, height }
  }
  return v
}

type Body = { deviceId?: string; pin?: string; changes?: PickChange[]; seconds?: number }

/** Runs fn on the link's gallery; a device-less request (deviceId: false) skips the device check. */
function withGallery(c: Ctx, fn: (g: GalleryRow, device: string) => Response, needDevice = true): Response {
  const device = (c.body as Body | undefined)?.deviceId ?? ''
  if (needDevice && !UUID.test(device)) return fail(400, MSG.badDevice)
  const g = galleryOf(c)
  return g ? fn(g, device) : notFound()
}

/** openGallery and sentGallery in clientpicks.go: only when the phone may look (sent: and the selection is sent). */
function clientGallery(c: Ctx, sent: boolean, fn: (g: GalleryRow) => Response): Response {
  return withGallery(
    c,
    (g) => {
      switch (clientState(g, unlocked(c, g), c.db.now())) {
        case 'pin':
          return fail(403, MSG.needPIN)
        case 'expired':
        case 'closed':
          return fail(409, MSG.shut)
        case 'submitted':
          if (!sent) return fail(409, MSG.submitted)
      }
      return fn(g)
    },
    false,
  )
}

const noPreview = (c: Ctx, h: (c: Ctx) => Response) => (isPreview(c) ? fail(403, MSG.preview) : h(c))

const open = (c: Ctx) => withGallery(c, (g, device) => ok(view(c, g, unlocked(c, g), device)))

function pin(c: Ctx) {
  return withGallery(c, (g, device) => {
    if (g.pinEnabled && clientState(g, false, c.db.now()) === 'pin') {
      if (!g.pin || (c.body as Body).pin !== g.pin) return fail(403, MSG.wrongPIN, 'pin')
      c.db.unlocked.add(g.id)
    }
    return ok(view(c, g, true, device))
  })
}

function start(c: Ctx) {
  return withGallery(c, (g, device) => {
    const st = clientState(g, unlocked(c, g), c.db.now())
    if (st === 'pin') return fail(403, MSG.needPIN)
    if (st !== 'open') return ok(view(c, g, unlocked(c, g), ''))
    c.db.openDevice(g.id, device)
    const d = c.db.device(g.id, device)!
    d.startedAt ??= c.db.now()
    return noContent()
  })
}

function swipePhoto(c: Ctx, g: GalleryRow, p: PhotoRow) {
  const [width, height] = copySize(p.width, p.height, 1600)
  return {
    id: p.id,
    filename: p.filename,
    url: c.bucket.getURL(p.key1600),
    width,
    height,
    ...(g.fullQuality && p.key3000 ? { hdUrl: c.bucket.getURL(p.key3000) } : {}),
    status: c.db.statusOf(p.id),
  }
}

function photos(c: Ctx) {
  const fn = c.url.searchParams.get('function')
  if (!fn) return notFound()
  return clientGallery(c, false, (g) => {
    const rows = c.db.photos.filter((p) => p.galleryId === g.id && p.functionId === fn).sort((a, b) => naturalCompare(a.filename, b.filename))
    const { rows: shown, next } = page(rows, offsetOf(c.url), 100)
    const body: SwipePhotos = { photos: shown.map((p) => swipePhoto(c, g, p)), total: rows.length, next }
    return ok(body)
  })
}

/** savePicks in clientpicks.go: the newest change to a photo wins; the album limit holds over every phone. */
function savePicks(c: Ctx) {
  const req = c.body as Body
  const device = req.deviceId ?? ''
  if (!UUID.test(device)) return fail(400, MSG.badDevice)
  return clientGallery(c, false, (g) => {
    const { db } = c
    const changes = req.changes ?? []
    const statuses: PickStatus[] = ['picked', 'maybe', 'skipped', 'unseen']
    if (changes.length > 200) return fail(400, MSG.badPick)
    for (const ch of changes) {
      if (ch.status === 'maybe' && !g.allowMaybe) return fail(400, MSG.noMaybe)
      if (!statuses.includes(ch.status) || !UUID.test(ch.photoId)) return fail(400, MSG.badPick)
    }
    const now = db.now()
    let picked = db.countPicks(g.id)
    const refused: string[] = []
    for (const ch of changes) {
      // A photo of another gallery changes nothing (SetPick in client.sql).
      if (!db.photos.some((p) => p.id === ch.photoId && p.galleryId === g.id)) continue
      const t = Date.parse(ch.at)
      const at = Number.isFinite(t) && t < now ? t : now
      const saved = db.picks.get(ch.photoId)
      if (saved && saved.setAt > at) continue
      const before = saved?.status ?? 'unseen'
      if (ch.status === 'picked' && before !== 'picked' && picked >= g.albumLimit) {
        refused.push(ch.photoId)
        continue
      }
      db.picks.set(ch.photoId, { photoId: ch.photoId, galleryId: g.id, status: ch.status, setAt: at, deviceId: device, updatedAt: now })
      picked += (ch.status === 'picked' ? 1 : 0) - (before === 'picked' ? 1 : 0)
      if (ch.status !== 'unseen') db.addView(g.id, ch.photoId)
    }
    const d = db.device(g.id, device)
    if (d) {
      d.activeSeconds += Math.min(Math.max(req.seconds ?? 0, 0), 15 * 60)
      d.lastSeenAt = now
    }
    const body: Selection = { ...selection(db, g), ...(refused.length ? { refused } : {}) }
    return ok(body)
  })
}

function syncPicks(c: Ctx) {
  const device = c.url.searchParams.get('device') ?? ''
  if (!UUID.test(device)) return fail(400, MSG.badDevice)
  const since = c.url.searchParams.get('since') ?? ''
  const sinceMs = since ? Date.parse(since) : 0
  if (since && !Number.isFinite(sinceMs)) return fail(400, MSG.badPick)
  return clientGallery(c, true, (g) => {
    const { db } = c
    const now = db.now()
    const d = db.device(g.id, device)
    if (d && !isPreview(c)) d.lastSeenAt = now
    const changes = since ? db.galleryPicks(g.id).filter((k) => k.updatedAt > sinceMs - 30_000) : []
    const body: SelectionSync = {
      ...selection(db, g),
      ...(g.status === 'submitted' ? { submitted: true } : {}),
      changes: changes.map((k) => ({ photoId: k.photoId, status: k.status })),
      cursor: iso(now),
    }
    return ok(body)
  })
}

function review(c: Ctx) {
  const filter = c.url.searchParams.get('filter')
  const status = filter === 'all' ? '' : filter === 'maybe' ? 'maybe' : 'picked'
  return clientGallery(c, true, (g) => {
    const { db } = c
    const fns = db.galleryFunctions(g.id)
    const pos = (p: PhotoRow) => fns.find((f) => f.id === p.functionId)!.position
    const rows = db.galleryPhotos(g.id)
      .filter((p) => !status || db.statusOf(p.id) === status)
      .sort((a, b) => pos(a) - pos(b) || naturalCompare(a.filename, b.filename))
    const { rows: shown, next } = page(rows, offsetOf(c.url), 120)
    const body: ReviewPage = {
      photos: shown.map((p) => ({ ...swipePhoto(c, g, p), functionId: p.functionId, thumb: c.bucket.getURL(p.key400) })),
      total: rows.length,
      next,
      picks: db.countPicks(g.id),
      maybe: db.countMaybe(g.id),
    }
    return ok(body)
  })
}

function submit(c: Ctx) {
  const device = (c.body as Body).deviceId ?? ''
  if (!UUID.test(device)) return fail(400, MSG.badDevice)
  return clientGallery(c, true, (g) => {
    if (g.status !== 'submitted') {
      if (c.db.countPicks(g.id) === 0) return fail(409, MSG.nothingPicked)
      g.status = 'submitted'
      g.submittedAt = c.db.now()
      g.submittedDeviceId = device
    }
    return ok(view(c, g, true, device))
  })
}

/** The photos the family may download, sorted like the gallery. */
function downloadable(db: DemoDb, g: GalleryRow) {
  const fns = db.galleryFunctions(g.id)
  return db
    .galleryPhotos(g.id)
    .filter((p) => g.downloads === 'all' || db.statusOf(p.id) === 'picked')
    .map((p) => ({ p, f: fns.find((f) => f.id === p.functionId)! }))
    .sort((a, b) => a.f.position - b.f.position || a.f.name.localeCompare(b.f.name) || naturalCompare(a.p.filename, b.p.filename))
}

/** The sharpest clean copy: 3000 px, else 1600 px. */
const sharpest = (p: PhotoRow): [string, number] => (p.key3000 && p.bytes3000 ? [p.key3000, p.bytes3000] : [p.key1600, p.bytes1600])

const downloadName = (p: PhotoRow) => (p.filename.replace(/\.[^.]*$/, '') || 'photo') + (p.format === 'jpeg' ? '.jpg' : '.webp')

function downloads(c: Ctx) {
  return clientGallery(c, true, (g) => {
    if (g.downloads === 'off') return fail(403, MSG.downloadsOff)
    const seen = new Map<string, number>()
    const files: DownloadFile[] = downloadable(c.db, g).map(({ p, f }) => {
      const [key, bytes] = sharpest(p)
      let name = downloadName(p)
      const k = `${f.name}/${name}`.toLowerCase()
      const n = (seen.get(k) ?? 0) + 1
      seen.set(k, n)
      if (n > 1) name = name.replace(/(\.[^.]*)$/, ` (${n})$1`)
      return { id: p.id, name, function: f.name, url: c.bucket.getURL(key), bytes }
    })
    const body: DownloadList = { files, bytes: files.reduce((s, f) => s + f.bytes, 0) }
    return ok(body)
  })
}

function download(c: Ctx) {
  return clientGallery(c, true, (g) => {
    if (g.downloads === 'off') return fail(403, MSG.downloadsOff)
    const p = c.db.photos.find((x) => x.id === c.params.photo && x.galleryId === g.id)
    if (!p) return notFound()
    if (g.downloads === 'picks' && c.db.statusOf(p.id) !== 'picked') return fail(403, MSG.notPicked)
    const [key, bytes] = sharpest(p)
    const name = downloadName(p)
    const body: DownloadFile = { id: p.id, name, function: '', url: c.bucket.downloadURL(key, name), bytes }
    return ok(body)
  })
}

const T = '/api/client/:token'

export const clientRoutes: Route[] = [
  ['POST', `${T}/open`, open],
  ['POST', `${T}/pin`, (c) => noPreview(c, pin)],
  ['POST', `${T}/start`, (c) => noPreview(c, start)],
  ['GET', `${T}/photos`, photos],
  ['GET', `${T}/picks`, syncPicks],
  ['GET', `${T}/review`, review],
  ['POST', `${T}/picks`, (c) => noPreview(c, savePicks)],
  ['POST', `${T}/submit`, (c) => noPreview(c, submit)],
  ['GET', `${T}/downloads`, downloads],
  ['GET', `${T}/downloads/:photo`, download],
]
