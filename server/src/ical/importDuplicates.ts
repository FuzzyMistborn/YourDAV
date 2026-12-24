import { createHash } from 'node:crypto'
import type { ImportDuplicate } from '@yourdav/shared'
import ICAL from 'ical.js'
import type { ImportGroup } from './importIcs.js'
import { registerEmbeddedTimezones } from './timezones.js'

// Routes carry the UID as a path segment (see maxParamLength in index.ts).
const MAX_UID_LENGTH = 200

/** The UID an imported event is stored under: its own, so a later import recognises it. */
export function storedUid(uid: string): string {
  return uid.length <= MAX_UID_LENGTH ? uid : `${createHash('sha256').update(uid).digest('hex').slice(0, 32)}@import`
}

/** What it takes to tell whether two copies are the same event. */
export interface EventIdentity {
  uid: string
  /** Title, times and repeat rule: matches a copy that was stored under another UID. */
  content: string
}

function timeKey(time: ICAL.Time): string | number {
  // A floating time has no instant, only the wall clock it says.
  return time.isDate || time.zone.tzid === 'floating' ? time.toString() : time.toUnixTime()
}

export function eventIdentity(ics: string): EventIdentity | null {
  try {
    const comp = new ICAL.Component(ICAL.parse(ics))
    registerEmbeddedTimezones(comp)
    const vevents = comp.getAllSubcomponents('vevent')
    const master = vevents.find((v) => !v.hasProperty('recurrence-id')) ?? vevents[0]
    if (!master) return null
    const event = new ICAL.Event(master)
    const recurrenceId = master.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    return {
      uid: event.uid,
      content: JSON.stringify([
        (event.summary ?? '').trim(),
        timeKey(event.startDate),
        timeKey(event.endDate),
        String(master.getFirstPropertyValue('rrule') ?? ''),
        recurrenceId ? timeKey(recurrenceId) : '',
      ]),
    }
  } catch {
    return null
  }
}

/**
 * For each group of an import file, why it is a duplicate: it is already in
 * the target calendar, or repeats an earlier event of the same file. null if
 * it is new. `existing` holds the calendar's raw objects.
 */
export function findDuplicates(groups: ImportGroup[], existing: string[]): (ImportDuplicate | null)[] {
  const uids = new Set<string>()
  const contents = new Set<string>()
  for (const ics of existing) {
    const identity = eventIdentity(ics)
    if (!identity) continue
    uids.add(identity.uid)
    contents.add(identity.content)
  }
  const inFile = new Set<string>()
  return groups.map((group) => {
    const content = eventIdentity(group.ics)?.content
    if (uids.has(group.uid) || uids.has(storedUid(group.uid)) || (content && contents.has(content))) return 'calendar'
    if (!content) return null
    if (inFile.has(content)) return 'file'
    inFile.add(content)
    return null
  })
}

/** The same object under another UID. */
export function withUid(ics: string, uid: string): string {
  const comp = new ICAL.Component(ICAL.parse(ics))
  for (const vevent of comp.getAllSubcomponents('vevent')) vevent.updatePropertyWithValue('uid', uid)
  return comp.toString()
}
