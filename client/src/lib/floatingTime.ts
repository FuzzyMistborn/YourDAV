import type { CalendarObject } from '@yourdav/shared'
import { DateTime } from 'luxon'

/**
 * A "floating" event (no zone, not UTC) means that wall-clock time wherever it
 * is read, so the server sends it without an offset. Place it in the browser's
 * zone as it arrives: everything after this works in instants, and saving such
 * an event pins it to that zone. `recurrenceId` identifies the occurrence to
 * the server and is passed back untouched.
 */
export function localizeFloating(event: CalendarObject): CalendarObject {
  if (event.timezone !== 'floating') return event
  // Date-only values (a date-only RDATE) aren't instants.
  const instant = (value: string): string => (value.includes('T') ? new Date(value).toISOString() : value)
  return {
    ...event,
    start: instant(event.start),
    end: instant(event.end),
    rdate: event.rdate.map(instant),
    timezone: DateTime.local().zoneName,
  }
}
