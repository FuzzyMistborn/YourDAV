export type TimeFormat = '12h' | '24h'

/** Lowercases and drops spaces and dots, so "2:30 P. M." compares as "2:30pm". */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[\s.]/g, '')
}

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Reads typed text as a time of day. Returns 'HH:mm' candidates, best first,
 * or an empty list if the text isn't a time. `meridiems` is the active
 * language's [AM, PM] labels, accepted alongside a/p/am/pm.
 */
export function parseTime(text: string, format: TimeFormat, meridiems: string[]): string[] {
  let body = text.trim().toLowerCase()
  if (!body) return []

  // Longest suffix first, so "am" isn't read as a stray "a" followed by "m".
  const suffixes = [
    ...meridiems.map((label, i) => ({ text: normalize(label), pm: i === 1 })),
    { text: 'am', pm: false },
    { text: 'pm', pm: true },
    { text: 'a', pm: false },
    { text: 'p', pm: true },
  ].sort((a, b) => b.text.length - a.text.length)

  // A dot between digits separates hours from minutes ("9.30"); any other dot
  // is punctuation in "p.m.".
  body = normalize(body.replace(/(\d)\.(?=\d)/g, '$1:'))
  const suffix = suffixes.find((s) => s.text && body.endsWith(s.text))
  if (suffix) body = body.slice(0, -suffix.text.length)

  const match = /^(\d{1,2})(?:[:h]?(\d{2}))?$/.exec(body) ?? /^(\d{1,2})h$/.exec(body)
  if (!match) return []
  const hour = Number(match[1])
  const minute = Number(match[2] ?? 0)
  if (hour > 23 || minute > 59) return []
  const at = (h: number) => `${pad(h)}:${pad(minute)}`

  if (suffix) {
    if (hour < 1 || hour > 12) return []
    return [at((hour % 12) + (suffix.pm ? 12 : 0))]
  }
  // Taken literally: 24h mode, 13-23, and a leading zero ("03", "0030").
  if (format === '24h' || hour === 0 || hour > 12 || match[1].startsWith('0')) return [at(hour)]

  // A bare 12h hour is ambiguous: guess the waking-hours reading, offer the other.
  const am = at(hour % 12)
  const pm = at((hour % 12) + 12)
  return hour >= 7 && hour <= 11 ? [am, pm] : [pm, am]
}
