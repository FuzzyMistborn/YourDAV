import type { CalendarObject, SearchRequest, SearchResponse, TimeRange } from '@yourdav/shared'
import type { FastifyInstance } from 'fastify'
import { DateTime } from 'luxon'
import { type DateFilter, hasEnded, instantOf, onDates, viewerZone } from '../ical/eventTimes.js'
import { cachedSubscriptionEvents } from '../ical/subscriptionCache.js'
import { isString } from '../ical/validate.js'
import { store } from '../store/index.js'
import { requireSession } from './requireSession.js'
import { feedUrlError } from './subscriptions.js'

const DEFAULT_WINDOW_PAST_DAYS = 365
const DEFAULT_WINDOW_FUTURE_DAYS = 730
// Bounds how far a feed's repeating events are expanded for one search.
const MAX_FEED_WINDOW_DAYS = 3660
// How long a search waits for a feed. The fetch carries on, so the next search has it.
const FEED_WAIT_MS = 8000
const MAX_SUBSCRIPTIONS = 100
const MAX_RESULTS = 25

function matches(event: CalendarObject, needle: string): boolean {
  return (
    event.summary.toLowerCase().includes(needle) ||
    (event.description?.toLowerCase().includes(needle) ?? false) ||
    (event.location?.toLowerCase().includes(needle) ?? false)
  )
}

/** Current and upcoming matches first, soonest first; then past ones, newest first. */
function byRelevance(events: CalendarObject[], now: number, zone: string): CalendarObject[] {
  const start = (e: CalendarObject): number => instantOf(e.start, zone)
  const past = (e: CalendarObject): boolean => hasEnded(e, now, zone)
  return [...events].sort((a, b) => {
    if (past(a) !== past(b)) return past(a) ? 1 : -1
    return past(a) ? start(b) - start(a) : start(a) - start(b)
  })
}

/**
 * The span to expand events over. Padded past the picked dates (which onDates
 * then applies exactly), and in whole days so repeated searches share cached
 * feeds. An open end reaches as far as an unfiltered search does.
 */
function searchWindow({ from, to }: DateFilter, now: Date): TimeRange {
  const day = 86400000
  const today = Date.parse(now.toISOString().slice(0, 10))
  const first = from ? Date.parse(from) : undefined
  const last = to ? Date.parse(to) : undefined
  const start = first ?? Math.min(today, last ?? today) - DEFAULT_WINDOW_PAST_DAYS * day
  const end = last ?? Math.max(today, first ?? today) + DEFAULT_WINDOW_FUTURE_DAYS * day
  return { start: new Date(start - day).toISOString(), end: new Date(end + 2 * day).toISOString() }
}

/** `range`, cut down to what a feed is expanded over: around today when it reaches it. */
function feedWindow(range: TimeRange, now: number): TimeRange {
  const max = MAX_FEED_WINDOW_DAYS * 86400000
  const start = Date.parse(range.start)
  const end = Date.parse(range.end)
  if (end - start <= max) return range
  const today = Math.floor(now / 86400000) * 86400000
  const from = Math.max(start, Math.min(today - max / 2, end - max))
  return { start: new Date(from).toISOString(), end: new Date(from + max).toISOString() }
}

/**
 * Used when the store has no real search index (the plain DavCalendarStore):
 * substring-scan each calendar's events over a bounded window. Scales with
 * calendar count x window -- fine at personal scale.
 */
async function windowSweep(
  dav: Parameters<typeof store.discoverCalendars>[0],
  needle: string,
  range: TimeRange,
  calendarIds: string[] | undefined,
): Promise<CalendarObject[]> {
  const calendars = (await store.discoverCalendars(dav)).filter((c) => !calendarIds || calendarIds.includes(c.id))
  const perCalendar = await Promise.all(calendars.map((cal) => store.getEvents(dav, cal.id, range)))
  return perCalendar.flat().filter((event) => matches(event, needle))
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for the feed')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function isDate(value: unknown): boolean {
  return isString(value) && /^\d{4}-\d\d-\d\d$/.test(value) && DateTime.fromISO(value).isValid
}

function requestError(body: Partial<SearchRequest>): string | null {
  const { q, from, to, calendarIds, subscriptions } = body
  if (!isString(q) || !q.trim()) return 'q is required'
  if ((from !== undefined && !isDate(from)) || (to !== undefined && !isDate(to))) return 'from and to must be YYYY-MM-DD'
  if (from && to && from > to) return 'from must not be after to'
  if (calendarIds !== undefined && !(Array.isArray(calendarIds) && calendarIds.every(isString))) {
    return 'calendarIds must be a list of ids'
  }
  if (
    subscriptions !== undefined &&
    !(
      Array.isArray(subscriptions) &&
      subscriptions.length <= MAX_SUBSCRIPTIONS &&
      subscriptions.every((s) => isString(s?.id) && isString(s?.url) && s.url.length <= 2048)
    )
  ) {
    return 'subscriptions must be a list of ids and URLs'
  }
  return null
}

export async function searchRoutes(app: FastifyInstance): Promise<void> {
  // A POST because feed URLs, which carry secret tokens, don't belong in a query string.
  app.post<{ Body: SearchRequest }>('/', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    const error = requestError(req.body ?? {})
    if (error) return reply.code(400).send({ error: 'bad_request', message: error })

    const { q, from, to, calendarIds, subscriptions = [] } = req.body
    const query = q.trim()
    const needle = query.toLowerCase()
    const zone = viewerZone(req.body.tz)
    const dates: DateFilter = { from, to }
    const filtered = Boolean(from || to)
    const range = searchWindow(dates, new Date())

    // When the store maintains a text index (SqliteCalendarStore, i.e.
    // CACHE_ENABLED), use it for a genuine full-history search. Otherwise
    // fall back to the bounded per-calendar sweep.
    const own = async (): Promise<CalendarObject[]> => {
      if (calendarIds?.length === 0) return []
      if (store.searchEvents) {
        return store.searchEvents(dav, query, zone, { calendarIds, dates: filtered ? dates : undefined })
      }
      const found = await windowSweep(dav, needle, range, calendarIds)
      return filtered ? found.filter((e) => onDates(e, dates, zone)) : found
    }

    const feedRange = feedWindow(range, Date.now())

    // A broken feed shouldn't break the search: it is named instead.
    const failed: string[] = []
    const fromFeed = async ({ id, url }: { id: string; url: string }): Promise<CalendarObject[]> => {
      try {
        if (feedUrlError(url)) throw new Error('Unsupported subscription URL')
        const events = cachedSubscriptionEvents(`${dav.baseUrl}\n${dav.username}`, url, feedRange)
        if (!events) throw new Error('Too many subscription requests in progress')
        return (await withTimeout(events, FEED_WAIT_MS))
          .filter((e) => matches(e, needle) && (!filtered || onDates(e, dates, zone)))
          .map((e) => ({ ...e, calendarId: id }))
      } catch (err) {
        req.log.warn({ err }, 'Could not search a subscription feed')
        failed.push(id)
        return []
      }
    }

    const found = await Promise.all([own(), ...subscriptions.map(fromFeed)])
    const response: SearchResponse = { results: byRelevance(found.flat(), Date.now(), zone).slice(0, MAX_RESULTS), failed }
    // Only worth saying if it cuts into what was asked for.
    if (subscriptions.length > 0 && feedRange !== range) {
      response.feedDates = { from: feedRange.start.slice(0, 10), to: feedRange.end.slice(0, 10) }
    }
    return reply.send(response)
  })
}
