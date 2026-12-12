import type { EventFields } from '@yourdav/shared'
import { describe, expect, it } from 'vitest'
import { applyAll, applyThisAndFuture, applyThisOccurrence, deleteThisAndFuture, deleteThisOccurrence } from './editScope.js'
import { splitImportIcs } from './importIcs.js'
import { calendarObjectToIcs, icsToCalendarObject } from './mapper.js'
import { expandCalendarObject } from './recurrence.js'

const range = { start: '2026-01-01T00:00:00.000Z', end: '2028-01-01T00:00:00.000Z' }
const expand = (ics: string) => expandCalendarObject(ics, 'c', 'h', 'e', range)
const calendar = (...events: string[][]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n')
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:a', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT']

/** What the client would send back after opening `ics` and changing `changes`. */
function edit(ics: string, changes: Partial<EventFields> = {}): EventFields {
  const e = icsToCalendarObject(ics, 'c', 'h', 'e')
  const { summary, description, location, start, end, allDay, timezone, rrule, color, alarms, rdate } = e
  return { summary, description, location, start, end, allDay, timezone, rrule, color, alarms, rdate, ...changes }
}

const zoned = ['DTSTART;TZID=America/New_York:20261201T090000', 'DTEND;TZID=America/New_York:20261201T100000']
const daily = 'RRULE:FREQ=DAILY;COUNT=5'
const second = '2026-12-02T14:00:00.000Z'
const moved = { start: '2026-12-02T16:00:00.000Z', end: '2026-12-02T17:00:00.000Z' }

describe('editing keeps what the editor does not manage', () => {
  const rich = [
    'SUMMARY;LANGUAGE=en:Meet',
    'ORGANIZER:mailto:a@example.com',
    'ATTENDEE;PARTSTAT=ACCEPTED:mailto:b@example.com',
    'URL:https://example.com/meet',
    'STATUS:TENTATIVE',
    'TRANSP:TRANSPARENT',
    'CATEGORIES:Work',
    'X-CUSTOM:1',
    'BEGIN:VALARM',
    'ACTION:EMAIL',
    'TRIGGER:-PT10M',
    'SUMMARY:s',
    'DESCRIPTION:d',
    'ATTENDEE:mailto:a@example.com',
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER;RELATED=END:-PT5M',
    'DESCRIPTION:end',
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT15M',
    'DESCRIPTION:mine',
    'X-ALARM:keep',
    'END:VALARM',
  ]
  const ics = calendar(vevent(...zoned, ...rich))
  const kept = ['ORGANIZER', 'ATTENDEE;PARTSTAT=ACCEPTED', 'URL:', 'STATUS:TENTATIVE', 'TRANSP', 'CATEGORIES', 'X-CUSTOM', 'ACTION:EMAIL', 'RELATED=END', 'X-ALARM']

  it('through a rename, without counting it as a reschedule', () => {
    const result = applyAll(ics, edit(ics, { summary: 'Renamed' }))
    for (const line of kept) expect(result).toContain(line)
    expect(result).toContain('SUMMARY:Renamed')
    expect(result).not.toContain('SEQUENCE')
    expect(result).toContain('DTSTART;TZID=America/New_York:20261201T090000')
    expect(result).toMatch(/DTSTAMP:\d{8}T\d{6}Z/)
    expect(result).toMatch(/LAST-MODIFIED:\d{8}T\d{6}Z/)
  })

  it('through a move, bumping SEQUENCE', () => {
    const result = applyAll(ics, edit(ics, { start: '2026-12-01T15:00:00.000Z', end: '2026-12-01T16:00:00.000Z' }))
    for (const line of kept) expect(result).toContain(line)
    expect(result).toContain('DTSTART;TZID=America/New_York:20261201T100000')
    expect(result).toContain('SEQUENCE:1')
  })

  it('removes only the alarm the user removed', () => {
    const result = applyAll(ics, edit(ics, { alarms: [] }))
    expect(result).not.toContain('X-ALARM')
    expect(result).toContain('ACTION:EMAIL')
    expect(result).toContain('RELATED=END')
  })

  it('on a single-occurrence override', () => {
    const series = calendar(vevent(...zoned, daily, ...rich))
    const result = applyThisOccurrence(series, second, edit(series, moved))
    const override = result.split('BEGIN:VEVENT').find((part) => part.includes('RECURRENCE-ID'))!.split('END:VEVENT')[0]!
    for (const line of kept) expect(override).toContain(line)
    expect(override).not.toContain('RRULE')
    // Same type and zone as the series' DTSTART.
    expect(override).toContain('RECURRENCE-ID;TZID=America/New_York:20261202T090000')
    expect(expand(result).map((e) => e.start)).toContain(moved.start)
    expect(expand(result)).toHaveLength(5)
  })

  it('keeps DURATION until the times change, then writes DTEND only', () => {
    const withDuration = calendar(vevent(zoned[0]!, 'DURATION:PT1H', 'SUMMARY:d'))
    expect(applyAll(withDuration, edit(withDuration, { summary: 'x' }))).toContain('DURATION:PT1H')
    const longer = applyAll(withDuration, edit(withDuration, { end: '2026-12-01T16:00:00.000Z' }))
    expect(longer).not.toContain('DURATION')
    expect(longer).toContain('DTEND')
  })

  it('leaves a floating time floating when it is not moved', () => {
    const floating = calendar(vevent('DTSTART:20261201T090000', 'DTEND:20261201T100000', 'SUMMARY:f'))
    const fields = edit(floating, {
      summary: 'renamed',
      start: '2026-12-01T14:00:00.000Z',
      end: '2026-12-01T15:00:00.000Z',
      timezone: 'America/New_York',
    })
    expect(applyAll(floating, fields)).toContain('DTSTART:20261201T090000\r\n')
  })
})

describe('exceptions to a series', () => {
  const series = calendar(vevent(...zoned, daily, 'SUMMARY:s'))

  it('writes EXDATE in the series zone', () => {
    const result = deleteThisOccurrence(series, second)
    expect(result).toContain('EXDATE;TZID=America/New_York:20261202T090000')
    expect(result).toContain('SEQUENCE:1')
    expect(expand(result)).toHaveLength(4)
  })

  it('writes a UTC UNTIL when truncating a zoned series', () => {
    const result = deleteThisAndFuture(series, second)
    expect(result).toContain('UNTIL=20261202T135959Z')
    expect(expand(result)).toHaveLength(1)
  })

  it('takes later exclusions and extra dates to the new series', () => {
    const ics = calendar(
      vevent(...zoned, daily, 'SUMMARY:s', 'EXDATE;TZID=America/New_York:20261204T090000', 'RDATE;TZID=America/New_York:20261220T090000'),
    )
    const { updatedIcs, newSeriesIcs } = applyThisAndFuture(ics, second, edit(ics, { ...moved, rrule: 'FREQ=DAILY;COUNT=4' }))
    expect(expand(updatedIcs).map((e) => e.start)).toEqual(['2026-12-01T14:00:00.000Z'])
    const later = expand(newSeriesIcs).map((e) => e.start.slice(0, 10))
    expect(later).toEqual(['2026-12-02', '2026-12-03', '2026-12-05', '2026-12-20'])
  })

  it('keeps a floating series floating in RECURRENCE-ID, EXDATE and UNTIL', () => {
    const floating = calendar(vevent('DTSTART:20261201T090000', 'DTEND:20261201T100000', daily, 'SUMMARY:f'))
    expect(deleteThisOccurrence(floating, '2026-12-02T09:00:00')).toContain('EXDATE:20261202T090000\r\n')
    expect(deleteThisAndFuture(floating, '2026-12-02T09:00:00')).toContain('UNTIL=20261202T085959')
    expect(deleteThisAndFuture(floating, '2026-12-02T09:00:00')).not.toContain('UNTIL=20261202T085959Z')
  })
})

describe('reading other publishers', () => {
  it('resolves a named zone that was not embedded', () => {
    expect(expand(calendar(vevent(...zoned, 'SUMMARY:z')))[0]).toMatchObject({
      start: '2026-12-01T14:00:00.000Z',
      timezone: 'America/New_York',
    })
  })

  it('embeds that zone on import, and supplies a missing UID and DTSTAMP', () => {
    const [group] = splitImportIcs(calendar(['BEGIN:VEVENT', ...zoned, 'SUMMARY:z', 'END:VEVENT']))
    expect(group).toContain('BEGIN:VTIMEZONE')
    expect(group).toContain('UID:')
    expect(group).toMatch(/DTSTAMP:\d{8}T\d{6}Z/)
  })

  it('expands RDATE periods, each with its own length', () => {
    const ics = calendar(
      vevent(...zoned, 'RRULE:FREQ=DAILY;COUNT=2', 'RDATE;VALUE=PERIOD;TZID=America/New_York:20261210T100000/PT3H', 'SUMMARY:p'),
    )
    const events = expand(ics)
    expect(events.map((e) => [e.start, e.end])).toEqual([
      ['2026-12-01T14:00:00.000Z', '2026-12-01T15:00:00.000Z'],
      ['2026-12-02T14:00:00.000Z', '2026-12-02T15:00:00.000Z'],
      ['2026-12-10T15:00:00.000Z', '2026-12-10T18:00:00.000Z'],
    ])
    expect(applyAll(ics, edit(ics, { summary: 'renamed' }))).toContain('VALUE=PERIOD')
  })

  it('expands a period with no RRULE alongside the first occurrence', () => {
    const ics = calendar(vevent('DTSTART:20261201T090000Z', 'RDATE;VALUE=PERIOD:20261205T100000Z/20261205T130000Z', 'SUMMARY:p'))
    expect(expand(ics).map((e) => e.start)).toEqual(['2026-12-01T09:00:00.000Z', '2026-12-05T10:00:00.000Z'])
  })

  it('lets the first occurrence of a period series be excluded', () => {
    const ics = calendar(vevent('DTSTART:20261201T090000Z', 'RDATE;VALUE=PERIOD:20261205T100000Z/PT1H', 'SUMMARY:p'))
    const result = deleteThisOccurrence(ics, '2026-12-01T09:00:00.000Z')
    expect(expand(result).map((e) => e.start)).toEqual(['2026-12-05T10:00:00.000Z'])
  })

  it('writes UNTIL to match an all-day DTSTART', () => {
    const fields: EventFields = {
      summary: 'u', description: null, location: null, start: '2026-12-01', end: '2026-12-02', allDay: true,
      timezone: null, rrule: 'FREQ=DAILY;UNTIL=20261205T000000Z', color: null, alarms: [], rdate: [],
    }
    expect(calendarObjectToIcs('u', fields)).toMatch(/UNTIL=20261205\r\n/)
  })
})
