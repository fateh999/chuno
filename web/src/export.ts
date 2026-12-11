// Export for album design: the CSV (export.go) and the AI instructions that
// explain how to copy the picked originals with it.

export type ComputerOS = 'Mac' | 'Windows'

/** The CSV of a gallery's picks. */
export const exportURL = (galleryId: string) => `/api/galleries/${encodeURIComponent(galleryId)}/export.csv`

/** The photographer's computer, guessed from the browser. They can switch it. */
export const guessOS = (ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): ComputerOS => (/Windows/i.test(ua) ? 'Windows' : 'Mac')

/**
 * What to paste into an AI chat with the CSV, so it writes the copy
 * commands. Copy only: the photographer's files are never moved, renamed,
 * deleted or overwritten. The columns match exportHeader in export.go.
 */
export function aiInstructions(galleryName: string, os: ComputerOS): string {
  const shell = os === 'Mac' ? 'Terminal on my Mac' : 'PowerShell on my Windows computer'
  const folder = `${galleryName.trim() || 'Gallery'} - album picks`
  return `I'm a photographer. Help me copy the photos a family picked for their album into a new folder. I've attached the CSV of their picks.

The CSV has one row per photo, with these columns:
- function: the part of the event, like Haldi or Wedding. It matches a subfolder of my event folder, whose name may have a number or date in front, like "02_Haldi".
- filename: the photo's file name, exactly as on my computer.
- status: "picked" for the album, "maybe" for photos the family wasn't sure about.
- picked_at: when the photo was picked, in UTC.

My event folder is: [type the folder's path here, or drag the folder into this chat]

Give me commands to paste into ${shell} that:
1. Make a new folder named "${folder}" next to the event folder, with one subfolder per function.
2. Copy each file whose status is "picked" from the event folder into its function's subfolder in the new folder. Look in the function's subfolder of the event folder, including folders inside it: the same file name can appear in more than one function.
3. Only copy. Never move, rename, delete or overwrite any file. If a file is already in the new folder, skip it and say so.
4. At the end, say how many files were copied and list any that weren't found.

Before the commands, tell me how many photos are picked in each function, so I can check the CSV is the right one.`
}
