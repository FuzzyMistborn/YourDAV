import ICAL from 'ical.js'
import { readColor, writeColor } from './rfc7986.js'
import { registerEmbeddedTimezones } from './timezones.js'

/**
 * Merges multiple raw per-object ICS strings (each already a full
 * VCALENDAR, one VEVENT master + any overrides) into a single VCALENDAR
 * for a whole-calendar/date-range export -- mirrors calendarObjectToIcs's
 * wrapping pattern (mapper.ts) but starting from already-serialized ICS
 * rather than building fresh VEVENTs from EventFields.
 */
export function mergeIcsObjects(
  rawIcsList: string[],
  calendar?: { uid: string; name: string; color: string },
): string {
  const merged = new ICAL.Component(['vcalendar', [], []])
  merged.updatePropertyWithValue('prodid', '-//calendar//standalone//EN')
  merged.updatePropertyWithValue('version', '2.0')

  for (const raw of rawIcsList) {
    const comp = new ICAL.Component(ICAL.parse(raw))
    registerEmbeddedTimezones(comp)
    for (const vevent of comp.getAllSubcomponents('vevent')) {
      // Rewrites a hex COLOR, which isn't allowed, as a colour name.
      writeColor(vevent, readColor(vevent))
      merged.addSubcomponent(vevent)
    }
  }

  if (calendar) {
    merged.updatePropertyWithValue('uid', calendar.uid)
    // The X- forms are what most clients still read.
    merged.updatePropertyWithValue('name', calendar.name)
    merged.updatePropertyWithValue('x-wr-calname', calendar.name.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, ' '))
    writeColor(merged, calendar.color)
    const color = readColor(merged)
    if (color) merged.updatePropertyWithValue('x-apple-calendar-color', color)
    const revised = merged
      .getAllSubcomponents('vevent')
      .map((v) => (v.getFirstPropertyValue('last-modified') ?? v.getFirstPropertyValue('dtstamp')) as ICAL.Time | null)
      .filter((t) => t !== null)
      .reduce<ICAL.Time | null>((latest, t) => (!latest || t.compare(latest) > 0 ? t : latest), null)
    if (revised) merged.updatePropertyWithValue('last-modified', revised.clone())
  }

  ICAL.helpers.updateTimezones(merged)
  return merged.toString()
}
