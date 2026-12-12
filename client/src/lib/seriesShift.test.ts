import type { EventFields } from '@yourdav/shared'
import { describe, expect, it } from 'vitest'
import { seriesShift } from './seriesShift.js'

const NY = 'America/New_York'
// The third occurrence of a weekly 9:00 New York series.
const event = { start: '2026-03-16T13:00:00.000Z', allDay: false, timezone: NY, isRecurring: true, rrule: 'FREQ=WEEKLY', rdate: [] }
const fields = (over: Partial<EventFields> = {}): EventFields => ({
  summary: 'Standup',
  description: null,
  location: null,
  start: '2026-03-16T09:00:00.000-04:00',
  end: '2026-03-16T10:00:00.000-04:00',
  allDay: false,
  timezone: NY,
  rrule: 'FREQ=WEEKLY',
  color: null,
  alarms: [],
  rdate: [],
  ...over,
})

describe('seriesShift', () => {
  it('is zero when the times are unchanged', () => {
    expect(seriesShift(event, fields())).toEqual({ days: 0, milliseconds: 0 })
  })

  it('reports a changed day and time', () => {
    expect(seriesShift(event, fields({ start: '2026-03-17T08:30:00.000-04:00' }))).toEqual({
      days: 1,
      milliseconds: -30 * 60_000,
    })
  })

  it('counts wall-clock days across a DST change', () => {
    expect(seriesShift(event, fields({ start: '2026-03-02T09:00:00.000-05:00' }))).toEqual({
      days: -14,
      milliseconds: 0,
    })
  })

  it('compares in the new zone when the time zone changes', () => {
    const shift = seriesShift(event, fields({ start: '2026-03-16T09:00:00.000-07:00', timezone: 'America/Los_Angeles' }))
    expect(shift).toEqual({ days: 0, milliseconds: 3 * 3_600_000 })
  })

  it('moves by days only for all-day events and all-day toggles', () => {
    const allDay = { ...event, start: '2026-03-16T00:00:00.000Z', allDay: true, timezone: null }
    const next = fields({ allDay: true, timezone: null, start: '2026-03-18T00:00:00.000+01:00' })
    expect(seriesShift(allDay, next)).toEqual({ days: 2, milliseconds: 0 })
    expect(seriesShift(event, next)).toEqual({ days: 2, milliseconds: 0 })
  })

  it('is omitted when the event stops repeating', () => {
    expect(seriesShift(event, fields({ rrule: null }))).toBeUndefined()
  })

  it('still shifts a series repeated only by RDATE periods, which the fields leave out', () => {
    expect(seriesShift({ ...event, rrule: null }, fields({ rrule: null }))).toEqual({ days: 0, milliseconds: 0 })
  })
})
