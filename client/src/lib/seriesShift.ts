import type { CalendarObject, EventFields, EventShift } from '@yourdav/shared'
import { DateTime } from 'luxon'

/**
 * How far an "All events" save moves the series. The edit dialog's fields
 * describe the occurrence that was opened, so the server must move the series
 * by this wall-clock difference rather than start it at `fields.start`.
 * Undefined when the event stops repeating: it then lands where the dialog says.
 */
export function seriesShift(
  event: Pick<CalendarObject, 'start' | 'allDay' | 'timezone' | 'isRecurring' | 'rrule' | 'rdate'>,
  fields: EventFields,
): EventShift | undefined {
  // A series with neither came from RDATE periods, which the editor doesn't
  // show and saving keeps: it goes on repeating.
  const periodsOnly = event.isRecurring && !event.rrule && !event.rdate.length
  if (!fields.rrule && !fields.rdate?.length && !periodsOnly) return undefined

  // Wall-clock readings, re-labelled as UTC so DST can't skew the difference.
  const wall = (iso: string, allDay: boolean, zone: string): DateTime =>
    allDay
      ? DateTime.fromISO(iso.slice(0, 10), { zone: 'utc' })
      : DateTime.fromISO(iso).setZone(zone).setZone('utc', { keepLocalTime: true })

  const zone = (fields.allDay ? event.timezone : fields.timezone) ?? 'utc'
  const before = wall(event.start, event.allDay, zone)
  const after = wall(fields.start, fields.allDay, zone)
  const days = after.startOf('day').diff(before.startOf('day'), 'days').days
  // Switching to or from all-day has no meaningful time-of-day difference.
  const milliseconds =
    event.allDay || fields.allDay
      ? 0
      : after.diff(after.startOf('day')).toMillis() - before.diff(before.startOf('day')).toMillis()
  return { days, milliseconds }
}
