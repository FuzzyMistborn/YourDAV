import { describe, expect, it } from 'vitest'
import { splitImportIcs } from './importIcs.js'
import { expandCalendarObject } from './recurrence.js'

const range = { start: '2026-01-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' }
const ics = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT', 'UID:a', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
const expand = (text: string) => expandCalendarObject(text, 'c', 'h', 'e', range)

describe('dates without VALUE=DATE', () => {
  it('imports them as all-day events', () => {
    const [group] = splitImportIcs(ics('DTSTART:20261213', 'DTEND:20261214'))
    expect(group).toContain('DTSTART;VALUE=DATE:20261213')
    expect(expand(group!)[0]).toMatchObject({ allDay: true, start: '2026-12-13', end: '2026-12-14' })
  })

  it('handles them on a recurring series and its exceptions', () => {
    const [group] = splitImportIcs(ics('DTSTART:20261201', 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE:20261202'))
    expect(expand(group!).map((e) => e.start)).toEqual(['2026-12-01', '2026-12-03'])
  })

  it('leaves date-times and declared dates alone', () => {
    const [timed] = splitImportIcs(ics('DTSTART:20261213T081500Z', 'DTEND:20261213T091500Z'))
    expect(expand(timed!)[0]).toMatchObject({ allDay: false, start: '2026-12-13T08:15:00.000Z' })
    const [declared] = splitImportIcs(ics('DTSTART;VALUE=DATE:20261213'))
    expect(declared).toContain('DTSTART;VALUE=DATE:20261213')
  })
})

describe('floating times', () => {
  it('are sent without an offset, for the viewer to place', () => {
    const [group] = splitImportIcs(ics('DTSTART:20261213T081500', 'DTEND:20261213T091500'))
    expect(expand(group!)[0]).toMatchObject({
      start: '2026-12-13T08:15:00',
      end: '2026-12-13T09:15:00',
      timezone: 'floating',
    })
  })
})
