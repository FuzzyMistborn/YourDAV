// @vitest-environment happy-dom
import type { CalendarObject } from '@yourdav/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiRequestError } from '../../api.js'
import { useCalendarsStore } from '../../stores/calendars.js'
import { useUndoStore } from '../../stores/undo.js'
import { cleanup, click, find, mount, setup, submit, type } from '../../test/mount.js'
import EventDialogs from './EventDialogs.vue'

const event: CalendarObject = {
  uid: 'u1',
  etag: '"1"',
  href: '/cal/u1.ics',
  calendarId: 'cal',
  summary: 'Dentist',
  description: null,
  location: null,
  start: '2026-12-16T10:00:00Z',
  end: '2026-12-16T11:00:00Z',
  allDay: false,
  timezone: 'UTC',
  recurrenceId: null,
  isRecurring: false,
  rrule: null,
  color: null,
  conferences: [],
  alarms: [],
  rdate: [],
}

type Exposed = { showDetail: (e: CalendarObject, p: { x: number; y: number }) => void }

function render(shown: CalendarObject) {
  const refetch = vi.fn()
  const onError = vi.fn()
  // Snapshotted before a delete, for Undo.
  vi.spyOn(api, 'exportEventIcs').mockResolvedValue('BEGIN:VCALENDAR\r\nEND:VCALENDAR')
  useCalendarsStore().calendars = [
    { id: 'cal', displayName: 'Home', color: '#0082c9', readOnly: false, isShared: false, supportsEvents: true, supportsTasks: false, ctag: null },
  ]
  const { root, vm } = mount(EventDialogs, { refetch, onError })
  ;(vm as Exposed).showDetail(shown, { x: 0, y: 0 })
  return { root, refetch, onError }
}

beforeEach(setup)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('EventDialogs', () => {
  it('deletes after confirmation, and offers to undo', async () => {
    const remove = vi.spyOn(api, 'deleteEvent').mockResolvedValue(undefined)
    const { root } = render(event)
    await vi.waitFor(() => find(document.body, '.popover .btn-danger'))
    await click(document.body, '.popover .btn-danger')
    expect(remove).not.toHaveBeenCalled()
    await click(root, '.overlay .btn-danger')
    await vi.waitFor(() => expect(useUndoStore().pending).toBeTruthy())
    expect(remove).toHaveBeenCalledWith('cal', 'u1', expect.objectContaining({ etag: '"1"', scope: 'all' }))
  })

  it('asks which occurrences to change for a recurring event', async () => {
    const update = vi.spyOn(api, 'updateEvent').mockResolvedValue(event)
    const { root } = render({ ...event, isRecurring: true, rrule: 'FREQ=WEEKLY', recurrenceId: event.start })
    await vi.waitFor(() => find(document.body, '.popover .btn-primary'))
    await click(document.body, '.popover .btn-primary')
    await type(find(root, '.dialog__title'), 'Checkup')
    submit(find(root, 'form.dialog'))

    await vi.waitFor(() => find(root, '.dialog__options .btn'))
    expect(update).not.toHaveBeenCalled()
    await click(root, '.dialog__options .btn')
    await vi.waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0]![2]).toMatchObject({ scope: 'this', recurrenceId: event.start })
  })

  it('reports a failed delete to the view', async () => {
    vi.spyOn(api, 'deleteEvent').mockRejectedValue(new ApiRequestError(403, { error: 'forbidden', message: 'Read-only' }))
    const { root, onError } = render(event)
    await vi.waitFor(() => find(document.body, '.popover .btn-danger'))
    await click(document.body, '.popover .btn-danger')
    await click(root, '.overlay .btn-danger')
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('Read-only'))
  })

  it('treats a series hit with no occurrence as the whole series', async () => {
    const remove = vi.spyOn(api, 'deleteEvent').mockResolvedValue(undefined)
    const { root } = render({ ...event, isRecurring: true, rrule: 'FREQ=WEEKLY;COUNT=2' })
    await vi.waitFor(() => find(document.body, '.popover .btn-danger'))
    await click(document.body, '.popover .btn-danger')
    await click(root, '.overlay .btn-danger')
    await vi.waitFor(() => expect(remove).toHaveBeenCalled())
    expect(remove.mock.calls[0]![2]).toMatchObject({ scope: 'all' })
    expect(root.querySelector('.dialog__options')).toBeNull()
  })
})
