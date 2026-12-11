// Types and formatting for the Backups card (backups.go).

/** What GET /api/backups returns. */
export interface BackupStatus {
  /** The nightly backup's switch. */
  on: boolean
  lastBackupAt: string | null
  lastBackupBytes: number
  /** A backup is being made, or is queued and not tried yet. */
  running: boolean
  /** Why the last backup failed; '' when it worked. */
  error: string
  failedAt: string | null
}

/** What GET /api/backups/latest returns: a short-lived link straight to the bucket. */
export interface BackupDownload {
  url: string
  fileName: string
  bytes: number
}

/** One backup in the bucket (GET /api/backups/files). */
export interface BackupFile {
  key: string
  createdAt: string
  bytes: number
}

/** What POST /api/setup/backups returns. */
export interface SetupBackups {
  /** The bucket's name; '' for the install's own storage. */
  bucket: string
  /** Newest first. */
  backups: BackupFile[]
  /** What the newest backup holds; null if it couldn't be read. */
  latest: { studioName: string; galleries: number; members: number } | null
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/** "Friend Studios · 4 galleries · 3 team members" */
export function backupSummary(s: NonNullable<SetupBackups['latest']>): string {
  return [s.studioName, plural(s.galleries, 'gallery', 'galleries'), plural(s.members, 'team member', 'team members')]
    .filter(Boolean)
    .join(' · ')
}

const time = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

/** "Today, 2:00 AM", "Yesterday, 2:00 AM" or "9 Dec, 2:00 AM". */
export function dayAndTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day(now) - day(d)) / 86_400_000)
  if (days === 0) return `Today, ${time(d)}`
  if (days === 1) return `Yesterday, ${time(d)}`
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return `${d.toLocaleDateString('en-GB', opts)}, ${time(d)}`
}

/** "4.8 MB", "320 KB" */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`
  if (bytes < 1e9) return `${(bytes / 1e6).toLocaleString('en', { maximumFractionDigits: 1 })} MB`
  return `${(bytes / 1e9).toLocaleString('en', { maximumFractionDigits: 1 })} GB`
}
