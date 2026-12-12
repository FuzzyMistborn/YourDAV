import { nearestCssColorName } from '@yourdav/shared'
import ICAL from 'ical.js'
import { describe, expect, it } from 'vitest'
import { applyAll } from './editScope.js'
import { mergeIcsObjects } from './exportIcs.js'
import { calendarObjectToIcs, icsToCalendarObject } from './mapper.js'
import { parseExternalIcs } from './parseExternalIcs.js'
import { readColor, readFeedMetadata } from './rfc7986.js'

const event = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VEVENT', 'UID:a', 'DTSTAMP:20260101T000000Z',
    'DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z', 'SUMMARY:s', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
const read = (ics: string) => icsToCalendarObject(ics, 'c', 'h', 'e')
const fieldsFrom = (ics: string, color: string | null) => {
  const { summary, description, location, start, end, allDay, timezone, rrule, alarms, rdate } = read(ics)
  return { summary, description, location, start, end, allDay, timezone, rrule, color, alarms, rdate }
}

describe('COLOR', () => {
  it('writes a colour name, keeping an exact value beside it', () => {
    const ics = calendarObjectToIcs('a', fieldsFrom(event(), '#3b82f6'))
    expect(ics).toContain(`COLOR:${nearestCssColorName('#3b82f6')}`)
    expect(ics).not.toContain('\nCOLOR:#')
    expect(read(ics).color).toBe('#3b82f6')
  })

  it('needs no extra property for a named colour', () => {
    const ics = calendarObjectToIcs('a', fieldsFrom(event(), '#40e0d0'))
    expect(ics).toContain('COLOR:turquoise')
    expect(ics).not.toContain('X-YOURDAV-COLOR')
  })

  it("reads another client's name, ignoring a stale exact value", () => {
    expect(read(event('COLOR:Red')).color).toBe('#ff0000')
    expect(read(event('COLOR:red', 'X-YOURDAV-COLOR:#3b82f6')).color).toBe('#ff0000')
    expect(read(event('COLOR:no-such-colour')).color).toBeNull()
  })

  it('reads the hex older versions wrote, and replaces it on the next save', () => {
    const legacy = event('COLOR:#3b82f6')
    expect(read(legacy).color).toBe('#3b82f6')
    expect(applyAll(legacy, fieldsFrom(legacy, '#3b82f6'))).not.toContain('\nCOLOR:#')
    expect(mergeIcsObjects([legacy])).not.toContain('\nCOLOR:#')
  })

  it('leaves an unrecognised value alone, and removes a cleared one', () => {
    const odd = event('COLOR:no-such-colour')
    expect(applyAll(odd, fieldsFrom(odd, null))).toContain('COLOR:no-such-colour')
    const red = event('COLOR:red')
    expect(applyAll(red, fieldsFrom(red, null))).not.toContain('\nCOLOR:')
  })
})

describe('CONFERENCE', () => {
  const ics = event(
    'CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO;LABEL="Join, here":https://meet.example/a?b=1,2',
    'CONFERENCE;VALUE=URI:javascript:alert(1)',
    'IMAGE;VALUE=URI;DISPLAY=BADGE:https://example.com/i.png',
  )

  it('offers safe links only', () => {
    expect(read(ics).conferences).toEqual([{ url: 'https://meet.example/a?b=1,2', label: 'Join, here' }])
  })

  it('survives an edit, with IMAGE', () => {
    const result = applyAll(ics, { ...fieldsFrom(ics, null), summary: 'renamed' }).replace(/\r\n /g, '')
    expect(result).toContain('FEATURE=AUDIO,VIDEO;')
    expect(result).toContain('https://meet.example/a?b=1,2\r\n')
    // RFC 7986 requires VALUE on both.
    expect(result).toMatch(/CONFERENCE;[^\r]*VALUE=URI/)
    expect(result).toMatch(/IMAGE;[^\r]*VALUE=URI/)
  })
})

describe('calendar properties', () => {
  const feed = (...lines: string[]) =>
    readFeedMetadata(new ICAL.Component(parseExternalIcs(['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n'))))

  it('reads NAME, COLOR and REFRESH-INTERVAL ahead of the X- forms', () => {
    expect(
      feed('X-WR-CALNAME:old', 'NAME:Work\\, home', 'COLOR:teal', 'REFRESH-INTERVAL;VALUE=DURATION:PT2H'),
    ).toEqual({ name: 'Work, home', color: '#008080', refreshSeconds: 7200 })
    expect(feed('X-WR-CALNAME:a\\, b', 'X-APPLE-CALENDAR-COLOR:#112233FF')).toEqual({
      name: 'a, b',
      color: '#112233',
      refreshSeconds: null,
    })
  })

  it.each(['REFRESH-INTERVAL:', 'REFRESH-INTERVAL;VALUE=DURATION:1 day'])('ignores a malformed %s', (line) => {
    expect(feed('NAME:n', line)).toEqual({ name: 'n', color: null, refreshSeconds: null })
  })

  it('names and colours an exported calendar', () => {
    const result = mergeIcsObjects([event()], { uid: 'abc', name: 'Work, home', color: '#3b82f6FF' })
    expect(result).toContain('NAME:Work\\, home')
    expect(result).toContain('X-WR-CALNAME:Work\\, home')
    expect(result).toContain('UID:abc')
    expect(result).toContain('X-APPLE-CALENDAR-COLOR:#3b82f6')
    expect(result).toContain('LAST-MODIFIED:20260101T000000Z')
    expect(readColor(new ICAL.Component(ICAL.parse(result)))).toBe('#3b82f6')
  })
})
