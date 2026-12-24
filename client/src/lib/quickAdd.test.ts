import { describe, expect, it } from 'vitest'
import { loadParser, parseQuickAdd } from './quickAdd.js'

// Thursday 24 December 2026, 09:30 in New York.
const options = { zone: 'America/New_York', defaultMinutes: 60, now: new Date('2026-12-24T14:30:00Z') }
const en = await loadParser('en', 'en-US')
const read = (text: string) => parseQuickAdd(text, en, options)

describe('parseQuickAdd', () => {
  it('reads a title, a day and a time', () => {
    expect(read('Lunch Friday 12pm')).toEqual({
      summary: 'Lunch',
      start: '2026-12-25T17:00:00.000Z',
      end: '2026-12-25T18:00:00.000Z',
      allDay: false,
    })
  })

  it('takes the time in the given zone, not the browser’s', () => {
    expect(parseQuickAdd('Call tomorrow at 9am', en, { ...options, zone: 'Asia/Tokyo' })?.start).toBe(
      '2026-12-25T00:00:00.000Z',
    )
  })

  it('drops the word left before the date', () => {
    expect(read('Coffee with Sam on Monday at 3pm')?.summary).toBe('Coffee with Sam')
    expect(read('Tomorrow 8am standup')?.summary).toBe('standup')
  })

  it('reads ranges and lengths', () => {
    expect(read('Review Friday 2-3:30pm')).toMatchObject({ summary: 'Review', end: '2026-12-25T20:30:00.000Z' })
    expect(read('Workshop Friday 1pm for 2 hours')).toMatchObject({
      summary: 'Workshop',
      start: '2026-12-25T18:00:00.000Z',
      end: '2026-12-25T20:00:00.000Z',
    })
  })

  it('makes a day without a time all-day, with an exclusive end', () => {
    expect(read('Holiday Jan 4')).toEqual({ summary: 'Holiday', start: '2027-01-04', end: '2027-01-05', allDay: true })
  })

  it('uses the next full hour when no date is given', () => {
    expect(read('Buy milk')).toMatchObject({ summary: 'Buy milk', start: '2026-12-24T15:00:00.000Z', allDay: false })
  })

  it('counts relative times from now, whatever zone the browser is in', () => {
    const london = { ...options, zone: 'Europe/London' }
    expect(parseQuickAdd('Call in 2 hours', en, london)?.start).toBe('2026-12-24T16:30:00.000Z')
    expect(parseQuickAdd('Standup now', en, london)?.start).toBe('2026-12-24T14:30:00.000Z')
  })

  it('joins a day and a time said apart', () => {
    expect(read('Dinner tomorrow with Bob at 7pm')).toMatchObject({
      summary: 'Dinner with Bob',
      start: '2026-12-26T00:00:00.000Z',
      allDay: false,
    })
  })

  it('treats a part of the day as a time', () => {
    expect(read('Dinner tonight')).toMatchObject({ summary: 'Dinner', allDay: false })
    expect(read('Run tomorrow morning')).toMatchObject({ summary: 'Run', allDay: false })
  })

  it('returns nothing for an empty box', () => {
    expect(read('  ')).toBeNull()
  })

  it('reads day/month order outside the US', async () => {
    const gb = await loadParser('en', 'en-GB')
    expect(parseQuickAdd('Dentist 3/4', gb, options)?.start).toBe('2027-04-03')
  })

  it('reads French and Spanish', async () => {
    const fr = parseQuickAdd('Déjeuner vendredi à 12h', await loadParser('fr'), options)
    expect(fr).toMatchObject({ summary: 'Déjeuner', start: '2026-12-25T17:00:00.000Z' })
    const es = parseQuickAdd('Comida el viernes a las 12:00', await loadParser('es'), options)
    expect(es).toMatchObject({ summary: 'Comida', start: '2026-12-25T17:00:00.000Z' })
  })
})
