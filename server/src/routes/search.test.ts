import type { Calendar, CalendarObject, SearchRequest, SearchResponse } from '@yourdav/shared'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DavContext } from '../dav/context.js'

process.env.SESSION_SECRET ??= 'a'.repeat(64)

const storeMock: Record<string, ReturnType<typeof vi.fn>> = {
  discoverCalendars: vi.fn(),
  getEvents: vi.fn(),
}
vi.mock('../store/index.js', () => ({ store: storeMock }))

const { searchRoutes } = await import('./search.js')

const dav: DavContext = { baseUrl: 'https://caldav.example.com/dav/', username: 'alice', password: 'secret' }

function calendar(id: string): Calendar {
  return {
    id,
    displayName: id,
    color: '#ff0000',
    readOnly: false,
    supportsEvents: true,
    supportsTasks: false,
    isShared: false,
    ctag: 'ctag-1',
  }
}

function event(overrides: Partial<CalendarObject> = {}): CalendarObject {
  return {
    uid: 'uid',
    etag: '"e"',
    href: 'events/uid.ics',
    calendarId: 'cal1',
    summary: 'Standup',
    description: null,
    location: null,
    start: '2026-03-10T15:00:00.000Z',
    end: '2026-03-10T15:30:00.000Z',
    allDay: false,
    timezone: null,
    recurrenceId: null,
    isRecurring: false,
    rrule: null,
    color: null,
    conferences: [],
    alarms: [],
    rdate: [],
    ...overrides,
  }
}

/** The search route's answer to `body`. */
async function search(app: FastifyInstance, body: Partial<SearchRequest> = { q: 'standup' }) {
  return app.inject({ method: 'POST', url: '/api/search', payload: body })
}

async function results(app: FastifyInstance, body?: Partial<SearchRequest>): Promise<CalendarObject[]> {
  return ((await search(app, body)).json() as SearchResponse).results
}

async function buildApp(opts: { authenticated?: boolean } = {}): Promise<FastifyInstance> {
  const { authenticated = true } = opts
  const app = Fastify()
  app.decorateRequest('session', null as never)
  app.addHook('onRequest', async (req) => {
    req.session = { get: (key: string) => (key === 'dav' && authenticated ? dav : undefined) } as never
  })
  await app.register(searchRoutes, { prefix: '/api/search' })
  return app
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('POST /api/search', () => {
  it('401s when unauthenticated', async () => {
    const app = await buildApp({ authenticated: false })
    expect((await search(app)).statusCode).toBe(401)
  })

  it('400s on a missing or blank q', async () => {
    const app = await buildApp()
    expect((await search(app, {})).statusCode).toBe(400)
    expect((await search(app, { q: '  ' })).statusCode).toBe(400)
  })

  it('matches case-insensitively across summary/description/location and merges across calendars', async () => {
    storeMock.discoverCalendars.mockResolvedValue([calendar('cal1'), calendar('cal2')])
    storeMock.getEvents.mockImplementation(async (_ctx: DavContext, calendarId: string) => {
      if (calendarId === 'cal1') return [event({ summary: 'Team STANDUP', start: '2026-03-10T15:00:00.000Z' })]
      return [
        event({ summary: 'Lunch', description: 'standup notes review', start: '2026-03-05T12:00:00.000Z' }),
        event({ summary: 'Unrelated', location: 'Standup Room', start: '2026-03-20T09:00:00.000Z' }),
        event({ summary: 'Nothing matches here' }),
      ]
    })
    const app = await buildApp()
    const found = await results(app)
    expect(found).toHaveLength(3)
    // all in the past: newest first
    expect(found.map((r) => r.start)).toEqual(['2026-03-20T09:00:00.000Z', '2026-03-10T15:00:00.000Z', '2026-03-05T12:00:00.000Z'])
  })

  it('puts current and upcoming matches first, so the cap drops the oldest', async () => {
    const at = (days: number) => new Date(Date.now() + days * 86400000).toISOString()
    const timed = (uid: string, start: number, end = start) => event({ uid, start: at(start), end: at(end) })
    storeMock.discoverCalendars.mockResolvedValue([calendar('cal1')])
    storeMock.getEvents.mockResolvedValue([
      ...Array.from({ length: 30 }, (_, i) => timed(`old${i}`, -100 + i)),
      timed('later', 20),
      timed('soon', 2),
      timed('ongoing', -1, 1),
    ])
    const app = await buildApp()
    const found = await results(app)
    expect(found.slice(0, 4).map((r) => r.uid)).toEqual(['ongoing', 'soon', 'later', 'old29'])
    expect(found).toHaveLength(25)
    expect(found.some((r) => r.uid === 'old0')).toBe(false)
  })

  it('applies a default ~365-day-past/~730-day-future window when no dates are given', async () => {
    storeMock.discoverCalendars.mockResolvedValue([calendar('cal1')])
    storeMock.getEvents.mockResolvedValue([])
    const app = await buildApp()
    const before = Date.now()
    await search(app)
    const [, , range] = storeMock.getEvents.mock.calls[0] as [DavContext, string, { start: string; end: string }]

    const pastDays = (before - new Date(range.start).getTime()) / 86400000
    const futureDays = (new Date(range.end).getTime() - before) / 86400000
    expect(pastDays).toBeGreaterThan(365)
    expect(pastDays).toBeLessThan(368)
    expect(futureDays).toBeGreaterThan(730)
    expect(futureDays).toBeLessThan(733)
  })

  it('keeps only events on the picked dates, reading them in the viewer’s zone', async () => {
    storeMock.discoverCalendars.mockResolvedValue([calendar('cal1')])
    const at = (uid: string, start: string) => event({ uid, start, end: start })
    storeMock.getEvents.mockResolvedValue([
      // 23:00 on the 9th in New York
      at('before', '2026-03-10T03:00:00.000Z'),
      at('on', '2026-03-10T15:00:00.000Z'),
      // 21:00 on the 10th in New York
      at('late', '2026-03-11T01:00:00.000Z'),
      at('after', '2026-03-11T15:00:00.000Z'),
      event({ uid: 'allDay', allDay: true, start: '2026-03-10T00:00:00.000Z', end: '2026-03-11T00:00:00.000Z' }),
      event({ uid: 'dayBefore', allDay: true, start: '2026-03-09T00:00:00.000Z', end: '2026-03-10T00:00:00.000Z' }),
    ])
    const app = await buildApp()
    const found = await results(app, { q: 'standup', from: '2026-03-10', to: '2026-03-10', tz: 'America/New_York' })
    expect(found.map((e) => e.uid).sort()).toEqual(['allDay', 'late', 'on'])
  })

  it('searches only the calendars asked for', async () => {
    storeMock.discoverCalendars.mockResolvedValue([calendar('cal1'), calendar('cal2')])
    storeMock.getEvents.mockResolvedValue([])
    const app = await buildApp()
    await search(app, { q: 'standup', calendarIds: ['cal2'] })
    expect(storeMock.getEvents.mock.calls.map((c) => c[1])).toEqual(['cal2'])
  })

  it.each([
    { from: '10/03/2026' },
    { to: '2026-13-01' },
    { from: '2026-03-02', to: '2026-03-01' },
    { calendarIds: 'cal1' as never },
    { subscriptions: [{ id: 'a' }] as never },
  ])('400s on %o', async (extra) => {
    const app = await buildApp()
    expect((await search(app, { q: 'standup', ...extra })).statusCode).toBe(400)
  })

  it('searches feeds around today when the range is too long, and says so', async () => {
    storeMock.discoverCalendars.mockResolvedValue([])
    const app = await buildApp()
    const body = { q: 'christmas', from: '1990-01-01', to: '2040-12-31', subscriptions: [{ id: 'h', url: 'holidays:US' }] }
    const response = (await search(app, body)).json() as SearchResponse
    const year = new Date().getUTCFullYear()
    expect(Number(response.feedDates!.from.slice(0, 4))).toBeLessThan(year)
    expect(Number(response.feedDates!.to.slice(0, 4))).toBeGreaterThan(year)
    expect(response.results[0]!.start >= `${year}`).toBe(true)
  })

  it('searches subscriptions under the client’s ids, and names the ones it could not', async () => {
    storeMock.discoverCalendars.mockResolvedValue([])
    const app = await buildApp()
    const response = (
      await search(app, {
        q: 'christmas',
        from: '2026-01-01',
        to: '2026-12-31',
        subscriptions: [
          { id: 'holidays', url: 'holidays:US' },
          { id: 'bad', url: 'ftp://example.com/x.ics' },
        ],
      })
    ).json() as SearchResponse
    expect(response.results.map((e) => [e.calendarId, e.start.slice(0, 10)])).toEqual([['holidays', '2026-12-25']])
    expect(response.failed).toEqual(['bad'])
  })

  it('caps results at MAX_RESULTS (25)', async () => {
    storeMock.discoverCalendars.mockResolvedValue([calendar('cal1')])
    const many = Array.from({ length: 150 }, (_, i) =>
      event({ uid: `uid-${i}`, summary: 'Standup', start: new Date(2026, 0, 1 + i).toISOString() }),
    )
    storeMock.getEvents.mockResolvedValue(many)
    const app = await buildApp()
    expect(await results(app)).toHaveLength(25)
  })

  describe('when the store exposes a search index (searchEvents)', () => {
    afterEach(() => {
      delete storeMock.searchEvents
    })

    it('delegates to store.searchEvents (no window sweep) and still sorts + caps', async () => {
      const many = Array.from({ length: 150 }, (_, i) =>
        event({ uid: `u${i}`, summary: 'Standup', start: new Date(2000, 0, 1 + i).toISOString() }),
      )
      storeMock.searchEvents = vi.fn().mockResolvedValue(many)
      const app = await buildApp()
      const found = await results(app)

      expect(found).toHaveLength(25)
      expect(storeMock.searchEvents).toHaveBeenCalledWith(dav, 'standup', 'utc', { calendarIds: undefined, dates: undefined })
      expect(storeMock.discoverCalendars).not.toHaveBeenCalled()
      expect(storeMock.getEvents).not.toHaveBeenCalled()
      expect(found[0]!.start > found[24]!.start).toBe(true)
    })
  })
})
