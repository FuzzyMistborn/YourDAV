import type { CalendarObject, TimeRange } from '@yourdav/shared'
import ICAL from 'ical.js'
import { UnsatisfiableRuleError } from './iteratorGuard.js'
import { buildCalendarObject, icalTimeToString } from './mapper.js'
import { registerEmbeddedTimezones } from './timezones.js'
import { periodsOf, type Period } from './values.js'

// Safety cap on the number of *in-range* occurrences we'll materialize for
// a single series -- an open-ended RRULE (no UNTIL/COUNT) still can't spin
// forever because the loop also breaks once occurrences pass rangeEnd.
const MAX_ITERATIONS = 5000

// Separate, much larger budget for fast-forwarding the iterator from
// DTSTART up to rangeStart. The iterator always starts at DTSTART, so a
// long-running dense series (e.g. a daily event older than ~13.7 years)
// can have far more than MAX_ITERATIONS occurrences *before* the visible
// window -- counting those against MAX_ITERATIONS made the whole series
// silently vanish from the view. These skipped iterations are cheap
// (no getOccurrenceDetails / buildCalendarObject), so the cap only needs
// to be high enough to never bite in practice while still bounding a
// pathological RRULE with a tiny interval and a very old DTSTART.
const MAX_SKIP_ITERATIONS = 500_000

/**
 * Removes RDATE;VALUE=PERIOD properties and returns their periods: ical.js's
 * iterator throws on them, and each has its own end, so they're added to the
 * expansion separately.
 */
function takePeriods(master: ICAL.Component): Period[] {
  const periods: Period[] = []
  for (const prop of master.getAllProperties('rdate')) {
    if (prop.type !== 'period') continue
    periods.push(...periodsOf(prop))
    master.removeProperty(prop)
  }
  return periods
}

/**
 * Expands a (possibly recurring) ICS object into the occurrences that
 * fall within `range`. Non-recurring objects return a single-element
 * array. Overrides (RECURRENCE-ID components) and EXDATEs are honored
 * via ical.js's exception-aware iterator.
 */
export function expandCalendarObject(
  ics: string,
  calendarId: string,
  href: string,
  etag: string,
  range: TimeRange,
): CalendarObject[] {
  const jcal = ICAL.parse(ics)
  const comp = new ICAL.Component(jcal)
  registerEmbeddedTimezones(comp)
  const vevents = comp.getAllSubcomponents('vevent')
  if (vevents.length === 0) return []

  const master = vevents.find((v) => !v.hasProperty('recurrence-id'))
  if (!master) return [] // Malformed: only override components present, no master.

  const periods = takePeriods(master)
  const masterEvent = new ICAL.Event(master, { strictExceptions: false })

  const rangeStart = ICAL.Time.fromJSDate(new Date(range.start), true)
  const rangeEnd = ICAL.Time.fromJSDate(new Date(range.end), true)

  const masterRruleProp = master.getFirstPropertyValue('rrule') as { toString(): string } | null
  const masterRrule = masterRruleProp ? masterRruleProp.toString() : null

  const excluded = master.getAllProperties('exdate').flatMap((p) => p.getValues() as ICAL.Time[])
  const expandPeriods = (list: Period[]): CalendarObject[] =>
    list
      .filter(({ start }) => !excluded.some((x) => x.compare(start) === 0))
      .map(({ start, end }) => {
        const override = vevents.find(
          (v) => (v.getFirstPropertyValue('recurrence-id') as ICAL.Time | null)?.compare(start) === 0,
        )
        const item = override ? new ICAL.Event(override) : null
        return { start: item?.startDate ?? start, end: item?.endDate ?? end, item: item ?? masterEvent, id: start }
      })
      .filter(({ start, end }) => end.compare(rangeStart) >= 0 && start.compare(rangeEnd) <= 0)
      .map(({ start, end, item, id }) =>
        buildCalendarObject(item, {
          calendarId,
          etag,
          href,
          start,
          end,
          recurrenceId: icalTimeToString(id),
          isRecurring: true,
          rrule: masterRrule,
        }),
      )

  if (!masterEvent.isRecurring()) {
    // With periods, DTSTART is one occurrence among several, overridable and
    // excludable like the rest.
    if (periods.length > 0) {
      return expandPeriods([{ start: masterEvent.startDate, end: masterEvent.endDate }, ...periods])
    }
    if (masterEvent.endDate.compare(rangeStart) < 0 || masterEvent.startDate.compare(rangeEnd) > 0) {
      return []
    }
    return [
      buildCalendarObject(masterEvent, {
        calendarId,
        etag,
        href,
        start: masterEvent.startDate,
        end: masterEvent.endDate,
        recurrenceId: null,
      }),
    ]
  }

  const results: CalendarObject[] = []
  let iterator: { next(): ICAL.Time | null } | undefined
  let guard = 0
  let skipGuard = 0
  // A rule that can never match again ends the series instead of failing the
  // whole calendar.
  const nextOccurrence = (): ICAL.Time | null => {
    try {
      iterator ??= masterEvent.iterator()
      return iterator.next()
    } catch (err) {
      if (err instanceof UnsatisfiableRuleError) return null
      throw err
    }
  }
  let occurrenceTime: ICAL.Time | null

  while ((occurrenceTime = nextOccurrence())) {
    if (occurrenceTime.compare(rangeEnd) > 0) break
    if (occurrenceTime.compare(rangeStart) < 0) {
      if (++skipGuard >= MAX_SKIP_ITERATIONS) break
      continue
    }
    if (guard++ >= MAX_ITERATIONS) break

    const details = masterEvent.getOccurrenceDetails(occurrenceTime)
    // details.item may be the master (plain occurrence) or an exception
    // VEVENT; details.startDate/endDate are always the correct
    // occurrence-specific times regardless of which one it is. isRecurring
    // and rrule are always taken from the *master* (not details.item) --
    // an exception VEVENT never carries its own RRULE, so it would
    // otherwise report isRecurring: false and look like a standalone event.
    results.push(
      buildCalendarObject(details.item, {
        calendarId,
        etag,
        href,
        start: details.startDate,
        end: details.endDate,
        // For an all-day series details.recurrenceId is DATE-typed;
        // toJSDate().toISOString() would apply the server process's UTC
        // offset and, under a non-UTC TZ, shift it to the adjacent day
        // (editScope then slices the first 10 chars and EXDATEs/overrides
        // the wrong date). icalTimeToString emits a bare YYYY-MM-DD for
        // DATE values and an ISO instant only for timed ones.
        recurrenceId: icalTimeToString(details.recurrenceId),
        isRecurring: true,
        rrule: masterRrule,
      }),
    )
  }

  return [...results, ...expandPeriods(periods)]
}
