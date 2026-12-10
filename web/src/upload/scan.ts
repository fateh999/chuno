// Reading a dropped or picked event folder: which files are photos, which
// function (subfolder) each belongs to, and what the folder check reports.

export type FileKind = 'jpeg' | 'heic' | 'raw' | 'other'

const KINDS: Record<string, FileKind> = {}
for (const ext of ['jpg', 'jpeg', 'jpe', 'jfif']) KINDS[ext] = 'jpeg'
for (const ext of ['heic', 'heif', 'hif']) KINDS[ext] = 'heic'
// Camera RAW formats. The browser can't open any of them.
for (const ext of 'cr2 cr3 crw nef nrw arw srf sr2 raf orf rw2 rwl dng pef srw raw 3fr iiq x3f erf kdc mrw mos'.split(' ')) KINDS[ext] = 'raw'

/** What kind of file a name is, by its extension. */
export function fileKind(name: string): FileKind {
  const dot = name.lastIndexOf('.')
  return (dot > 0 && KINDS[name.slice(dot + 1).toLowerCase()]) || 'other'
}

/** Files the system makes, which nobody dropped on purpose. */
export const isHidden = (name: string) => name.startsWith('.') || name === 'Thumbs.db' || name === 'desktop.ini'

/**
 * A function name from a folder name: "02_Sangeet-Night" → "Sangeet-Night",
 * "01. Haldi" → "Haldi". Numbers that only set the order are dropped and
 * underscores become spaces. A name that is only a number is kept.
 */
export function functionName(folder: string): string {
  const spaced = folder.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  const bare = spaced.replace(/^\d{1,3}\s*[-.)]?\s+/, '').replace(/^\d{1,3}[-.)]\s*/, '').trim()
  return (bare || spaced || 'Photos').slice(0, 100)
}

/** One photo to upload. */
export interface ScannedPhoto {
  file: File
  /** Path inside the dropped folder, for sorting and messages. */
  path: string
  function: string
  kind: 'jpeg' | 'heic'
}

export interface FolderCheck {
  jpeg: number
  heic: number
  raw: number
  /** Not photos (videos, PDFs, PNG exports, ...). Skipped. */
  other: number
}

export interface ScanResult {
  photos: ScannedPhoto[]
  check: FolderCheck
  /** Function names, in folder order. */
  functions: string[]
}

/** A file and its path, "Event/Haldi/DSC_0001.JPG" or just "DSC_0001.JPG". */
export interface PathFile {
  file: File
  path: string
}

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/**
 * The folder check and the photos to upload. Each subfolder of the dropped
 * folder becomes a function; deeper folders belong to their top subfolder.
 * Photos loose in the dropped folder use its own name; loose files dropped
 * without a folder go to "Photos".
 */
export function scanFiles(files: PathFile[]): ScanResult {
  const check: FolderCheck = { jpeg: 0, heic: 0, raw: 0, other: 0 }
  const found: { photo: ScannedPhoto; folder: string }[] = []
  for (const { file, path } of files) {
    const parts = path.split('/').filter(Boolean)
    if (parts.some(isHidden)) continue
    const kind = fileKind(file.name)
    check[kind]++
    if (kind !== 'jpeg' && kind !== 'heic') continue
    const folder = parts.length >= 3 ? parts[1] : parts.length === 2 ? parts[0] : 'Photos'
    found.push({ folder, photo: { file, path, kind, function: functionName(folder) } })
  }
  found.sort((a, b) => natural.compare(a.folder, b.folder) || natural.compare(a.photo.path, b.photo.path))
  const photos = found.map((f) => f.photo)
  return { photos, check, functions: [...new Set(photos.map((p) => p.function))] }
}

/** Files from <input webkitdirectory>, which carry their path. */
export function filesFromInput(list: FileList): PathFile[] {
  return [...list].map((file) => ({ file, path: file.webkitRelativePath || file.name }))
}

/** Every file in a drop, walking into folders. */
export async function filesFromDrop(items: DataTransferItemList): Promise<PathFile[]> {
  const entries = [...items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e)
  const out: PathFile[] = []
  async function walk(entry: FileSystemEntry, path: string): Promise<void> {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail))
      out.push({ file, path })
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // readEntries returns at most 100 at a time: read until it's empty.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
      if (!batch.length) break
      for (const child of batch) await walk(child, `${path}/${child.name}`)
    }
  }
  for (const e of entries) await walk(e, e.name)
  return out
}
