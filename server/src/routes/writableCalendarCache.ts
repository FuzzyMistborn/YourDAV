import { createHash } from 'node:crypto'
import type { Calendar } from '@yourdav/shared'
import type { DavContext } from '../dav/context.js'

export const WRITABLE_CACHE_TTL_MS = 30_000

/**
 * Remembers which calendars an account could recently write to, so a run of
 * event writes (drag, resize, undo) doesn't rediscover every calendar and its
 * privileges each time.
 *
 * Only for gating event writes, where the CalDAV server still enforces its own
 * ACLs on the write itself. Never use it for ownership decisions (delete,
 * unsubscribe, share): a stale `isShared` there could destroy an owner's
 * calendar. A missing or read-only answer is never cached, so newly granted
 * access works at once.
 */
export function createWritableCalendarCache(now: () => number = Date.now) {
  const entries = new Map<string, { expires: number; calendars: Calendar[] }>()

  // Includes the password, so changed credentials never reuse an old answer.
  const keyFor = (dav: DavContext) =>
    createHash('sha256').update(JSON.stringify([dav.baseUrl, dav.username, dav.password])).digest('hex')

  return {
    async find(dav: DavContext, calendarId: string, discover: () => Promise<Calendar[]>): Promise<Calendar | undefined> {
      const key = keyFor(dav)
      const hit = entries.get(key)
      if (hit && hit.expires > now()) {
        const calendar = hit.calendars.find((c) => c.id === calendarId)
        if (calendar) return calendar
      }
      const calendars = await discover()
      for (const [k, entry] of entries) if (entry.expires <= now()) entries.delete(k)
      entries.set(key, { expires: now() + WRITABLE_CACHE_TTL_MS, calendars: calendars.filter((c) => !c.readOnly) })
      return calendars.find((c) => c.id === calendarId)
    },
    forget(dav: DavContext): void {
      entries.delete(keyFor(dav))
    },
  }
}

export type WritableCalendarCache = ReturnType<typeof createWritableCalendarCache>
