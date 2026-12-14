// The demo's "bucket": signed links without a bucket. Sample photos are the
// demo's own static files; uploads (photos, a logo) are kept in memory as
// Blobs and shown through blob: URLs. Upload links use a made-up scheme the
// demo's fetch answers, so nothing leaves the browser.

export const PUT_PREFIX = 'demo-bucket://put/'

export class DemoBucket {
  private files = new Map<string, { blob: Blob; url: string }>()
  /** Where the static sample files are: the demo's base path. */
  private base: string
  constructor(base: string) {
    this.base = base
  }

  /** A "signed" PUT link for key. */
  putURL = (key: string) => PUT_PREFIX + encodeURIComponent(key)

  /** The key a PUT link is for, or null when it isn't one. */
  keyOf = (url: string) => (url.startsWith(PUT_PREFIX) ? decodeURIComponent(url.slice(PUT_PREFIX.length)) : null)

  put(key: string, blob: Blob) {
    const old = this.files.get(key)
    if (old) URL.revokeObjectURL(old.url)
    this.files.set(key, { blob, url: URL.createObjectURL(blob) })
  }

  has = (key: string) => this.files.has(key)
  blob = (key: string) => this.files.get(key)?.blob

  /** A "signed" GET link: the same for the whole page load, so the browser caches it. */
  getURL = (key: string) => this.files.get(key)?.url ?? this.base + key

  /** A GET link the caller may free with URL.revokeObjectURL. */
  ownURL = (key: string) => {
    const blob = this.blob(key)
    return blob ? URL.createObjectURL(blob) : this.getURL(key)
  }

  /** A link that saves the file as name, like a bucket's Content-Disposition: attachment. */
  downloadURL = (key: string, name: string) => `${this.getURL(key)}#download=${encodeURIComponent(name)}`
}
