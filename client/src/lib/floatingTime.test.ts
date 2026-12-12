import type { CalendarObject } from '@yourdav/shared'
import { DateTime } from 'luxon'
import { describe, expect, it } from 'vitest'
import { localizeFloating } from './floatingTime.js'

const event = {
  start: '2026-12-13T08:15:00',
  end: '2026-12-13T09:15:00',
  timezone: 'floating',
  recurrenceId: '2026-12-13T08:15:00',
  rdate: ['2026-12-20T08:15:00', '2026-12-27'],
} as CalendarObject

describe('localizeFloating', () => {
  it("keeps the wall-clock time in the browser's zone", () => {
    const local = localizeFloating(event)
    expect(local.start).toBe(new Date(2026, 11, 13, 8, 15).toISOString())
    expect(local.end).toBe(new Date(2026, 11, 13, 9, 15).toISOString())
    expect(local.rdate).toEqual([new Date(2026, 11, 20, 8, 15).toISOString(), '2026-12-27'])
    expect(local.timezone).toBe(DateTime.local().zoneName)
    expect(local.recurrenceId).toBe(event.recurrenceId)
  })

  it('leaves zoned events alone', () => {
    const zoned = { ...event, start: '2026-12-13T13:15:00.000Z', timezone: 'America/New_York' }
    expect(localizeFloating(zoned)).toBe(zoned)
  })
})
