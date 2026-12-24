import { createHash } from 'node:crypto'
import ICAL from 'ical.js'
import { config } from '../config.js'
import { parseExternalIcs } from './parseExternalIcs.js'
import { registerEmbeddedTimezones } from './timezones.js'
import { assignMissingUids, cloneComponent } from './values.js'

// The cap on events a single import can create lives in
// config.maxImportEvents (MAX_IMPORT_EVENTS) -- each accepted group becomes
// its own createObject() call against the DAV server, so an unbounded file
// could turn one request into thousands of upstream writes.

// An uploaded .ics file (which may contain many events, e.g. an export from
// another calendar) is split into one importable VCALENDAR per event: a
// master VEVENT together with its own RECURRENCE-ID overrides sharing its
// UID. Which of them to create, and under what UID, is the caller's choice
// (see importDuplicates.ts).

/** TZIDs referenced by any of a VEVENT's properties (DTSTART/DTEND/EXDATE/RDATE TZID params). */
function referencedTzids(vevent: ICAL.Component): Set<string> {
  const tzids = new Set<string>()
  for (const prop of vevent.getAllProperties()) {
    const tzid = prop.getParameter('tzid') as string | undefined
    if (tzid) tzids.add(tzid)
  }
  return tzids
}

/** One event of an import file: a master VEVENT with its overrides, as its own VCALENDAR. */
export interface ImportGroup {
  /** The UID in the file, or one derived from the content of an event that has none. */
  uid: string
  ics: string
}

// Stable across uploads of the same file, so a UID-less event is still recognised.
function contentUid(vevent: ICAL.Component): string {
  const stable = vevent
    .toString()
    .split(/\r?\n/)
    .filter((line) => !/^(DTSTAMP|UID)[;:]/i.test(line))
    .join('\n')
  return `${createHash('sha256').update(stable).digest('hex').slice(0, 32)}@import`
}

export function splitImportIcs(icsText: string, limit = config.maxImportEvents): string[] {
  return splitImportIcsCapped(icsText, limit).groups.map((g) => g.ics)
}

/** Like splitImportIcs, but keeps each event's UID and reports how many events the cap dropped. */
export function splitImportIcsCapped(
  icsText: string,
  limit = config.maxImportEvents,
): { groups: ImportGroup[]; skipped: number } {
  const jcal = parseExternalIcs(icsText)
  const comp = new ICAL.Component(jcal)
  const vevents = comp.getAllSubcomponents('vevent')
  if (vevents.length === 0) return { groups: [], skipped: 0 }
  registerEmbeddedTimezones(comp)
  // UID is required, but an event without one is still an event.
  const uidless = vevents.filter((v) => !v.getFirstPropertyValue('uid'))
  const seen = new Map<string, number>()
  assignMissingUids(vevents, (index) => {
    // Two identical events are still two events.
    const uid = contentUid(uidless[index]!)
    const n = (seen.get(uid) ?? 0) + 1
    seen.set(uid, n)
    return n === 1 ? uid : `${n}-${uid}`
  })

  // Imported VEVENTs keep referencing their original TZIDs (e.g.
  // DTSTART;TZID=America/New_York:...), but each import group becomes its
  // own standalone VCALENDAR -- without also carrying along the source
  // file's matching VTIMEZONE definition, those TZID references are
  // dangling and the receiving server/client has no way to resolve the
  // actual UTC offset.
  const vtimezonesByTzid = new Map<string, ICAL.Component>()
  for (const vtimezone of comp.getAllSubcomponents('vtimezone')) {
    const tzid = vtimezone.getFirstPropertyValue('tzid') as string | null
    if (tzid) vtimezonesByTzid.set(tzid, vtimezone)
  }

  const groups = new Map<string, ICAL.Component[]>()
  for (const vevent of vevents) {
    const uid = vevent.getFirstPropertyValue('uid') as string
    const group = groups.get(uid) ?? []
    group.push(vevent)
    groups.set(uid, group)
  }

  const results: ImportGroup[] = []
  for (const [uid, components] of Array.from(groups).slice(0, limit)) {
    const newCal = new ICAL.Component(['vcalendar', [], []])
    newCal.updatePropertyWithValue('prodid', '-//calendar//standalone//EN')
    newCal.updatePropertyWithValue('version', '2.0')

    const neededTzids = new Set<string>()
    for (const vevent of components) {
      for (const tzid of referencedTzids(vevent)) neededTzids.add(tzid)
    }
    for (const tzid of neededTzids) {
      const vtimezone = vtimezonesByTzid.get(tzid)
      if (vtimezone) newCal.addSubcomponent(cloneComponent(vtimezone))
    }

    // The master first: readers take the first VEVENT to stand for the event.
    components.sort((a, b) => Number(a.hasProperty('recurrence-id')) - Number(b.hasProperty('recurrence-id')))
    for (const vevent of components) {
      if (!vevent.hasProperty('dtstamp')) vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
      newCal.addSubcomponent(vevent)
    }
    // Adds the VTIMEZONE for any referenced zone the file didn't define.
    ICAL.helpers.updateTimezones(newCal)
    results.push({ uid, ics: newCal.toString() })
  }
  return { groups: results, skipped: Math.max(0, groups.size - limit) }
}
