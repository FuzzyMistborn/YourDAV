import type { CalendarObject } from '@yourdav/shared'
import type { FastifyInstance } from 'fastify'
import { readSubscriptionsProp, SettingsUnsupportedError, writeSubscriptionsProp } from '../dav/userSettings.js'
import { holidayCountries, isHolidayUrl, isKnownHolidayUrl } from '../ical/holidays.js'
import { fetchSubscriptionEvents, fetchSubscriptionMetadata } from '../ical/subscription.js'
import { requireSession } from './requireSession.js'

// A feed is re-fetched and re-expanded on every view change, and the URL is
// user-supplied, so repeated identical requests are cached briefly (and
// concurrent ones share a single fetch) rather than each hitting the remote
// server and the recurrence expander.
const CACHE_TTL_MS = 60_000
// A feed's REFRESH-INTERVAL (RFC 7986) lengthens that, up to this much.
const MAX_CACHE_TTL_MS = 60 * 60_000
const CACHE_MAX_ENTRIES = 100
const cache = new Map<string, { expires: number; events: Promise<CalendarObject[]> }>()

// Concurrent uncached fetches allowed per CalDAV account. The client asks for
// every enabled subscription at once, so the excess waits its turn; only a
// queue far beyond what one account's list can produce is refused.
const MAX_CONCURRENT_PER_USER = 4
const MAX_QUEUED_PER_USER = 200
const fetchQueues = new Map<string, { active: number; waiting: (() => void)[] }>()

/** Runs `task` once the account has a free fetch slot; null if its queue is full. */
function withFetchSlot<T>(userKey: string, task: () => Promise<T>): Promise<T> | null {
  const queue = fetchQueues.get(userKey) ?? { active: 0, waiting: [] }
  fetchQueues.set(userKey, queue)
  let slot = Promise.resolve()
  if (queue.active < MAX_CONCURRENT_PER_USER) queue.active++
  else if (queue.waiting.length < MAX_QUEUED_PER_USER) slot = new Promise((resolve) => queue.waiting.push(resolve))
  else return null
  return slot.then(task).finally(() => {
    // Hand the slot straight to the next waiter, if there is one.
    const next = queue.waiting.shift()
    if (next) next()
    else if (--queue.active === 0) fetchQueues.delete(userKey)
  })
}

// Bounds the recurrence expansion a single request can demand; comfortably
// above the widest view the client asks for (year view plus padding).
const MAX_RANGE_MS = 800 * 24 * 60 * 60 * 1000

/** Test hook: forget every cached feed and fetch queue. */
export function clearSubscriptionCache(): void {
  cache.clear()
  fetchQueues.clear()
}

const MAX_SUBSCRIPTIONS = 100
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/

interface StoredSubscription {
  id: string
  name: string
  url: string
  color: string
}

/** Why `url` can't be fetched as a feed, or null. Only a protocol sanity check: the fetch guards the rest. */
function feedUrlError(url: string): string | null {
  // fetchSubscriptionEvents normalizes internally (webcal://, Google embed links).
  let parsed: URL
  try {
    parsed = new URL(url.replace(/^webcal:\/\//, 'https://'))
  } catch {
    return 'Invalid subscription URL'
  }
  if (!isHolidayUrl(url) && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'Only http(s)/webcal URLs are supported'
  }
  if (isHolidayUrl(url) && !isKnownHolidayUrl(url)) return 'Unknown holiday country'
  return null
}

/** Strict shape check -- this is stored server-side and read back by every browser of the account. */
function validSubscriptions(value: unknown): value is StoredSubscription[] {
  if (!Array.isArray(value) || value.length > MAX_SUBSCRIPTIONS) return false
  return value.every((s) => {
    if (!s || typeof s !== 'object') return false
    const { id, name, url, color } = s as Record<string, unknown>
    if (typeof id !== 'string' || id.length === 0 || id.length > 100) return false
    if (typeof name !== 'string' || name.length > 200) return false
    if (typeof url !== 'string' || url.length === 0 || url.length > 2048) return false
    if (typeof color !== 'string' || !COLOR_RE.test(color)) return false
    return true
  })
}

export async function subscriptionRoutes(app: FastifyInstance): Promise<void> {
  // The account's subscription list, stored as a property on the DAV
  // server's calendar home (see dav/userSettings.ts). `subscriptions` is
  // null when nothing has been saved there yet, so the client knows whether
  // to migrate its browser-local list.
  app.get('/', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return
    let raw: string | null
    try {
      raw = await readSubscriptionsProp(dav)
    } catch (err) {
      // Not "nothing saved": the client must not seed over a list it couldn't read.
      req.log.warn({ err }, 'Could not read stored subscriptions')
      return reply.code(502).send({ error: 'bad_gateway', message: 'Could not read subscriptions from the DAV server' })
    }
    if (raw === null) return reply.send({ subscriptions: null })
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = undefined
    }
    if (validSubscriptions(parsed)) return reply.send({ subscriptions: parsed })
    // Something is stored but unusable; flag it so the client leaves it alone.
    req.log.warn('Stored subscriptions failed validation')
    return reply.send({ subscriptions: null, invalid: true })
  })

  app.put<{ Body: { subscriptions?: unknown } }>('/', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return
    const subscriptions = req.body?.subscriptions
    if (!validSubscriptions(subscriptions)) {
      return reply.code(400).send({ error: 'bad_request', message: 'Invalid subscriptions list' })
    }
    try {
      await writeSubscriptionsProp(dav, JSON.stringify(subscriptions))
    } catch (err) {
      if (err instanceof SettingsUnsupportedError) {
        return reply.code(501).send({ error: 'not_supported', message: 'This DAV server cannot store subscriptions' })
      }
      req.log.warn({ err }, 'Could not store subscriptions')
      return reply.code(502).send({ error: 'bad_gateway', message: 'Could not save subscriptions to the DAV server' })
    }
    return reply.code(204).send()
  })

  // Countries offered by the built-in holiday calendars (holidays:<code>).
  app.get('/holiday-countries', async (req, reply) => {
    if (!requireSession(req, reply)) return
    return reply.send(holidayCountries())
  })

  // A feed's own name and colour, to prefill a new subscription.
  app.get<{ Querystring: { url?: string } }>('/metadata', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return
    const { url } = req.query
    if (!url) return reply.code(400).send({ error: 'bad_request', message: 'url query param is required' })
    const urlError = isHolidayUrl(url) ? 'Holiday calendars have no metadata' : feedUrlError(url)
    if (urlError) return reply.code(400).send({ error: 'bad_request', message: urlError })

    const metadata = withFetchSlot(`${dav.baseUrl}\n${dav.username}`, () => fetchSubscriptionMetadata(url))
    if (!metadata) {
      return reply.code(429).send({ error: 'too_many_requests', message: 'Too many subscription requests in progress' })
    }
    try {
      const { name, color } = await metadata
      return reply.send({ name, color })
    } catch (err) {
      req.log.warn({ err }, 'Failed to fetch subscription feed')
      return reply.code(502).send({ error: 'bad_gateway', message: 'Could not fetch or parse the subscription feed' })
    }
  })

  app.get<{ Querystring: { url?: string; start?: string; end?: string } }>('/events', async (req, reply) => {
    // Fetches an arbitrary user-supplied URL server-side; safeFetchExternal
    // (server/src/dav/ssrf.ts) blocks private/loopback/link-local
    // addresses (incl. cloud metadata endpoints), re-validates every
    // redirect hop, and caps the response size.
    const dav = requireSession(req, reply)
    if (!dav) return

    const { url, start, end } = req.query
    if (!url || !start || !end) {
      return reply
        .code(400)
        .send({ error: 'bad_request', message: 'url, start and end query params are required' })
    }
    if (Number.isNaN(new Date(start).getTime()) || Number.isNaN(new Date(end).getTime())) {
      return reply.code(400).send({ error: 'bad_request', message: 'start and end must be valid ISO dates' })
    }

    const rangeMs = new Date(end).getTime() - new Date(start).getTime()
    if (rangeMs < 0 || rangeMs > MAX_RANGE_MS) {
      return reply.code(400).send({ error: 'bad_request', message: 'start/end range is invalid or too large' })
    }

    const urlError = feedUrlError(url)
    if (urlError) return reply.code(400).send({ error: 'bad_request', message: urlError })

    const now = Date.now()
    for (const [key, entry] of cache) {
      if (entry.expires <= now) cache.delete(key)
    }
    const cacheKey = JSON.stringify([url, start, end])
    let cached = cache.get(cacheKey)
    if (!cached) {
      let refreshMs = 0
      const fetchFeed = () =>
        fetchSubscriptionEvents(url, { start, end }, (metadata) => {
          refreshMs = (metadata.refreshSeconds ?? 0) * 1000
        })
      // Holiday calendars are generated locally (no network), so they neither
      // count toward nor wait on the per-account fetch cap.
      const events = isHolidayUrl(url) ? fetchFeed() : withFetchSlot(`${dav.baseUrl}\n${dav.username}`, fetchFeed)
      if (!events) {
        return reply.code(429).send({ error: 'too_many_requests', message: 'Too many subscription requests in progress' })
      }
      // The TTL starts when the fetch finishes, so time spent queued can't
      // expire an entry that later requests should still be sharing.
      const entry = { expires: Infinity, events }
      cached = entry
      cache.set(cacheKey, entry)
      void events.then(
        () => {
          entry.expires = Date.now() + Math.min(Math.max(refreshMs, CACHE_TTL_MS), MAX_CACHE_TTL_MS)
        },
        () => {},
      )
      // Failures aren't worth caching.
      events.catch(() => {
        if (cache.get(cacheKey) === cached) cache.delete(cacheKey)
      })
      if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!)
    }

    try {
      return reply.send(await cached.events)
    } catch (err) {
      req.log.warn({ err }, 'Failed to fetch subscription feed')
      return reply.code(502).send({ error: 'bad_gateway', message: 'Could not fetch or parse the subscription feed' })
    }
  })
}
