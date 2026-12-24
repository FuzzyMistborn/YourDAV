import type { CalendarObject, TimeRange } from '@yourdav/shared'
import { isHolidayUrl } from './holidays.js'
import { fetchSubscriptionEvents } from './subscription.js'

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
export function withFetchSlot<T>(userKey: string, task: () => Promise<T>): Promise<T> | null {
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

/** Test hook: forget every cached feed and fetch queue. */
export function clearSubscriptionCache(): void {
  cache.clear()
  fetchQueues.clear()
}

/**
 * A feed's events over `range`, shared between identical requests. null when
 * the account already has too many fetches waiting.
 */
export function cachedSubscriptionEvents(userKey: string, url: string, range: TimeRange): Promise<CalendarObject[]> | null {
  const now = Date.now()
  for (const [key, entry] of cache) {
    if (entry.expires <= now) cache.delete(key)
  }
  const cacheKey = JSON.stringify([url, range.start, range.end])
  const cached = cache.get(cacheKey)
  if (cached) return cached.events

  let refreshMs = 0
  const fetchFeed = () =>
    fetchSubscriptionEvents(url, range, (metadata) => {
      refreshMs = (metadata.refreshSeconds ?? 0) * 1000
    })
  // Holiday calendars are generated locally (no network), so they neither
  // count toward nor wait on the per-account fetch cap. (Deferred so that a
  // failure rejects like a fetch does, rather than throwing here.)
  const events = isHolidayUrl(url) ? Promise.resolve().then(fetchFeed) : withFetchSlot(userKey, fetchFeed)
  if (!events) return null
  // The TTL starts when the fetch finishes, so time spent queued can't
  // expire an entry that later requests should still be sharing.
  const entry = { expires: Infinity, events }
  cache.set(cacheKey, entry)
  void events.then(
    () => {
      entry.expires = Date.now() + Math.min(Math.max(refreshMs, CACHE_TTL_MS), MAX_CACHE_TTL_MS)
    },
    () => {},
  )
  // Failures aren't worth caching.
  events.catch(() => {
    if (cache.get(cacheKey) === entry) cache.delete(cacheKey)
  })
  if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!)
  return events
}
