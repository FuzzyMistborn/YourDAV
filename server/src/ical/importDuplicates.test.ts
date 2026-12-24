import { describe, expect, it } from 'vitest'
import { eventIdentity, findDuplicates, storedUid, withUid } from './importDuplicates.js'
import { splitImportIcsCapped } from './importIcs.js'

function vcalendar(...events: string[][]): string {
  const body = events.flatMap((lines) => ['BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'])
  return ['BEGIN:VCALENDAR', 'PRODID:-//test//EN', 'VERSION:2.0', ...body, 'END:VCALENDAR'].join('\r\n')
}

const lunch = (uid: string, ...extra: string[]) => [
  `UID:${uid}`,
  'DTSTART:20260310T120000Z',
  'DTEND:20260310T130000Z',
  'SUMMARY:Lunch',
  ...extra,
]

const check = (file: string, existing: string[]) => findDuplicates(splitImportIcsCapped(file).groups, existing)

describe('findDuplicates', () => {
  it('matches by UID even when the event has changed since', () => {
    const existing = vcalendar(lunch('a').map((line) => line.replace('Lunch', 'Renamed')))
    expect(check(vcalendar(lunch('a')), [existing])).toEqual(['calendar'])
  })

  it('matches by title and times a copy stored under another UID', () => {
    // The same instant written in a zone rather than UTC.
    const existing = vcalendar([
      'UID:other',
      'DTSTART;TZID=America/New_York:20260310T080000',
      'DURATION:PT1H',
      'SUMMARY:Lunch',
    ])
    expect(check(vcalendar(lunch('a')), [existing])).toEqual(['calendar'])
  })

  it('tells apart events that differ in title, time or repeat rule', () => {
    const existing = vcalendar(lunch('other'))
    const file = vcalendar(
      lunch('a', 'RRULE:FREQ=WEEKLY'),
      lunch('b').map((line) => line.replace('Lunch', 'Dinner')),
      lunch('c').map((line) => line.replace('T120000Z', 'T110000Z')),
    )
    expect(check(file, [existing])).toEqual([null, null, null])
  })

  it('marks a repeat within the file, after its first appearance', () => {
    expect(check(vcalendar(lunch('a'), lunch('b')), [])).toEqual([null, 'file'])
  })

  it('recognises a long UID by the shorter one it is stored under', () => {
    const uid = 'u'.repeat(300)
    expect(storedUid(uid).length).toBeLessThanOrEqual(200)
    const existing = vcalendar(lunch(storedUid(uid)).map((line) => line.replace('Lunch', 'Renamed')))
    expect(check(vcalendar(lunch(uid)), [existing])).toEqual(['calendar'])
  })
})

describe('withUid', () => {
  it('renames every VEVENT of the object', () => {
    const ics = withUid(vcalendar(lunch('a'), lunch('a', 'RECURRENCE-ID:20260317T120000Z')), 'b')
    expect(ics.match(/UID:b/g)).toHaveLength(2)
    expect(eventIdentity(ics)?.uid).toBe('b')
  })
})
