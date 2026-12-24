import type {
  Calendar,
  CalendarObject,
  CreateCalendarInput,
  SyncResult,
  TimeRange,
  UnsubscribeResult,
  UpdateCalendarInput,
} from '@yourdav/shared'
import type Database from 'better-sqlite3'
import type { DavContext } from '../dav/context.js'
import { computeObjectBounds } from '../ical/bounds.js'
import { type DateFilter, hasEnded, instantOf, onDates } from '../ical/eventTimes.js'
import { icsToCalendarObject } from '../ical/mapper.js'
import { expandCalendarObject } from '../ical/recurrence.js'
import { extractSearchText } from '../ical/searchText.js'
import type { CalendarStore, ObjectRef, RawObject, RawObjectWithHref, SearchFilter } from './CalendarStore.js'
import { deriveUserKey } from './sqlite/userKey.js'

interface CalendarRow {
  user_key: string
  calendar_id: string
  display_name: string
  color: string
  read_only: number
  supports_events: number
  supports_tasks: number
  is_shared: number
  ctag: string | null
  sync_token: string | null
  last_synced_at: number | null
}

const NEXT_OCCURRENCE_WINDOW_MS = 2 * 365 * 86400000
// Expansion drops occurrences that began before the range, so start early
// enough to catch one that is still going on.
const ONGOING_LOOKBACK_MS = 31 * 86400000

// Wide enough to hold any real series.
const ALL_TIME = { start: '0001-01-01T00:00:00.000Z', end: '2200-01-01T00:00:00.000Z' }

/**
 * The occurrence to show for a search hit on a series: the first matching one
 * under way or to come, else the latest past one. It must be a real occurrence
 * if the series has any, even when none matches: a result without a
 * recurrenceId is edited and deleted as the whole series, unasked.
 *
 * With `dates`, only a matching occurrence on those dates will do, and null
 * says there is none.
 */
function searchOccurrence(
  row: { calendar_id: string; href: string; etag: string; ics: string },
  needle: string,
  zone: string,
  dates?: DateFilter,
): CalendarObject | null | undefined {
  const now = Date.now()
  const expand = (range: TimeRange): CalendarObject[] =>
    expandCalendarObject(row.ics, row.calendar_id, row.href, row.etag, range)
  const byStart = (a: CalendarObject, b: CalendarObject): number => instantOf(a.start, zone) - instantOf(b.start, zone)
  const matches = (e: CalendarObject): boolean =>
    [e.summary, e.description, e.location].some((text) => text?.toLowerCase().includes(needle))
  const upcoming = (list: CalendarObject[]): CalendarObject | undefined =>
    list.filter((e) => !hasEnded(e, now, zone)).sort(byStart)[0]

  if (dates) {
    const first = dates.from ? Date.parse(dates.from) - ONGOING_LOOKBACK_MS : Date.parse(ALL_TIME.start)
    const last = dates.to ? Date.parse(dates.to) + 2 * 86400000 : Date.parse(ALL_TIME.end)
    const between = (start: number, end: number): CalendarObject[] =>
      expand({ start: new Date(start).toISOString(), end: new Date(end).toISOString() })
    // As below, a long dense series outruns the expansion cap, so the years up
    // to today (or `to`, if earlier) are expanded on their own too.
    const recent = Math.max(first, Math.min(last, now) - NEXT_OCCURRENCE_WINDOW_MS)
    const found = [...between(first, last), ...between(recent, Math.min(last, now + NEXT_OCCURRENCE_WINDOW_MS))]
      .filter((e) => onDates(e, dates, zone) && matches(e))
      .sort(byStart)
    return upcoming(found) ?? found.at(-1) ?? null
  }

  const near = expand({
    start: new Date(now - ONGOING_LOOKBACK_MS).toISOString(),
    end: new Date(now + NEXT_OCCURRENCE_WINDOW_MS).toISOString(),
  })
  const soon = upcoming(near.filter(matches))
  if (soon) return soon

  // Expansion stops after a few thousand occurrences, counted from the start of
  // the range, so `near` is what covers the recent ones of a long dense series.
  const all = [...expand(ALL_TIME), ...near].sort(byStart)
  const matching = all.filter(matches)
  const candidates = matching.length > 0 ? matching : all
  return upcoming(candidates) ?? candidates.at(-1)
}

interface ObjectRow {
  uid: string
  href: string
  etag: string
  ics: string
}

/**
 * Read-cache decorator over another CalendarStore (in practice always
 * DavCalendarStore). Reads are served from SQLite, refreshed via a
 * TTL-gated sync against the wrapped store; writes are always write-through
 * to the wrapped store first, then reflected into the cache -- this is a
 * read cache only, never a pending-write queue. See AGENTS.md for the
 * design rationale (the SQLite scoping plan this implements).
 */
export class SqliteCalendarStore implements CalendarStore {
  constructor(
    private readonly db: Database.Database,
    private readonly dav: CalendarStore,
    private readonly ttlMs: number,
  ) {}

  private ensureUser(userKey: string, ctx: DavContext): void {
    this.db
      .prepare(
        `INSERT INTO users (user_key, base_url, username, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_key) DO NOTHING`,
      )
      .run(userKey, ctx.baseUrl, ctx.username, Date.now())
  }

  async discoverCalendars(ctx: DavContext): Promise<Calendar[]> {
    const userKey = deriveUserKey(ctx)
    this.ensureUser(userKey, ctx)

    // The calendar *list* is always fetched live -- it's one cheap PROPFIND,
    // unlike event data, and caching it risks silently hiding a
    // newly-added or removed calendar. Only the (expensive) event data
    // below is actually TTL-cached. sync_token/last_synced_at are
    // preserved across re-discovery so an existing calendar's cached
    // objects aren't invalidated just because its metadata was re-fetched.
    const calendars = await this.dav.discoverCalendars(ctx)

    const upsert = this.db.prepare(`
      INSERT INTO calendars (user_key, calendar_id, display_name, color, read_only, supports_events, supports_tasks, is_shared, ctag)
      VALUES (@userKey, @calendarId, @displayName, @color, @readOnly, @supportsEvents, @supportsTasks, @isShared, @ctag)
      ON CONFLICT(user_key, calendar_id) DO UPDATE SET
        display_name = excluded.display_name,
        color = excluded.color,
        read_only = excluded.read_only,
        supports_events = excluded.supports_events,
        supports_tasks = excluded.supports_tasks,
        is_shared = excluded.is_shared,
        ctag = excluded.ctag
    `)
    const deleteAllCalendars = this.db.prepare('DELETE FROM calendars WHERE user_key = ?')
    const deleteStaleCalendars =
      calendars.length > 0
        ? this.db.prepare(
            `DELETE FROM calendars WHERE user_key = ? AND calendar_id NOT IN (${calendars.map(() => '?').join(',')})`,
          )
        : null
    const upsertAll = this.db.transaction((cals: Calendar[]) => {
      for (const cal of cals) {
        upsert.run({
          userKey,
          calendarId: cal.id,
          displayName: cal.displayName,
          color: cal.color,
          readOnly: cal.readOnly ? 1 : 0,
          supportsEvents: cal.supportsEvents ? 1 : 0,
          supportsTasks: cal.supportsTasks ? 1 : 0,
          isShared: cal.isShared ? 1 : 0,
          ctag: cal.ctag,
        })
      }
      // Discovery is the live source of truth for which calendars exist --
      // a calendar_id no longer present (deleted, unsubscribed, or a share
      // that was revoked) must have its cached row (and, via the FK's ON
      // DELETE CASCADE, its cached objects) removed here, or stale events
      // from a calendar the user can no longer see stay servable forever.
      // (SQLite's `NOT IN ()` with an empty list matches nothing, not
      // everything, so the empty-result case needs its own query.)
      if (cals.length === 0) {
        deleteAllCalendars.run(userKey)
      } else {
        deleteStaleCalendars?.run(userKey, ...cals.map((c) => c.id))
      }
    })
    upsertAll(calendars)

    return calendars
  }

  async createCalendar(ctx: DavContext, input: CreateCalendarInput): Promise<Calendar> {
    const created = await this.dav.createCalendar(ctx, input)
    const userKey = deriveUserKey(ctx)
    this.ensureUser(userKey, ctx)
    this.db
      .prepare(
        `INSERT INTO calendars (user_key, calendar_id, display_name, color, read_only, supports_events, supports_tasks, is_shared, ctag)
         VALUES (@userKey, @calendarId, @displayName, @color, @readOnly, @supportsEvents, @supportsTasks, @isShared, @ctag)
         ON CONFLICT(user_key, calendar_id) DO UPDATE SET
           display_name = excluded.display_name,
           color = excluded.color,
           read_only = excluded.read_only,
           supports_events = excluded.supports_events,
           supports_tasks = excluded.supports_tasks,
           is_shared = excluded.is_shared,
           ctag = excluded.ctag`,
      )
      .run({
        userKey,
        calendarId: created.id,
        displayName: created.displayName,
        color: created.color,
        readOnly: created.readOnly ? 1 : 0,
        supportsEvents: created.supportsEvents ? 1 : 0,
        supportsTasks: created.supportsTasks ? 1 : 0,
        isShared: created.isShared ? 1 : 0,
        ctag: created.ctag,
      })
    return created
  }

  async updateCalendar(ctx: DavContext, calendarId: string, input: UpdateCalendarInput): Promise<Calendar> {
    const updated = await this.dav.updateCalendar(ctx, calendarId, input)
    const userKey = deriveUserKey(ctx)
    this.db
      .prepare(
        `UPDATE calendars SET display_name = ?, color = ? WHERE user_key = ? AND calendar_id = ?`,
      )
      .run(updated.displayName, updated.color, userKey, calendarId)
    return updated
  }

  invalidate(ctx: DavContext, calendarId: string): void {
    this.db
      .prepare('UPDATE calendars SET last_synced_at = 0 WHERE user_key = ? AND calendar_id = ?')
      .run(deriveUserKey(ctx), calendarId)
  }

  /** TTL-gated sync-if-stale. Bounds cache staleness to at most `ttlMs`. */
  private async ensureFresh(ctx: DavContext, calendarId: string): Promise<void> {
    const userKey = deriveUserKey(ctx)
    const row = this.db
      .prepare<[string, string], CalendarRow>(
        'SELECT * FROM calendars WHERE user_key = ? AND calendar_id = ?',
      )
      .get(userKey, calendarId)

    if (!row) {
      throw new Error(`Unknown calendar ${calendarId} -- discoverCalendars must run first`)
    }

    const isFirstSync = row.sync_token === null
    const isStale = !isFirstSync && Date.now() - (row.last_synced_at ?? 0) > this.ttlMs
    if (!isFirstSync && !isStale) return

    const result: SyncResult = await this.dav.syncCalendar(ctx, calendarId, row.sync_token ?? undefined)

    // SyncResult.changed carries already-parsed CalendarObjects, not raw
    // ICS -- fetch it for exactly the changed hrefs in one batched
    // multiget (getRawObjects), not one getRawObject call per object
    // (which would mean one full CalDAV login per object during a sync).
    const rawByHref = new Map(
      (await this.dav.getRawObjects(ctx, result.changed.map((obj) => obj.href))).map((raw) => [raw.href, raw]),
    )

    const upsertObject = this.db.prepare(`
      INSERT INTO objects (user_key, calendar_id, uid, href, etag, ics, updated_at, start_ts, end_ts, search_text)
      VALUES (@userKey, @calendarId, @uid, @href, @etag, @ics, @updatedAt, @startTs, @endTs, @searchText)
      ON CONFLICT(user_key, calendar_id, uid) DO UPDATE SET
        href = excluded.href,
        etag = excluded.etag,
        ics = excluded.ics,
        updated_at = excluded.updated_at,
        start_ts = excluded.start_ts,
        end_ts = excluded.end_ts,
        search_text = excluded.search_text
    `)
    const deleteObject = this.db.prepare(
      'DELETE FROM objects WHERE user_key = ? AND calendar_id = ? AND href = ?',
    )
    const setSyncState = this.db.prepare(
      'UPDATE calendars SET sync_token = ?, last_synced_at = ? WHERE user_key = ? AND calendar_id = ?',
    )

    const applyAll = this.db.transaction(() => {
      const now = Date.now()
      for (const obj of result.changed) {
        const raw = rawByHref.get(obj.href)
        if (!raw) continue // object vanished between sync-report and multiget; next sync will reconcile
        const bounds = computeObjectBounds(raw.ics)
        upsertObject.run({
          userKey,
          calendarId,
          uid: obj.uid,
          href: obj.href,
          etag: raw.etag,
          ics: raw.ics,
          updatedAt: now,
          startTs: bounds?.startTs ?? null,
          endTs: bounds?.endTs ?? null,
          searchText: extractSearchText(raw.ics),
        })
      }
      for (const href of result.deletedHrefs) {
        deleteObject.run(userKey, calendarId, href)
      }
      setSyncState.run(result.syncToken, now, userKey, calendarId)
    })
    applyAll()
  }

  async getEvents(ctx: DavContext, calendarId: string, range: TimeRange): Promise<CalendarObject[]> {
    await this.ensureFresh(ctx, calendarId)

    const userKey = deriveUserKey(ctx)
    const rangeStartTs = new Date(range.start).getTime()
    const rangeEndTs = new Date(range.end).getTime()
    // Coarse prefilter on the precomputed bounds -- NULL start_ts/end_ts
    // (unparseable ICS, or an open-ended recurrence with no known upper
    // bound) always matches so those rows fall through to the precise
    // per-occurrence filtering expandCalendarObject already does below.
    const rows = this.db
      .prepare<[string, string, number, number], ObjectRow>(
        `SELECT uid, href, etag, ics FROM objects
         WHERE user_key = ? AND calendar_id = ?
           AND (start_ts IS NULL OR start_ts <= ?)
           AND (end_ts IS NULL OR end_ts >= ?)`,
      )
      .all(userKey, calendarId, rangeEndTs, rangeStartTs)

    const results: CalendarObject[] = []
    for (const row of rows) {
      try {
        results.push(...expandCalendarObject(row.ics, calendarId, row.href, row.etag, range))
      } catch {
        continue
      }
    }
    return results
  }

  /**
   * Full-history substring search over the cached objects. Freshens every
   * calendar first (a cold cache pays one sync per calendar here; every
   * later search is a single indexed-free column scan), then substring-
   * matches the lowercased `search_text` blob. Returns one result per stored
   * object, so a weekly meeting is one result, not 200: see searchOccurrence.
   * The route sorts and caps.
   */
  async searchEvents(
    ctx: DavContext,
    query: string,
    timeZone = 'utc',
    filter: SearchFilter = {},
  ): Promise<CalendarObject[]> {
    const needle = query.trim().toLowerCase()
    if (!needle) return []

    const wanted = filter.calendarIds && new Set(filter.calendarIds)
    const calendars = (await this.discoverCalendars(ctx)).filter((c) => !wanted || wanted.has(c.id))
    await Promise.all(calendars.map((cal) => this.ensureFresh(ctx, cal.id)))

    const userKey = deriveUserKey(ctx)
    const rows = this.db
      .prepare<[string, string], { calendar_id: string; href: string; etag: string; ics: string }>(
        `SELECT calendar_id, href, etag, ics FROM objects
         WHERE user_key = ? AND search_text IS NOT NULL AND instr(search_text, ?) > 0`,
      )
      .all(userKey, needle)

    const { dates } = filter
    const results: CalendarObject[] = []
    for (const row of rows) {
      if (wanted && !wanted.has(row.calendar_id)) continue
      try {
        const master = icsToCalendarObject(row.ics, row.calendar_id, row.href, row.etag)
        const occurrence = master.isRecurring ? searchOccurrence(row, needle, timeZone, dates) : undefined
        if (occurrence === null || (!occurrence && dates && !onDates(master, dates, timeZone))) continue
        // A series with every occurrence excluded has only its master.
        results.push(occurrence ?? master)
      } catch {
        continue
      }
    }
    return results
  }

  // Not from the cache: duplicate detection must see what is there now.
  listRawObjects(ctx: DavContext, calendarId: string): Promise<RawObjectWithHref[]> {
    return this.dav.listRawObjects(ctx, calendarId)
  }

  async getRawObject(ctx: DavContext, href: string): Promise<RawObject> {
    const userKey = deriveUserKey(ctx)
    const row = this.db
      .prepare<[string, string], { ics: string; etag: string }>(
        'SELECT ics, etag FROM objects WHERE user_key = ? AND href = ?',
      )
      .get(userKey, href)
    if (row) return row
    // Not cached yet (e.g. TTL window hasn't synced this calendar) -- fall
    // back to the live store rather than erroring.
    return this.dav.getRawObject(ctx, href)
  }

  getRawObjects(ctx: DavContext, hrefs: string[]): Promise<RawObjectWithHref[]> {
    // Not itself cached -- only ever called internally (by ensureFresh, via
    // this.dav directly) or as a pass-through if something external calls
    // it on the composed store.
    return this.dav.getRawObjects(ctx, hrefs)
  }

  syncCalendar(ctx: DavContext, calendarId: string, syncToken?: string): Promise<SyncResult> {
    // No route calls this today; pass through untouched rather than adding
    // cache-write logic with no caller to exercise it.
    return this.dav.syncCalendar(ctx, calendarId, syncToken)
  }

  async createObject(ctx: DavContext, calendarId: string, ics: string): Promise<CalendarObject> {
    let stored: RawObject | null | undefined
    const created = await this.dav.createObject(ctx, calendarId, ics, (raw) => (stored = raw))
    this.reflectWrite(ctx, { calendarId, uid: created.uid, href: created.href, etag: created.etag }, ics, stored)
    return created
  }

  async updateObject(ctx: DavContext, obj: ObjectRef, ics: string): Promise<CalendarObject> {
    let stored: RawObject | null | undefined
    const updated = await this.dav.updateObject(ctx, obj, ics, (raw) => (stored = raw))
    this.reflectWrite(ctx, { ...obj, etag: updated.etag }, ics, stored)
    return updated
  }

  async deleteObject(ctx: DavContext, obj: ObjectRef): Promise<void> {
    await this.dav.deleteObject(ctx, obj)
    this.db
      .prepare('DELETE FROM objects WHERE user_key = ? AND calendar_id = ? AND uid = ?')
      .run(deriveUserKey(ctx), obj.calendarId, obj.uid)
  }

  async deleteCalendar(ctx: DavContext, calendarId: string): Promise<void> {
    await this.dav.deleteCalendar(ctx, calendarId)
    this.purgeCalendarRows(deriveUserKey(ctx), calendarId)
  }

  async unsubscribeCalendar(ctx: DavContext, calendarId: string): Promise<UnsubscribeResult> {
    const result = await this.dav.unsubscribeCalendar(ctx, calendarId)
    this.purgeCalendarRows(deriveUserKey(ctx), calendarId)
    return result
  }

  private purgeCalendarRows(userKey: string, calendarId: string): void {
    this.db.prepare('DELETE FROM objects WHERE user_key = ? AND calendar_id = ?').run(userKey, calendarId)
    this.db.prepare('DELETE FROM calendars WHERE user_key = ? AND calendar_id = ?').run(userKey, calendarId)
  }

  /**
   * Caches what a write left on the server. `stored` is set when the server
   * may have rewritten `sent` (see OnRewrite): its copy is cached instead, or
   * nothing if that couldn't be read, so the next read fetches it.
   */
  private reflectWrite(ctx: DavContext, obj: ObjectRef, sent: string, stored: RawObject | null | undefined): void {
    const userKey = deriveUserKey(ctx)
    if (stored === null) {
      this.db
        .prepare('DELETE FROM objects WHERE user_key = ? AND calendar_id = ? AND uid = ?')
        .run(userKey, obj.calendarId, obj.uid)
      this.invalidate(ctx, obj.calendarId)
      return
    }
    const { etag, ics } = stored ?? { etag: obj.etag, ics: sent }
    this.upsertObjectRow(userKey, obj.calendarId, obj.uid, obj.href, etag, ics)
  }

  private upsertObjectRow(
    userKey: string,
    calendarId: string,
    uid: string,
    href: string,
    etag: string,
    ics: string,
  ): void {
    const known = this.db
      .prepare('SELECT 1 FROM calendars WHERE user_key = ? AND calendar_id = ?')
      .get(userKey, calendarId)
    if (!known) return
    const bounds = computeObjectBounds(ics)
    this.db
      .prepare(
        `INSERT INTO objects (user_key, calendar_id, uid, href, etag, ics, updated_at, start_ts, end_ts, search_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_key, calendar_id, uid) DO UPDATE SET
           href = excluded.href, etag = excluded.etag, ics = excluded.ics, updated_at = excluded.updated_at,
           start_ts = excluded.start_ts, end_ts = excluded.end_ts, search_text = excluded.search_text`,
      )
      .run(
        userKey,
        calendarId,
        uid,
        href,
        etag,
        ics,
        Date.now(),
        bounds?.startTs ?? null,
        bounds?.endTs ?? null,
        extractSearchText(ics),
      )
  }
}
