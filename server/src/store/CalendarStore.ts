import type {
  Calendar,
  CalendarObject,
  CreateCalendarInput,
  SyncResult,
  TimeRange,
  UnsubscribeResult,
  UpdateCalendarInput,
} from '@yourdav/shared'
import type { DavContext } from '../dav/context.js'
import type { DateFilter } from '../ical/eventTimes.js'

/** What narrows an indexed search. */
export interface SearchFilter {
  /** Only these calendars; all of them when absent. */
  calendarIds?: string[]
  dates?: DateFilter
}

export interface ObjectRef {
  calendarId: string
  uid: string
  href: string
  etag: string
}

export interface RawObject {
  ics: string
  etag: string
}

export interface RawObjectWithHref extends RawObject {
  href: string
}

/**
 * Called when the server answers a write without an ETag, which means it may
 * have rewritten what it was sent: with its copy, or null if that can't be read.
 */
export type OnRewrite = (stored: RawObject | null) => void

export interface CalendarStore {
  discoverCalendars(ctx: DavContext): Promise<Calendar[]>
  createCalendar(ctx: DavContext, input: CreateCalendarInput): Promise<Calendar>
  /** Renames/recolors a calendar via PROPPATCH (a recipient's change stays on their own mount). */
  updateCalendar(ctx: DavContext, calendarId: string, input: UpdateCalendarInput): Promise<Calendar>
  getEvents(ctx: DavContext, calendarId: string, range: TimeRange): Promise<CalendarObject[]>
  /**
   * Optional: full-history substring search backed by a real index.
   * Present only on stores that maintain one (SqliteCalendarStore) -- the
   * plain DAV store has no server-side text search, so the search route
   * falls back to its own bounded getEvents sweep when this is absent.
   * Returns one CalendarObject per matching stored object (one occurrence of
   * a recurring event, not every one); the caller sorts and caps.
   */
  searchEvents?(ctx: DavContext, query: string, timeZone: string, filter?: SearchFilter): Promise<CalendarObject[]>
  /**
   * Optional, for stores that cache: the next read of this calendar must go to
   * the server. Called after a write conflict proves the cached copy is stale.
   */
  invalidate?(ctx: DavContext, calendarId: string): void
  /** Every event object in the calendar, unexpanded and with no time range. */
  listRawObjects(ctx: DavContext, calendarId: string): Promise<RawObjectWithHref[]>
  getRawObject(ctx: DavContext, href: string): Promise<RawObject>
  /**
   * Batched form of getRawObject -- one CalDAV round trip for many hrefs,
   * instead of one per href. Exists for SqliteCalendarStore's sync path,
   * which needs raw ICS for every object syncCalendar() reports as
   * changed (SyncResult.changed only carries already-parsed
   * CalendarObjects, not raw ICS) without doing N logins for N objects.
   */
  getRawObjects(ctx: DavContext, hrefs: string[]): Promise<RawObjectWithHref[]>
  syncCalendar(ctx: DavContext, calendarId: string, syncToken?: string): Promise<SyncResult>
  createObject(ctx: DavContext, calendarId: string, ics: string, onRewrite?: OnRewrite): Promise<CalendarObject>
  updateObject(ctx: DavContext, obj: ObjectRef, ics: string, onRewrite?: OnRewrite): Promise<CalendarObject>
  deleteObject(ctx: DavContext, obj: ObjectRef): Promise<void>
  /** Owner-only: deletes the whole calendar collection, which also revokes it for every recipient it was shared with. */
  deleteCalendar(ctx: DavContext, calendarId: string): Promise<void>
  /** Recipient-only: removes a shared calendar from just the current user's own view, leaving the owner's calendar and any other recipients untouched. */
  unsubscribeCalendar(ctx: DavContext, calendarId: string): Promise<UnsubscribeResult>
}
