import type { AlarmFields, CalendarObject, EventFields } from '@yourdav/shared'
import ICAL from 'ical.js'
import { ensureTimezoneRegistered, registerEmbeddedTimezones } from './timezones.js'
import { addTime, cloneComponent } from './values.js'

/**
 * The alarms the editor can express: a DISPLAY alarm, once, a whole number of
 * minutes before the start. Returns null for anything else (other actions,
 * absolute or end-relative triggers, repeats); those aren't shown, and are
 * left as they are when the event is saved.
 */
function alarmMinutes(valarm: ICAL.Component): number | null {
  if (valarm.getFirstPropertyValue('action') !== 'DISPLAY' || valarm.hasProperty('repeat')) return null
  const prop = valarm.getFirstProperty('trigger')
  const trigger = prop?.getFirstValue()
  if (!(trigger instanceof ICAL.Duration) || prop!.getParameter('related') === 'END') return null
  const seconds = trigger.toSeconds()
  if (seconds > 0 || seconds % 60 !== 0) return null
  return Math.abs(seconds) / 60
}

function parseAlarms(vevent: ICAL.Component): AlarmFields[] {
  return vevent
    .getAllSubcomponents('valarm')
    .map(alarmMinutes)
    .filter((minutes) => minutes !== null)
    .map((minutesBefore) => ({ minutesBefore }))
}

/**
 * Serializes an ICAL.Time for a CalendarObject field. An ICAL.Time with
 * isDate is a calendar date, not an instant: toJSDate().toISOString()
 * would apply the runtime's local UTC offset and can shift it to the
 * adjacent day in any non-UTC timezone. Emit date-only values as a bare
 * "YYYY-MM-DD" string and only timed values as an ISO instant. A floating
 * time isn't an instant either: it keeps no offset, so the client can read it
 * in the viewer's zone rather than the server's.
 */
export function icalTimeToString(t: ICAL.Time): string {
  if (t.isDate || t.zone?.tzid === 'floating') return t.toString()
  return t.toJSDate().toISOString()
}

function parseRdates(vevent: ICAL.Component): string[] {
  // A single RDATE property may carry several comma-separated values
  // (RDATE;VALUE=DATE:20260201,20260301,20260401) -- getFirstValue() would
  // keep only the first and silently drop the rest on the next save.
  // Skip any non-DATE/DATE-TIME value (e.g. RDATE;VALUE=PERIOD): unsupported
  // the editor has no way to show one, and they're kept as they are on save.
  return vevent
    .getAllProperties('rdate')
    .flatMap((p) => p.getValues())
    .filter((v): v is ICAL.Time => v instanceof ICAL.Time)
    .map((value) => icalTimeToString(value))
}

export function buildCalendarObject(
  event: ICAL.Event,
  opts: {
    calendarId: string
    etag: string
    href: string
    start: ICAL.Time
    end: ICAL.Time
    recurrenceId: string | null
    // A per-occurrence override (RECURRENCE-ID) VEVENT never carries its
    // own RRULE (RFC 5545 forbids it), so `event.isRecurring()`/its own
    // rrule property are always false/null for one -- even though it's
    // still an occurrence of a recurring series. expandCalendarObject
    // passes the *master*'s values through here for exception occurrences
    // so the client can still tell it's part of a series (and route
    // edits/deletes through the recurrence-scope dialog instead of
    // silently treating it as a standalone event). Defaults to the
    // event's own values for the plain (non-exception) case.
    isRecurring?: boolean
    rrule?: string | null
  },
): CalendarObject {
  const rruleProp = event.component.getFirstPropertyValue('rrule') as { toString(): string } | null

  return {
    uid: event.uid,
    etag: opts.etag,
    href: opts.href,
    calendarId: opts.calendarId,
    summary: event.summary ?? '',
    description: event.description ?? null,
    location: event.location ?? null,
    start: icalTimeToString(opts.start),
    end: icalTimeToString(opts.end),
    allDay: opts.start.isDate,
    timezone: opts.start.isDate ? null : (opts.start.zone?.tzid ?? null),
    recurrenceId: opts.recurrenceId,
    isRecurring: opts.isRecurring ?? event.isRecurring(),
    rrule: opts.rrule ?? (rruleProp ? rruleProp.toString() : null),
    color: (event.component.getFirstPropertyValue('color') as string | null) ?? null,
    alarms: parseAlarms(event.component),
    rdate: parseRdates(event.component),
  }
}

/**
 * Maps a raw ICS object to its master-event view. Recurring series are
 * flagged via isRecurring/rrule but not expanded here -- expansion into
 * per-occurrence CalendarObjects happens in ical/recurrence.ts.
 */
export function icsToCalendarObject(ics: string, calendarId: string, href: string, etag: string): CalendarObject {
  const jcal = ICAL.parse(ics)
  const comp = new ICAL.Component(jcal)
  registerEmbeddedTimezones(comp)
  const vevent = comp.getFirstSubcomponent('vevent')
  if (!vevent) {
    throw new Error('ICS object has no VEVENT component')
  }

  const event = new ICAL.Event(vevent)
  return buildCalendarObject(event, {
    calendarId,
    etag,
    href,
    start: event.startDate,
    end: event.endDate,
    recurrenceId: null,
  })
}

/** Sets a text property, leaving an unchanged one (and its ALTREP, LANGUAGE, ...) alone. */
function setText(vevent: ICAL.Component, name: string, value: string | null): void {
  if ((vevent.getFirstPropertyValue(name) ?? '') === (value ?? '')) return
  vevent.removeAllProperties(name)
  // The HTML rendering some clients add would otherwise keep the old text.
  if (name === 'description') vevent.removeAllProperties('x-alt-desc')
  if (value) vevent.updatePropertyWithValue(name, value)
}

/** Whether a stored time already says what the submitted one does. */
function sameTime(time: ICAL.Time, iso: string, allDay: boolean, timezone: string | null): boolean {
  if (time.isDate !== allDay) return false
  if (allDay) return time.toString() === iso.slice(0, 10)
  const instant = new Date(iso)
  if (time.zone.tzid !== 'floating') {
    return time.zone.tzid === (timezone ?? 'UTC') && time.toJSDate().getTime() === instant.getTime()
  }
  // Floating: the same wall-clock reading in the editor's zone.
  const zone = (timezone && ICAL.TimezoneService.get(timezone)) || ICAL.Timezone.utcTimezone
  return ICAL.Time.fromJSDate(instant, true).convertToZone(zone).toString().replace(/Z$/, '') === time.toString()
}

function setTimes(vevent: ICAL.Component, fields: EventFields): void {
  const event = new ICAL.Event(vevent)
  // A DTEND in another zone than DTSTART (a flight, say) stays in that zone.
  let endZone: ICAL.Timezone | null = null
  if (vevent.hasProperty('dtstart')) {
    const { startDate, endDate } = event
    if (!endDate.isDate && endDate.zone.tzid !== startDate.zone.tzid && endDate.zone.tzid !== 'floating') {
      endZone = endDate.zone
    }
    // Unchanged times are left as written: floating stays floating, DURATION stays DURATION.
    if (
      sameTime(startDate, fields.start, fields.allDay, fields.timezone) &&
      sameTime(endDate, fields.end, fields.allDay, endZone?.tzid ?? fields.timezone)
    ) {
      return
    }
  }
  // DTEND and DURATION must not both be present.
  for (const name of ['dtstart', 'dtend', 'duration']) vevent.removeAllProperties(name)

  if (fields.allDay) {
    // fromJSDate + isDate=true does NOT produce a proper all-day value: it
    // converts through the JS Date first (shifting across a UTC/local
    // boundary) and isDate alone doesn't truncate the retained time-of-day.
    // fromDateString builds a real DATE-typed value directly, with no
    // timezone conversion to go wrong. `fields.start`/`end` are ISO strings
    // (always YYYY-MM-DD...), so the date is just the first 10 characters.
    event.startDate = ICAL.Time.fromDateString(fields.start.slice(0, 10))
    event.endDate = ICAL.Time.fromDateString(fields.end.slice(0, 10))
    return
  }
  const zone = fields.timezone ? ICAL.TimezoneService.get(fields.timezone) : null
  let start = ICAL.Time.fromJSDate(new Date(fields.start), true)
  let end = ICAL.Time.fromJSDate(new Date(fields.end), true)
  if (zone) {
    // Reassigning .zone directly does NOT convert the stored wall-clock
    // time -- it just relabels it, so a UTC time would get serialized as
    // if it were already local. convertToZone does the actual conversion.
    start = start.convertToZone(zone)
    end = end.convertToZone(zone)
  }
  if (endZone) end = end.convertToZone(endZone)
  event.startDate = start
  event.endDate = end
}

/** RFC 5545 requires UNTIL to be a date, a UTC or a floating time to match DTSTART. */
function matchUntil(recur: ICAL.Recur, dtstart: ICAL.Time): ICAL.Recur {
  let until = recur.until
  if (!until) return recur
  if (dtstart.isDate) {
    if (until.isDate) return recur
    until = ICAL.Time.fromData({ year: until.year, month: until.month, day: until.day, isDate: true })
  } else {
    if (until.isDate) {
      const { year, month, day } = until
      until = ICAL.Time.fromData({ year, month, day, hour: 23, minute: 59, second: 59, isDate: false })
      until.zone = dtstart.zone
    }
    if (dtstart.zone.tzid === 'floating') {
      until = until.clone()
      until.zone = ICAL.Timezone.localTimezone
    } else {
      until = until.convertToZone(ICAL.Timezone.utcTimezone)
    }
  }
  const fixed = recur.clone()
  fixed.until = until
  return fixed
}

function setRrule(vevent: ICAL.Component, rrule: string | null): void {
  const current = vevent.getFirstPropertyValue('rrule') as ICAL.Recur | null
  const wanted = rrule ? (current?.toString() === rrule ? current : ICAL.Recur.fromString(rrule)) : null
  const matched = wanted && matchUntil(wanted, new ICAL.Event(vevent).startDate)
  if (matched === current) return
  vevent.removeAllProperties('rrule')
  if (matched) vevent.updatePropertyWithValue('rrule', matched)
}

function setRdates(vevent: ICAL.Component, fields: EventFields): void {
  const key = (iso: string): string => (iso.length === 10 ? iso : String(new Date(iso).getTime()))
  const current = vevent
    .getAllProperties('rdate')
    .flatMap((p) => p.getValues())
    .filter((v): v is ICAL.Time => v instanceof ICAL.Time)
  const same = (time: ICAL.Time, iso: string): boolean =>
    !time.isDate && time.zone.tzid === 'floating'
      ? sameTime(time, iso, false, fields.timezone)
      : key(icalTimeToString(time)) === key(iso)
  if (current.length === fields.rdate.length && current.every((t) => fields.rdate.some((iso) => same(t, iso)))) return
  // PERIOD values aren't in `fields`, so they aren't the editor's to remove.
  for (const prop of vevent.getAllProperties('rdate')) {
    if (prop.type !== 'period') vevent.removeProperty(prop)
  }

  const dateOnly = /^\d{4}-\d{2}-\d{2}$/
  for (const iso of fields.rdate) {
    // Same value-type handling as dtstart/dtend above: a real DATE-typed
    // value for all-day events (no JS-Date/timezone round trip), a proper
    // zone-converted DATE-TIME otherwise -- never a raw string (RDATE has no
    // RRULE-style Recur.fromString requirement, but there's no reason to risk
    // it).
    let rdateTime: ICAL.Time
    if (fields.allDay) {
      rdateTime = ICAL.Time.fromDateString(iso.slice(0, 10))
    } else if (dateOnly.test(iso)) {
      // A date-only (no time-of-day) RDATE for a timed event has no
      // instant to parse as a JS Date -- doing so anyway would default to
      // UTC midnight, which convertToZone then shifts to the *previous*
      // calendar day in any negative-offset timezone. Build the wall-clock
      // components directly in the event's own timezone instead, the same
      // "reassigning .zone relabels, doesn't convert" approach the master
      // dtstart/dtend construction above relies on.
      const [year, month, day] = iso.split('-').map(Number)
      rdateTime = ICAL.Time.fromData({ year, month, day, hour: 0, minute: 0, second: 0, isDate: false })
      if (fields.timezone) {
        const zone = ICAL.TimezoneService.get(fields.timezone)
        if (zone) rdateTime.zone = zone
      }
    } else {
      rdateTime = ICAL.Time.fromJSDate(new Date(iso), true)
      if (fields.timezone) {
        const zone = ICAL.TimezoneService.get(fields.timezone)
        if (zone) rdateTime = rdateTime.convertToZone(zone)
      }
    }
    addTime(vevent, 'rdate', rdateTime)
  }
}

/** Replaces the alarms the editor shows with the submitted ones; others are kept. */
function setAlarms(vevent: ICAL.Component, fields: EventFields): void {
  const wanted = fields.alarms.map((a) => a.minutesBefore)
  for (const valarm of vevent.getAllSubcomponents('valarm')) {
    const minutes = alarmMinutes(valarm)
    if (minutes === null) continue
    const index = wanted.indexOf(minutes)
    if (index >= 0) wanted.splice(index, 1)
    else vevent.removeSubcomponent(valarm)
  }
  for (const minutesBefore of wanted) {
    const valarm = new ICAL.Component('valarm')
    valarm.updatePropertyWithValue('action', 'DISPLAY')
    // A raw duration string round-trips cleanly here (spike-tested) --
    // unlike RRULE's `Recur.fromString` requirement, TRIGGER's DURATION
    // value type serializes a plain string as-is.
    valarm.updatePropertyWithValue('trigger', `-PT${minutesBefore}M`)
    // RFC 5545 requires DESCRIPTION on a DISPLAY alarm.
    valarm.updatePropertyWithValue('description', fields.summary || 'Reminder')
    vevent.addSubcomponent(valarm)
  }
}

/**
 * Builds a VEVENT from the editor's fields. `base` is the VEVENT being edited:
 * everything on it that the editor doesn't manage (attendees, status,
 * categories, X- properties, unfamiliar alarms, ...) is carried over, which
 * is what RFC 5545 expects of an application rewriting someone else's data.
 */
export function buildVeventComponent(uid: string, fields: EventFields, base?: ICAL.Component): ICAL.Component {
  const vevent = base ? cloneComponent(base) : new ICAL.Component('vevent')
  if (!fields.allDay) ensureTimezoneRegistered(fields.timezone)

  vevent.updatePropertyWithValue('uid', uid)
  // Trim the title: mobile keyboards often append a space after an accepted
  // suggestion, and a trailing space in the SUMMARY line is flagged as a
  // non-standard value by some CalDAV consumers (e.g. Home Assistant's caldav
  // integration). Every write path (create, edit scopes) goes through here.
  setText(vevent, 'summary', fields.summary.trim())
  setText(vevent, 'description', fields.description)
  setText(vevent, 'location', fields.location)
  setTimes(vevent, fields)

  // DTSTAMP and LAST-MODIFIED must be UTC.
  const now = ICAL.Time.fromJSDate(new Date(), true)
  vevent.updatePropertyWithValue('dtstamp', now)
  if (base) vevent.updatePropertyWithValue('last-modified', now)

  setRrule(vevent, fields.rrule)
  // RFC 7986 COLOR -- a plain text value, unlike rrule, so no typed-value
  // wrapper is needed before updatePropertyWithValue.
  setText(vevent, 'color', fields.color)
  setRdates(vevent, fields)
  setAlarms(vevent, fields)
  return vevent
}

export function calendarObjectToIcs(uid: string, fields: EventFields): string {
  const comp = new ICAL.Component(['vcalendar', [], []])
  comp.updatePropertyWithValue('prodid', '-//calendar//standalone//EN')
  comp.updatePropertyWithValue('version', '2.0')
  comp.addSubcomponent(buildVeventComponent(uid, fields))
  ICAL.helpers.updateTimezones(comp)
  return comp.toString()
}
