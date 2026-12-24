import type { CalendarObject } from '@yourdav/shared'
import { DateTime } from 'luxon'

/** `zone` if it names a real time zone, else UTC. */
export function viewerZone(zone: string | undefined): string {
  return zone && DateTime.now().setZone(zone).isValid ? zone : 'utc'
}

/** An event's start or end as an instant: a value with no offset is read in the viewer's zone. */
export function instantOf(value: string, zone: string): number {
  return DateTime.fromISO(value, { zone }).toMillis()
}

/** Whether an event is over for someone in `zone`. All-day events go by calendar date (their end is exclusive). */
export function hasEnded(event: Pick<CalendarObject, 'allDay' | 'end'>, now: number, zone: string): boolean {
  if (!event.allDay) return instantOf(event.end, zone) < now
  return event.end.slice(0, 10) <= DateTime.fromMillis(now, { zone }).toISODate()!
}

/** An inclusive range of calendar dates (YYYY-MM-DD) as the viewer picked them; either end may be open. */
export interface DateFilter {
  from?: string
  to?: string
}

/** Whether any of an event falls on the filtered dates, for someone in `zone`. */
export function onDates(
  event: Pick<CalendarObject, 'allDay' | 'start' | 'end'>,
  { from, to }: DateFilter,
  zone: string,
): boolean {
  if (event.allDay) {
    // The end is exclusive.
    const first = event.start.slice(0, 10)
    return (!to || first <= to) && (!from || event.end.slice(0, 10) > from || first >= from)
  }
  const start = instantOf(event.start, zone)
  const end = instantOf(event.end, zone)
  if (to && start > DateTime.fromISO(to, { zone }).endOf('day').toMillis()) return false
  if (!from) return true
  const dayStart = DateTime.fromISO(from, { zone }).toMillis()
  return end > dayStart || start >= dayStart
}
