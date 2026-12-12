import { cssColorHex, nearestCssColorName, normalizeHex, type Conference } from '@yourdav/shared'
import ICAL from 'ical.js'

// ical.js doesn't know RFC 7986: without these, text escapes stay encoded and
// a multi-value FEATURE is written back as one quoted string. Only the TEXT
// properties are registered. CONFERENCE, IMAGE and REFRESH-INTERVAL must be
// written with their VALUE parameter, which ical.js omits for a default type.
const design = ICAL.design.icalendar as unknown as {
  property: Record<string, { defaultType: string }>
  param: Record<string, { valueType?: string; multiValue?: string }>
}
design.property.name ??= { defaultType: 'text' }
design.property.color ??= { defaultType: 'text' }
design.param.feature ??= { valueType: 'text', multiValue: ',' }

// COLOR only takes a colour name, so an exact #rrggbb is kept beside it.
const EXACT_COLOR = 'x-yourdav-color'

/** A component's colour as `#rrggbb`, from COLOR (RFC 7986). */
export function readColor(comp: ICAL.Component): string | null {
  const raw = comp.getFirstPropertyValue('color')
  if (typeof raw !== 'string') return null
  // Older versions of this app wrote the hex value into COLOR itself.
  if (raw.startsWith('#')) return normalizeHex(raw)
  const exact = comp.getFirstPropertyValue(EXACT_COLOR)
  const hex = typeof exact === 'string' ? normalizeHex(exact) : null
  // Ignored if another client has since changed COLOR.
  if (hex && nearestCssColorName(hex) === raw.toLowerCase()) return hex
  return cssColorHex(raw)
}

export function writeColor(comp: ICAL.Component, color: string | null): void {
  const raw = comp.getFirstPropertyValue('color')
  const legacy = typeof raw === 'string' && raw.startsWith('#')
  if (!legacy && readColor(comp) === color) return

  comp.removeAllProperties('color')
  comp.removeAllProperties(EXACT_COLOR)
  if (!color) return
  const hex = normalizeHex(color) ?? cssColorHex(color)
  if (!hex) return
  const name = nearestCssColorName(hex)
  comp.updatePropertyWithValue('color', name)
  if (cssColorHex(name) !== hex) comp.updatePropertyWithValue(EXACT_COLOR, hex)
}

// Anything else (javascript:, data:, ...) must never become a link.
const LINK_SCHEMES = /^(https?|tel|sips?|xmpp|mailto):/i

export function readConferences(vevent: ICAL.Component): Conference[] {
  return vevent.getAllProperties('conference').flatMap((prop) => {
    const url = String(prop.getFirstValue()).trim()
    if (!LINK_SCHEMES.test(url)) return []
    const label = prop.getParameter('label')
    return [{ url, label: typeof label === 'string' ? label : null }]
  })
}

export interface FeedMetadata {
  name: string | null
  color: string | null
  refreshSeconds: number | null
}

/** What a feed says about itself, preferring RFC 7986 over the X- forerunners. */
export function readFeedMetadata(vcalendar: ICAL.Component): FeedMetadata {
  const text = (name: string): string | null => {
    const value = vcalendar.getFirstPropertyValue(name)
    if (typeof value !== 'string') return null
    // X- properties aren't typed, so their TEXT escapes are still encoded.
    const decoded = name.startsWith('x-')
      ? value.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c))
      : value
    return decoded.trim() || null
  }
  // Decoded on first read, and throws on a malformed value: not worth losing the feed over.
  let interval: unknown = null
  try {
    interval = vcalendar.getFirstPropertyValue('refresh-interval')
  } catch {
    // Ignored.
  }
  const seconds = interval instanceof ICAL.Duration ? interval.toSeconds() : 0
  return {
    name: (text('name') ?? text('x-wr-calname'))?.slice(0, 200) ?? null,
    color: readColor(vcalendar) ?? normalizeHex(text('x-apple-calendar-color') ?? text('x-wr-calcolor') ?? ''),
    refreshSeconds: seconds > 0 ? seconds : null,
  }
}
