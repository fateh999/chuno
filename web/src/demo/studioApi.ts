// The install and the studio (frontend.go, auth.go, account.go, team.go,
// branding.go, watermark.go) in memory. One owner is always signed in.
import type { BrandingData, BrandingSettings } from '../branding'
import type { AppConfig } from '../config'
import type { Session } from '../session'
import type { CreatedInvite, CreatedReset, Team } from '../team'
import { POSITIONS, type WatermarkSettings } from '../watermark'
import type { DemoDb } from './db'
import { DAY, fail, iso, noContent, notFound, ok, type Ctx, type Route } from './http'

/** Shown on every page. */
export const DEMO_NOTICE = 'Demo: nothing is saved. Reload to start over.'

const OWNER_PERMISSIONS: NonNullable<Session['user']>['permissions'] = [
  'galleries.manage',
  'exports.read',
  'photos.upload',
  'team.manage',
  'storage.manage',
  'branding.manage',
  'updates.view',
]

/** watermarkOf in watermark.go: no saved text is the studio name in capitals. */
const watermark = (db: DemoDb): WatermarkSettings => ({ ...db.studio.watermark, text: db.studio.watermark.text || db.studio.name.toUpperCase() })

/**
 * GET /api/config. The demo turns off what needs a server of its own:
 * backups, storage settings, the update check and first-run setup. Storage
 * is "set by the install", as with S3_* variables.
 */
function config(c: Ctx) {
  const s = c.db.studio
  const body: AppConfig = {
    version: 'demo',
    branding: {
      studioName: s.name,
      primaryColor: s.primaryColor,
      logoUrl: s.logoKey ? c.bucket.getURL(s.logoKey) : '',
      whatsapp: s.whatsapp,
      showMadeWith: s.showMadeWith,
      dashboardTheme: s.dashboardTheme,
    },
    watermark: watermark(c.db),
    features: { storageSettingsEditable: false, updateCheck: false, backups: false, setupCode: false, installStorage: true, email: false },
    siteNotice: DEMO_NOTICE,
  }
  return ok(body)
}

const me = (db: DemoDb) => db.users.find((u) => u.id === db.me)!

function session(c: Ctx) {
  const u = me(c.db)
  const body: Session = {
    user: { id: u.id, name: u.name, email: u.email, role: u.role, permissions: OWNER_PERMISSIONS },
    setupOpen: false,
    checklist: { studioCreated: true, brandingAdded: c.db.studio.brandingSaved, storageReady: true, teamInvited: true },
  }
  return ok(body)
}

function branding(c: Ctx) {
  const s = c.db.studio
  const body: BrandingData = {
    studioName: s.name,
    primaryColor: s.primaryColor,
    logoKey: s.logoKey,
    whatsapp: s.whatsapp,
    showMadeWith: s.showMadeWith,
    dashboardTheme: s.dashboardTheme,
    // Its own link: the Branding screen frees a blob: logo when it closes.
    logoUrl: s.logoKey ? c.bucket.ownURL(s.logoKey) : '',
    linkAddress: c.baseURL.replace(/^https?:\/\//, ''),
    storageReady: true,
  }
  return ok(body)
}

/** branding.WhatsApp: + and digits, or '' for none; null when it isn't a number. */
function whatsApp(s: string): string | null {
  let n = ''
  for (const ch of s.trim()) {
    if (' -.() '.includes(ch)) continue
    if ((ch === '+' && !n) || (ch >= '0' && ch <= '9')) n += ch
    else return null
  }
  if (!n) return ''
  if (n.startsWith('00')) n = '+' + n.slice(2)
  const digits = n.replace(/^\+/, '')
  return !n.startsWith('+') || digits.length < 8 || digits.length > 15 || digits[0] === '0' ? null : n
}

function saveBranding(c: Ctx) {
  const req = c.body as BrandingSettings
  const name = (req.studioName ?? '').trim()
  const color = (req.primaryColor ?? '').trim()
  const wa = whatsApp(req.whatsapp ?? '')
  if (!name || [...name].length > 100) return fail(400, 'Enter your studio name.', 'studioName')
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return fail(400, 'Enter a colour like #9C2B5C.', 'primaryColor')
  if (wa === null) return fail(400, 'Enter the number with + and the country code, like +91 98765 43210.', 'whatsapp')
  const s = c.db.studio
  // A new logo must have been uploaded (checkUploadedLogo).
  if (req.logoKey && req.logoKey !== s.logoKey && !c.bucket.has(req.logoKey)) return fail(400, "The logo didn't finish uploading. Upload it again.", 'logo')
  Object.assign(s, {
    name,
    primaryColor: color.toUpperCase(),
    whatsapp: wa,
    showMadeWith: !!req.showMadeWith,
    dashboardTheme: !!req.dashboardTheme,
    logoKey: req.logoKey ?? '',
    brandingSaved: true,
  })
  return branding(c)
}

function saveWatermark(c: Ctx) {
  const req = c.body as WatermarkSettings
  const text = (req.text ?? '').trim()
  const option = 'Pick one of the options.'
  if (!['both', 'logo', 'text'].includes(req.content)) return fail(400, option, 'content')
  if (!POSITIONS.includes(req.position)) return fail(400, option, 'position')
  if (!['small', 'medium', 'large'].includes(req.size)) return fail(400, option, 'size')
  if (!['white', 'black', 'studio'].includes(req.color)) return fail(400, option, 'color')
  if (!Number.isInteger(req.opacity) || req.opacity < 10 || req.opacity > 100) return fail(400, 'Pick an opacity from 10% to 100%.', 'opacity')
  if ([...text].length > 40 || (!text && req.content !== 'logo')) return fail(400, 'Enter the watermark text, up to 40 characters.', 'text')
  c.db.studio.watermark = { content: req.content, text, position: req.position, repeat: !!req.repeat, size: req.size, opacity: req.opacity, color: req.color }
  return ok(watermark(c.db))
}

function team(c: Ctx) {
  const body: Team = {
    members: c.db.users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      lastActiveAt: u.lastSeenAt === null ? null : iso(u.lastSeenAt),
      you: u.id === c.db.me,
    })),
    invites: c.db.invites.map((i) => ({ ...i, expiresAt: iso(i.expiresAt) })),
  }
  return ok(body)
}

const ROLES = ['editor', 'uploader']

/** Invites work in memory: the invite shows as pending, with a link that goes nowhere. */
function invite(c: Ctx) {
  const req = c.body as { name?: string; email?: string; role?: string }
  const name = (req.name ?? '').trim()
  const email = (req.email ?? '').trim()
  if (!name || [...name].length > 100) return fail(400, 'Enter a name.', 'name')
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, 'Enter a valid email address.', 'email')
  if (!ROLES.includes(req.role ?? '')) return fail(400, 'Pick Editor or Uploader.', 'role')
  const { db } = c
  if (db.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) return fail(409, 'Someone on the team already uses this email.', 'email')
  db.invites = db.invites.filter((i) => i.email.toLowerCase() !== email.toLowerCase())
  const row = { id: crypto.randomUUID(), name, email, role: req.role as 'editor' | 'uploader', expiresAt: db.now() + 2 * DAY }
  db.invites.push(row)
  const body: CreatedInvite = { invite: { ...row, expiresAt: iso(row.expiresAt) }, link: `${c.baseURL}/join/demo-${row.id.slice(0, 8)}` }
  return ok(body)
}

function revoke(c: Ctx) {
  const before = c.db.invites.length
  c.db.invites = c.db.invites.filter((i) => i.id !== c.params.id)
  return before === c.db.invites.length ? notFound() : noContent()
}

/** The owner can't be changed or removed (SetMemberRole and RemoveMember skip the owner). */
const member = (c: Ctx) => c.db.users.find((u) => u.id === c.params.id && u.role !== 'owner')

function setRole(c: Ctx) {
  const role = (c.body as { role?: string }).role ?? ''
  if (!ROLES.includes(role)) return fail(400, 'Pick Editor or Uploader.', 'role')
  const u = member(c)
  if (!u) return notFound()
  u.role = role as 'editor' | 'uploader'
  return noContent()
}

function removeMember(c: Ctx) {
  const u = member(c)
  if (!u) return notFound()
  c.db.users = c.db.users.filter((x) => x !== u)
  return noContent()
}

function resetLink(c: Ctx) {
  const u = member(c)
  if (!u) return notFound()
  const body: CreatedReset = { name: u.name, link: `${c.baseURL}/reset/demo-${u.id.slice(-8)}`, expiresAt: iso(c.db.now() + 2 * DAY) }
  return ok(body)
}

const DEVICE = '7a2d4c6e-0000-4000-8000-000000000001'

function devices(c: Ctx) {
  return ok({ devices: [{ id: DEVICE, label: 'This browser', lastSeen: iso(c.db.now()), current: true }] })
}

function profile(c: Ctx) {
  const req = c.body as { name?: string; email?: string }
  const name = (req.name ?? '').trim()
  const email = (req.email ?? '').trim()
  if (!name) return fail(400, 'Enter your name.', 'name')
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, 'Enter a valid email address.', 'email')
  Object.assign(me(c.db), { name, email })
  return ok({ name, email })
}

function password(c: Ctx) {
  const req = c.body as { newPassword?: string }
  if ((req.newPassword ?? '').length < 10) return fail(400, 'Use at least 10 characters.', 'newPassword')
  return ok({ ok: true })
}

export const studioRoutes: Route[] = [
  ['GET', '/api/config', config],
  ['GET', '/api/session', session],
  ['POST', '/api/logout', noContent],
  ['GET', '/api/branding', branding],
  ['POST', '/api/branding', saveBranding],
  ['GET', '/api/watermark', (c) => ok(watermark(c.db))],
  ['POST', '/api/watermark', saveWatermark],
  ['GET', '/api/team', team],
  ['POST', '/api/invites', invite],
  ['POST', '/api/invites/:id/revoke', revoke],
  ['POST', '/api/team/:id/role', setRole],
  ['POST', '/api/team/:id/remove', removeMember],
  ['POST', '/api/team/:id/reset-link', resetLink],
  ['GET', '/api/account/devices', devices],
  ['POST', '/api/account/devices/logout-others', noContent],
  ['POST', '/api/account/devices/:id/logout', (c) => (c.params.id === DEVICE ? noContent() : notFound())],
  ['POST', '/api/account/profile', profile],
  ['POST', '/api/account/password', password],
  ['GET', '/api/update', () => ok({ update: null })],
]
