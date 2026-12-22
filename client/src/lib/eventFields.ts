import type { EventDropInfo } from '@fullcalendar/vue3'
import type { CalendarObject, EventFields } from '@yourdav/shared'
import { DateTime } from 'luxon'

// FullCalendar hands back a Date at local midnight for an all-day event.
// Serialising that with toISOString() in a positive-offset timezone rolls
// it back to the previous day (the server takes the UTC date), so emit a
// bare local YYYY-MM-DD instead -- matching how all-day starts are stored.
export function dropDateString(d: Date | null, allDay: boolean, fallback: string): string {
  if (!d) return fallback
  return allDay ? (DateTime.fromJSDate(d).toISODate() ?? fallback) : d.toISOString()
}

// A drop moves an event by `delta` (a FullCalendar Duration). Applying that
// delta to the event's *original* start/end keeps its duration intact. This
// matters for all-day events: FullCalendar reports no `end` for a single-day
// all-day event and an exclusive `end` otherwise, so deriving the new end
// from `arg.event` alone collapses multi-day spans (and turns single-day
// ones into a zero-length / previous-day event).
export function shiftAllDay(iso: string, delta: EventDropInfo['delta']): string {
  const moved = DateTime.fromISO(iso).plus({
    years: delta.years ?? 0,
    months: delta.months ?? 0,
    days: delta.days ?? 0,
    milliseconds: delta.milliseconds ?? 0,
  })
  return moved.toISODate() ?? iso.slice(0, 10)
}

export function toFields(event: CalendarObject, start: string, end: string): EventFields {
  return {
    summary: event.summary,
    description: event.description,
    location: event.location,
    start,
    end,
    allDay: event.allDay,
    timezone: event.timezone,
    rrule: event.rrule,
    color: event.color,
    alarms: event.alarms,
    rdate: event.rdate,
  }
}

/** A FullCalendar drop delta's date part, in days (see EventShift). */
export function deltaDays(delta: EventDropInfo['delta']): number {
  return (delta.years ?? 0) * 365 + (delta.months ?? 0) * 30 + (delta.days ?? 0)
}
