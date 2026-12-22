import { describe, expect, it } from 'vitest'
import { applyThisAndFuture, coversWholeSeries, detachThisOccurrence } from './ical/editScope.js'
import { hasEnded } from './ical/eventTimes.js'
import { calendarObjectToIcs } from './ical/mapper.js'
import { expandCalendarObject } from './ical/recurrence.js'
import { eventFieldsError } from './ical/validate.js'

const fields = {
  summary: 'x',
  description: null,
  location: null,
  start: '2026-03-10T15:00:00.000Z',
  end: '2026-03-10T16:00:00.000Z',
  allDay: false,
  timezone: null,
  rrule: null,
  color: null,
  alarms: [],
  rdate: [],
}
const wide = { start: '2026-01-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' }

describe('repeat rules that can never match', () => {
  const rules = [
    'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=MINUTELY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=DAILY;INTERVAL=7;BYDAY=MO', // never, from a Tuesday
  ]

  it.each(rules)('are rejected as input: %s', (rrule) => {
    expect(eventFieldsError({ ...fields, rrule })).toMatch(/rrule/)
  })

  it.each(rules)('cannot hang expansion of an object that already has one: %s', (rrule) => {
    const ics = calendarObjectToIcs('a', fields).replace('SUMMARY:x', `RRULE:${rrule}\r\nSUMMARY:x`)
    expect(expandCalendarObject(ics, 'c', 'h', 'e', wide).length).toBeLessThanOrEqual(1)
  })

  it('leaves sparse but possible rules alone', () => {
    for (const rrule of ['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29', 'FREQ=MINUTELY;BYDAY=MO;BYHOUR=9']) {
      expect(eventFieldsError({ ...fields, rrule })).toBeNull()
    }
  })
})

describe('"this and following" from the first occurrence', () => {
  it('is the whole series', () => {
    const ics = calendarObjectToIcs('a', { ...fields, rrule: 'FREQ=WEEKLY;COUNT=3' })
    expect(coversWholeSeries(ics, fields.start)).toBe(true)
    expect(coversWholeSeries(ics, '2026-03-17T15:00:00.000Z')).toBe(false)
  })
})

describe('splitting a zoned series that has no VTIMEZONE', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    'BEGIN:VEVENT',
    'UID:a',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=America/New_York:20260310T100000',
    'DTEND;TZID=America/New_York:20260310T110000',
    'RRULE:FREQ=WEEKLY;COUNT=5',
    'SUMMARY:x',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const second = '2026-03-17T14:00:00.000Z'
  const moved = { ...fields, timezone: 'America/New_York', start: second, end: '2026-03-17T15:00:00.000Z' }

  it('defines the zone in both halves of a detach', () => {
    const { updatedIcs, newIcs } = detachThisOccurrence(ics, second, moved)
    expect(newIcs).toContain('BEGIN:VTIMEZONE')
    expect(updatedIcs).toContain('BEGIN:VTIMEZONE')
  })

  it('defines the zone in both halves of a this-and-following split', () => {
    const { updatedIcs, newSeriesIcs } = applyThisAndFuture(ics, second, moved)
    expect(newSeriesIcs).toContain('BEGIN:VTIMEZONE')
    expect(updatedIcs).toContain('BEGIN:VTIMEZONE')
  })
})

describe('whether an event has ended, for the viewer', () => {
  const allDay = { allDay: true, start: '2026-12-21', end: '2026-12-22' }

  it('goes by the calendar date in their zone for all-day events', () => {
    // 19:30 on the 21st in New York, already the 22nd in UTC.
    expect(hasEnded(allDay, Date.parse('2026-12-22T00:30:00Z'), 'America/New_York')).toBe(false)
    // 08:00 on the 22nd in Tokyo, still the 21st in UTC.
    expect(hasEnded(allDay, Date.parse('2026-12-21T23:00:00Z'), 'Asia/Tokyo')).toBe(true)
  })

  it('reads a floating time in their zone', () => {
    const floating = { allDay: false, start: '2026-12-21T09:00:00', end: '2026-12-21T10:00:00' }
    expect(hasEnded(floating, Date.parse('2026-12-21T12:00:00Z'), 'America/New_York')).toBe(false)
  })
})
