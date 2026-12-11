// Types and the logo upload for the Branding page (branding.go).
import { requestJSON, type ApiError } from './session'

/** What the Branding page edits. */
export interface BrandingSettings {
  studioName: string
  primaryColor: string
  /** The logo's key in the bucket, '' for none. A new key comes from uploadLogo. */
  logoKey: string
  whatsapp: string
  showMadeWith: boolean
  dashboardTheme: boolean
}

/** What GET and POST /api/branding return. */
export interface BrandingData extends BrandingSettings {
  logoUrl: string
  /** BASE_URL without the scheme. Set on the server. */
  linkAddress: string
  /** Storage is connected, so a logo can be uploaded. */
  storageReady: boolean
}

export const LOGO_TYPES = ['image/png', 'image/svg+xml']

/** The server's limit (internal/branding). */
export const MAX_LOGO_BYTES = 1 << 20

/** Some systems give SVG files no type: go by the name. */
export function logoType(file: File): string {
  if (file.type) return file.type
  return file.name.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : ''
}

interface LogoUpload {
  key: string
  uploadUrl: string
  contentType: string
}

/**
 * Uploads a logo straight to the bucket with a signed link from the API: it
 * never goes through the Chuno server. Returns the key to save.
 */
export async function uploadLogo(file: File): Promise<{ key: string } | { error: ApiError }> {
  const contentType = logoType(file)
  if (!LOGO_TYPES.includes(contentType)) return { error: { error: 'Use a PNG or SVG file.' } }
  if (file.size > MAX_LOGO_BYTES) return { error: { error: 'Use a logo file under 1 MB.' } }
  const res = await requestJSON<LogoUpload>('/api/branding/logo', { contentType, size: file.size })
  if (res.error) return { error: res.error }
  try {
    const put = await fetch(res.data.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': res.data.contentType },
      body: file,
    })
    if (!put.ok) throw new Error(`PUT ${put.status}`)
  } catch {
    // A refused key, or a bucket without the CORS rule (docs/storage.md → Bucket CORS).
    return { error: { error: "The logo couldn't be uploaded to your storage. Check it on the Storage page." } }
  }
  return { key: res.data.key }
}
