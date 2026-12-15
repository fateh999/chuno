import type { Role } from './session'

/** What GET /api/team returns. */
export interface Team {
  members: Member[]
  invites: Invite[]
}

export interface Member {
  id: string
  name: string
  email: string
  role: Role
  lastActiveAt: string | null
  you: boolean
}

export interface Invite {
  id: string
  name: string
  email: string
  role: Role
  expiresAt: string
}

/** What POST /api/invites returns. The link is shown once: the server keeps only a hash. */
export interface CreatedInvite {
  invite: Invite
  link: string
}

/** What POST /api/team/{id}/reset-link returns. Shown once, like an invite link. */
export interface CreatedReset {
  name: string
  link: string
  expiresAt: string
}

export type InviteRole = Exclude<Role, 'owner'>

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', editor: 'Editor', uploader: 'Uploader' }

/** "an" before Editor and Uploader. */
export const articleFor = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a')

/** "an Editor", "an Uploader". */
export const withArticle = (word: string) => `${articleFor(word)} ${word}`

/** "48 hours", "1 hour": what's left until `iso`, rounded up. */
export function hoursLeft(iso: string, now = Date.now()) {
  const h = Math.max(1, Math.ceil((Date.parse(iso) - now) / 3_600_000))
  return h === 1 ? '1 hour' : `${h} hours`
}

/** "today", "yesterday", "2 days ago". */
export function lastActive(iso: string | null, now = new Date()) {
  if (!iso) return 'not active yet'
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const days = Math.round((day(now) - day(new Date(iso))) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  return `${days} days ago`
}

/** The link as the design shows it: no scheme, the token cut short. */
export function shortLink(link: string, tokenChars: number) {
  const bare = link.replace(/^https?:\/\//, '')
  const i = bare.lastIndexOf('/') + 1
  return bare.slice(0, i + tokenChars) + '…'
}

/** The design's WhatsApp message. *…* is bold in WhatsApp. */
export function inviteMessage(name: string, studio: string, role: InviteRole, link: string) {
  return [
    `Hi ${name}! You're invited to join *${studio}* on Chuno Photos as ${withArticle(ROLE_LABEL[role])}.`,
    'Set up your account here (works once, valid 48 hrs):',
    link,
  ].join('\n')
}

/** The WhatsApp message for a password reset link. */
export function resetMessage(name: string, studio: string, link: string) {
  return [
    `Hi ${name}! Here's a link to set a new password for *${studio}* on Chuno Photos.`,
    'It works once and is valid for 48 hrs:',
    link,
  ].join('\n')
}

export const whatsAppURL = (message: string) => `https://wa.me/?text=${encodeURIComponent(message)}`
