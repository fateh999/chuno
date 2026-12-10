// Types and formatting for the Storage page (storage.go).

export type Provider = 'r2' | 's3' | 'other'

export interface StorageTest {
  write: boolean
  read: boolean
  delete: boolean
}

/** What GET /api/storage returns (storage.go). */
export interface StorageStatus {
  connection: {
    source: 'install' | 'app'
    provider?: Provider
    endpoint?: string
    bucket?: string
    test: StorageTest | null
    testedAt: string | null
    failure: string
    failingSince: string | null
  } | null
  editable: boolean
  usage: { bytes: number; photos: number; galleries: number }
  limitGB: number
}

/** "9 Dec, 11:40 AM" */
export function shortDateTime(iso: string): string {
  const d = new Date(iso)
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${day}, ${time}`
}

/** "3.2 GB" */
export function gigabytes(bytes: number): string {
  if (bytes === 0) return '0 GB'
  const gb = bytes / 1e9
  if (gb < 0.1) return '< 0.1 GB'
  return `${gb.toLocaleString('en', { maximumFractionDigits: gb < 10 ? 1 : 0 })} GB`
}
