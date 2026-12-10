const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

// Each unit and how many of it make the next one.
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['minute', 60],
  ['hour', 60],
  ['day', 24],
  ['week', 7],
  ['month', 4.35],
  ['year', 12],
]

/** How long ago an ISO time was: "now", "5 minutes ago", "2 days ago". */
export function timeAgo(iso: string, now = Date.now()): string {
  let value = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (value < 60) return 'now'
  for (let i = 0; i < UNITS.length; i++) {
    value /= UNITS[i][1]
    const next = UNITS[i + 1]
    if (!next || value < next[1]) return rtf.format(-Math.floor(value), UNITS[i][0])
  }
  return ''
}
