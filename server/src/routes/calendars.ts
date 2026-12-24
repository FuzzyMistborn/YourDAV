import { createHash } from 'node:crypto'
import type {
  CreateCalendarInput,
  CreateEventInput,
  DeleteEventInput,
  EditScope,
  ShareCalendarInput,
  UpdateCalendarInput,
  UpdateEventInput,
} from '@yourdav/shared'
import type {
  Calendar,
  CalendarImportResult,
  CalendarObject,
  EventShift,
  ImportPreview,
  ImportPreviewEvent,
} from '@yourdav/shared'
import type { FastifyInstance, FastifyReply } from 'fastify'
import ICAL from 'ical.js'
import { DavAuthError } from '../dav/auth.js'
import { assertHrefSameHost } from '../dav/hostAllowlist.js'
import { shareCalendar, ShareFailedError } from '../dav/sharing.js'
import type { DavContext } from '../dav/context.js'
import * as editScope from '../ical/editScope.js'
import { mergeIcsObjects } from '../ical/exportIcs.js'
import { eventIdentity, findDuplicates, storedUid, withUid } from '../ical/importDuplicates.js'
import { splitImportIcsCapped, type ImportGroup } from '../ical/importIcs.js'
import { DAV_WRITE_CONCURRENCY, mapConcurrent } from '../concurrency.js'
import { config } from '../config.js'
import { calendarObjectToIcs, icsToCalendarObject } from '../ical/mapper.js'
import { eventFieldsError, isString, timeRangeError } from '../ical/validate.js'
import { decodeUrlId } from '../store/idCodec.js'
import { EtagConflictError, ForbiddenError, WriteRefusedError } from '../store/errors.js'
import type { RawObject } from '../store/CalendarStore.js'
import { store } from '../store/index.js'
import { requireSession } from './requireSession.js'
import { createWritableCalendarCache, type WritableCalendarCache } from './writableCalendarCache.js'

function isDateString(value: unknown): boolean {
  return isString(value) && !Number.isNaN(new Date(value).getTime())
}

function shiftFromBody(raw: unknown): EventShift | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { days, milliseconds } = raw as Record<string, unknown>
  if (!Number.isInteger(days) || typeof milliseconds !== 'number' || !Number.isFinite(milliseconds)) return undefined
  return { days: days as number, milliseconds }
}

function isEditScope(scope: unknown): scope is EditScope {
  return scope === 'this' || scope === 'thisAndFuture' || scope === 'all'
}

/**
 * Server-side gate for write routes: looks up the calendar via
 * discoverCalendars (which does real current-user-privilege-set discovery,
 * remembered briefly -- see writableCalendarCache.ts) and 403s if it's read-only. Hiding the edit UI client-side
 * isn't sufficient on its own -- same principle as the ownership checks
 * added for delete/unsubscribe/PATCH. Returns null (having already sent a
 * reply) when the write should be rejected.
 */
async function requireWritableCalendar(
  cache: WritableCalendarCache,
  dav: DavContext,
  calendarId: string,
  reply: FastifyReply,
): Promise<Calendar | null> {
  const calendar = await cache.find(dav, calendarId, () => store.discoverCalendars(dav))
  if (!calendar) {
    reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
    return null
  }
  if (calendar.readOnly) {
    reply.code(403).send({ error: 'forbidden', message: 'This calendar is read-only' })
    return null
  }
  return calendar
}

/**
 * Server-side gate against cross-calendar event mutation: a request can
 * carry a writable calendarId paired with a client-supplied href/uid for a
 * *different* calendar (e.g. one the caller can't otherwise write to). This
 * fetches the raw object and verifies both that its href actually lives
 * under this calendar's own collection URL and that its UID matches the
 * one in the route -- not just that the href resolves to *some* object the
 * caller's DAV credentials can read. 403s (having already sent a reply)
 * when either check fails.
 */
async function loadOwnedRawObject(
  dav: DavContext,
  calendar: Calendar,
  href: string,
  uid: string,
  reply: FastifyReply,
): Promise<RawObject | null> {
  const calendarUrl = decodeUrlId(calendar.id)
  assertHrefSameHost(dav.baseUrl, href)
  // Normalize the collection path to a trailing slash so the prefix test
  // is a real segment-boundary check: without it, a collection URL served
  // without a trailing slash would let `/calendars/foo` prefix-match
  // `/calendars/foobar/...`. Defense-in-depth -- the DAV server enforces
  // real permissions underneath.
  const rawCalPath = new URL(calendarUrl).pathname
  const calPath = rawCalPath.endsWith('/') ? rawCalPath : `${rawCalPath}/`
  const hrefPath = new URL(href, calendarUrl).pathname
  if (!hrefPath.startsWith(calPath)) {
    reply.code(403).send({ error: 'forbidden', message: 'Event does not belong to this calendar' })
    return null
  }

  const raw = await store.getRawObject(dav, href)
  const comp = new ICAL.Component(ICAL.parse(raw.ics))
  const vevent = comp.getFirstSubcomponent('vevent')
  const rawUid = vevent?.getFirstPropertyValue('uid') as string | null
  if (rawUid !== uid) {
    reply.code(403).send({ error: 'forbidden', message: 'Event does not belong to this calendar' })
    return null
  }
  return raw
}

/** Whether an error proves the server did not apply the write. */
function wasRefused(err: unknown): boolean {
  return err instanceof EtagConflictError || err instanceof ForbiddenError || err instanceof WriteRefusedError
}

/**
 * Creates a new object, then runs the write to the original that goes with it.
 * The new object comes first so a failure can never lose events. It is removed
 * again only when the second write was definitely refused: after a lost reply
 * or a server error the write may have happened, and the new object may then be
 * the only copy of those events. A duplicate is the recoverable outcome.
 */
async function createThen<T>(
  dav: DavContext,
  calendarId: string,
  ics: string,
  then: () => Promise<T>,
): Promise<{ created: CalendarObject; result: T }> {
  const created = await store.createObject(dav, calendarId, ics)
  try {
    return { created, result: await then() }
  } catch (err) {
    if (wasRefused(err)) {
      await store
        .deleteObject(dav, { calendarId, uid: created.uid, href: created.href, etag: created.etag })
        // The original error is the one worth reporting.
        .catch(() => undefined)
    } else {
      // Unknown outcome: make the client's reload read both calendars afresh.
      store.invalidate?.(dav, calendarId)
    }
    throw err
  }
}

const IMPORT_BODY_LIMIT = 25 * 1024 * 1024

/** The events of an uploaded file, or null (having already replied) if there are none to read. */
function readImportFile(ics: unknown, reply: FastifyReply): { groups: ImportGroup[]; skipped: number } | null {
  if (!isString(ics) || !ics) {
    reply.code(400).send({ error: 'bad_request', message: 'ics is required' })
    return null
  }
  let file: { groups: ImportGroup[]; skipped: number }
  try {
    file = splitImportIcsCapped(ics)
  } catch {
    reply.code(400).send({ error: 'bad_request', message: 'Could not parse ICS file' })
    return null
  }
  if (file.groups.length === 0) {
    reply.code(400).send({ error: 'bad_request', message: 'No events found in file' })
    return null
  }
  return file
}

function previewEvent(group: ImportGroup): Omit<ImportPreviewEvent, 'index' | 'duplicate'> {
  try {
    const { summary, start, allDay, isRecurring } = icsToCalendarObject(group.ics, '', '', '')
    return { summary, start, allDay, isRecurring }
  } catch {
    // Listed anyway: the server may still accept what can't be summarised.
    return { summary: '', start: '', allDay: false, isRecurring: false }
  }
}

// Wide-enough default range for a "whole calendar" export when no
// start/end is given -- broad but bounded, rather than an unbounded query
// some CalDAV servers may not handle well.
const EXPORT_DEFAULT_START = '1970-01-01T00:00:00.000Z'
const EXPORT_DEFAULT_END = '2100-01-01T00:00:00.000Z'

/** Strips characters that would break out of a Content-Disposition filename. */
function sanitizeFilename(name: string): string {
  return name.replace(/[\r\n"]/g, '').slice(0, 100) || 'export'
}

export async function calendarRoutes(app: FastifyInstance): Promise<void> {
  const writable = createWritableCalendarCache()

  // Event writes trust a recently cached "writable". When one fails, the
  // calendar may have been deleted or unshared since: say so, not "500".
  // Other writes (rename, unsubscribe...) work on read-only calendars, so
  // their errors are left alone.
  app.setErrorHandler(async (err, req, reply) => {
    const id = (req.params as { id?: string } | undefined)?.id
    const eventWrite = req.method !== 'GET' && /\/:id\/(events|import)\b/.test(req.routeOptions.url ?? '')
    const dav = id && eventWrite ? req.session.get('dav') : undefined
    if (dav && !(err instanceof DavAuthError)) {
      writable.forget(dav)
      const calendars = await store.discoverCalendars(dav).catch(() => undefined)
      const calendar = calendars?.find((c) => c.id === id)
      if (calendars && !calendar) return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
      if (calendar?.readOnly) {
        return reply.code(403).send({ error: 'forbidden', message: 'This calendar is read-only' })
      }
    }
    throw err
  })
  app.get('/', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    const calendars = await store.discoverCalendars(dav)
    return reply.send(calendars)
  })

  app.post<{ Body: CreateCalendarInput }>('/', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    if (!isString(req.body?.displayName) || !req.body.displayName.trim()) {
      return reply.code(400).send({ error: 'bad_request', message: 'displayName is required' })
    }
    if (req.body.color !== undefined && !isString(req.body.color)) {
      return reply.code(400).send({ error: 'bad_request', message: 'color must be a string' })
    }

    const created = await store.createCalendar(dav, req.body)
    return reply.code(201).send(created)
  })

  app.post<{ Params: { id: string }; Body: ShareCalendarInput }>('/:id/share', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    if (!isString(req.body?.recipient) || !req.body.recipient.trim() || (req.body.permission !== 'read' && req.body.permission !== 'readwrite')) {
      return reply
        .code(400)
        .send({ error: 'bad_request', message: 'recipient and a valid permission are required' })
    }

    const calendars = await store.discoverCalendars(dav)
    const calendar = calendars.find((c) => c.id === req.params.id)
    if (!calendar) {
      return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
    }
    if (calendar.isShared) {
      return reply.code(403).send({ error: 'forbidden', message: 'Only the calendar owner can manage its shares' })
    }

    const calendarUrl = decodeUrlId(req.params.id)
    assertHrefSameHost(dav.baseUrl, calendarUrl)

    try {
      const result = await shareCalendar(dav, calendarUrl, req.body)
      return reply.send(result)
    } catch (err) {
      if (err instanceof ShareFailedError) {
        return reply.code(422).send({ error: 'share_failed', message: err.message })
      }
      throw err
    }
  })

  app.patch<{ Params: { id: string }; Body: UpdateCalendarInput }>('/:id', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    const { displayName, color } = req.body ?? {}
    if (displayName !== undefined && (!isString(displayName) || !displayName.trim())) {
      return reply.code(400).send({ error: 'bad_request', message: 'displayName cannot be empty' })
    }
    if (color !== undefined && !isString(color)) {
      return reply.code(400).send({ error: 'bad_request', message: 'color must be a string' })
    }

    const calendars = await store.discoverCalendars(dav)
    const calendar = calendars.find((c) => c.id === req.params.id)
    if (!calendar) {
      return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
    }
    // A recipient may rename or recolor a shared calendar for themselves:
    // both Radicale and Baikal keep displayname and calendar-color private to
    // the recipient's own mount (verified: the owner's values are untouched).
    try {
      const updated = await store.updateCalendar(dav, req.params.id, req.body ?? {})
      return reply.send(updated)
    } catch (err) {
      if (err instanceof ShareFailedError) {
        return reply.code(422).send({ error: 'update_failed', message: err.message })
      }
      throw err
    }
  })

  app.delete<{ Params: { id: string } }>('/:id', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    // Server-side ownership check: DELETE issues a raw DAV DELETE against
    // the underlying collection, which for a Radicale-mounted share
    // deletes the *owner's* real calendar, not just this user's view of
    // it. Without this, any authenticated user could delete a calendar
    // shared to them (or, via unsubscribe below, one they don't even have
    // a share record for) -- the UI only hides the button, it doesn't
    // stop the request.
    const calendars = await store.discoverCalendars(dav)
    const calendar = calendars.find((c) => c.id === req.params.id)
    if (!calendar) {
      return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
    }
    if (calendar.isShared) {
      return reply
        .code(403)
        .send({ error: 'forbidden', message: 'Only the owner can delete this calendar; use unsubscribe instead' })
    }

    try {
      await store.deleteCalendar(dav, req.params.id)
      writable.forget(dav)
      return reply.code(204).send()
    } catch (err) {
      if (err instanceof ShareFailedError) {
        return reply.code(422).send({ error: 'delete_failed', message: err.message })
      }
      throw err
    }
  })

  app.post<{ Params: { id: string } }>('/:id/unsubscribe', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return

    // Mirror image of the delete check above: unsubscribeCalendar()'s
    // fallback path issues a plain DAV DELETE for any calendar it can't
    // positively confirm is a Radicale share, so calling this on a
    // normal owned calendar would delete it outright. Require the
    // calendar to actually be shared-to-this-user first.
    const calendars = await store.discoverCalendars(dav)
    const calendar = calendars.find((c) => c.id === req.params.id)
    if (!calendar) {
      return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
    }
    if (!calendar.isShared) {
      return reply
        .code(403)
        .send({ error: 'forbidden', message: 'Only calendars shared with you can be unsubscribed from' })
    }

    try {
      const result = await store.unsubscribeCalendar(dav, req.params.id)
      writable.forget(dav)
      return reply.send(result)
    } catch (err) {
      if (err instanceof ShareFailedError) {
        return reply.code(422).send({ error: 'unsubscribe_failed', message: err.message })
      }
      throw err
    }
  })

  app.get<{ Params: { id: string }; Querystring: { start?: string; end?: string } }>(
    '/:id/events',
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return

      const { start, end } = req.query
      const rangeError = timeRangeError(start, end)
      if (rangeError) {
        return reply.code(400).send({ error: 'bad_request', message: rangeError })
      }

      const events = await store.getEvents(dav, req.params.id, { start: start as string, end: end as string })
      return reply.send(events)
    },
  )

  app.get<{ Params: { id: string }; Querystring: { start?: string; end?: string } }>(
    '/:id/export',
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return

      const start = req.query.start ?? EXPORT_DEFAULT_START
      const end = req.query.end ?? EXPORT_DEFAULT_END
      const rangeError = timeRangeError(start, end)
      if (rangeError) {
        return reply.code(400).send({ error: 'bad_request', message: rangeError })
      }

      // getEvents returns one expanded CalendarObject per *occurrence* --
      // dedupe by href (all occurrences of a recurring series share the
      // master object's href) before fetching raw ICS, so a recurring
      // series isn't fetched/merged once per occurrence.
      const events = await store.getEvents(dav, req.params.id, { start, end })
      const hrefs = [...new Set(events.map((e) => e.href))]
      const raw = await store.getRawObjects(dav, hrefs)
      const calendar = (await store.discoverCalendars(dav)).find((c) => c.id === req.params.id)
      const name = calendar?.displayName ?? 'calendar'
      const ics = mergeIcsObjects(
        raw.map((r) => r.ics),
        calendar && {
          // Stable for this calendar across exports.
          uid: createHash('sha256').update(`${dav.baseUrl}\n${dav.username}\n${calendar.id}`).digest('hex').slice(0, 32),
          name,
          color: calendar.color,
        },
      )

      reply
        .header('Content-Type', 'text/calendar; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${sanitizeFilename(name)}.ics"`)
        .send(ics)
    },
  )

  app.post<{ Params: { id: string }; Body: CreateEventInput }>('/:id/events', async (req, reply) => {
    const dav = requireSession(req, reply)
    if (!dav) return
    if (!(await requireWritableCalendar(writable, dav, req.params.id, reply))) return

    const fieldsError = eventFieldsError(req.body)
    if (fieldsError) {
      return reply.code(400).send({ error: 'bad_request', message: fieldsError })
    }

    const uid = crypto.randomUUID()
    const ics = calendarObjectToIcs(uid, req.body)
    const created = await store.createObject(dav, req.params.id, ics)
    return reply.code(201).send(created)
  })

  // Re-create a CalDAV object from a full ICS blob, preserving the UID (and
  // RRULE, EXDATEs, per-occurrence overrides) it carries. Backs the "Undo"
  // on an event deletion: the client snapshots the raw ICS via the export
  // route before deleting, then POSTs it back here. A fresh href/filename is
  // fine -- same as the plain create path. The client is responsible for
  // removing any object that still holds this UID (a 'this'/'thisAndFuture'
  // delete only modifies the object in place) before calling this.
  app.post<{ Params: { id: string; uid: string }; Body: { ics: string } }>(
    '/:id/events/:uid/restore',
    { bodyLimit: 5 * 1024 * 1024 },
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return
      if (!(await requireWritableCalendar(writable, dav, req.params.id, reply))) return

      if (!req.body?.ics || typeof req.body.ics !== 'string') {
        return reply.code(400).send({ error: 'bad_request', message: 'ics is required' })
      }
      try {
        new ICAL.Component(ICAL.parse(req.body.ics))
      } catch {
        return reply.code(400).send({ error: 'bad_request', message: 'Could not parse ICS' })
      }

      const created = await store.createObject(dav, req.params.id, req.body.ics)
      return reply.code(201).send(created)
    },
  )

  // What an import would do, without doing it. No calendarId means a new
  // calendar, where only repeats within the file are duplicates.
  app.post<{ Body: { ics: string; calendarId?: string } }>(
    '/import/preview',
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return
      const calendarId = req.body?.calendarId
      if (calendarId !== undefined) {
        const calendars = await store.discoverCalendars(dav)
        if (!calendars.some((c) => c.id === calendarId)) {
          return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
        }
      }
      const file = readImportFile(req.body?.ics, reply)
      if (!file) return

      const existing = calendarId ? await store.listRawObjects(dav, calendarId) : []
      const duplicates = findDuplicates(file.groups, existing.map((o) => o.ics))
      const preview: ImportPreview = {
        events: file.groups.map((group, index) => ({ index, ...previewEvent(group), duplicate: duplicates[index]! })),
        skipped: file.skipped,
      }
      return reply.send(preview)
    },
  )

  // ICS exports of a few thousand events run well past Fastify's default
  // 1MB body limit; without this a large but legitimate import 413s before
  // the handler (and its maxImportEvents cap) ever runs.
  app.post<{ Params: { id: string }; Body: { ics: string; include?: number[] } }>(
    '/:id/import',
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return
      if (!(await requireWritableCalendar(writable, dav, req.params.id, reply))) return

      const include = req.body?.include
      if (include !== undefined && !(Array.isArray(include) && include.every((i) => Number.isInteger(i)))) {
        return reply.code(400).send({ error: 'bad_request', message: 'include must be a list of event positions' })
      }
      const file = readImportFile(req.body?.ics, reply)
      if (!file) return
      const { groups, skipped } = file

      const existing = (await store.listRawObjects(dav, req.params.id)).map((o) => o.ics)
      const duplicates = findDuplicates(groups, existing)
      // Without a choice from the preview, leave the duplicates out.
      const chosen = new Set(include ?? groups.flatMap((_, i) => (duplicates[i] ? [] : [i])))
      const selected = groups.filter((_, i) => chosen.has(i))

      // CalDAV allows one object per UID in a calendar, so a duplicate that is
      // imported on purpose needs a new one.
      const taken = new Set(existing.map((ics) => eventIdentity(ics)?.uid))
      const writes = selected.map((group) => {
        const own = storedUid(group.uid)
        const uid = taken.has(own) ? crypto.randomUUID() : own
        taken.add(uid)
        return { ics: uid === group.uid ? group.ics : withUid(group.ics, uid), ownUid: uid === own }
      })

      let imported = 0
      await mapConcurrent(writes, DAV_WRITE_CONCURRENCY, async ({ ics, ownUid }) => {
        try {
          try {
            await store.createObject(dav, req.params.id, ics)
          } catch (err) {
            // Some servers refuse a UID that is in use elsewhere in the account.
            if (!ownUid || !wasRefused(err)) throw err
            await store.createObject(dav, req.params.id, withUid(ics, crypto.randomUUID()))
          }
          imported++
        } catch (err) {
          req.log.warn({ err }, 'Failed to import one event from ICS file; continuing with the rest')
        }
      })
      if (skipped > 0) req.log.warn({ skipped, limit: config.maxImportEvents }, 'ICS import hit MAX_IMPORT_EVENTS; events skipped')
      // Nothing got in: check the calendar is still there and writable.
      if (imported === 0 && selected.length > 0) {
        writable.forget(dav)
        if (!(await requireWritableCalendar(writable, dav, req.params.id, reply))) return
      }
      const result: CalendarImportResult = {
        imported,
        total: selected.length + skipped,
        skipped,
        duplicates: duplicates.filter((d, i) => d && !chosen.has(i)).length,
      }
      return reply.send(result)
    },
  )

  app.put<{ Params: { id: string; uid: string }; Body: UpdateEventInput }>(
    '/:id/events/:uid',
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return
      const calendar = await requireWritableCalendar(writable, dav, req.params.id, reply)
      if (!calendar) return

      if (!req.body || typeof req.body.href !== 'string' || typeof req.body.etag !== 'string') {
        return reply.code(400).send({ error: 'bad_request', message: 'href and etag are required' })
      }
      const { href, etag, fields, scope, recurrenceId } = req.body
      if (!isEditScope(scope)) {
        return reply
          .code(400)
          .send({ error: 'bad_request', message: 'scope must be this, thisAndFuture or all' })
      }
      const calendarId = req.params.id
      const uid = req.params.uid
      if (recurrenceId && !isDateString(recurrenceId)) {
        return reply.code(400).send({ error: 'bad_request', message: 'recurrenceId must be a date' })
      }
      if (req.body.calendarId !== undefined && !isString(req.body.calendarId)) {
        return reply.code(400).send({ error: 'bad_request', message: 'calendarId must be a string' })
      }

      const fieldsError = eventFieldsError(fields)
      if (fieldsError) {
        return reply.code(400).send({ error: 'bad_request', message: fieldsError })
      }

      if (scope !== 'all' && !recurrenceId) {
        return reply.code(400).send({ error: 'bad_request', message: 'recurrenceId is required for this scope' })
      }

      const original = { calendarId, uid, href, etag }
      const targetCalendarId = req.body.calendarId || calendarId
      const moving = targetCalendarId !== calendarId

      try {
        const raw = await loadOwnedRawObject(dav, calendar, href, uid, reply)
        if (!raw) return
        // Refuse a stale edit before anything is written: some edits create a
        // second object before touching this one.
        if (raw.etag && raw.etag !== etag) throw new EtagConflictError('Calendar object changed since it was last read')
        if (moving && !(await requireWritableCalendar(writable, dav, targetCalendarId, reply))) return

        const wholeSeries = scope === 'thisAndFuture' && editScope.coversWholeSeries(raw.ics, recurrenceId!)

        if (scope === 'all' || wholeSeries) {
          const newIcs = wholeSeries
            ? editScope.applyFromFirst(raw.ics, recurrenceId!, fields)
            : editScope.applyAll(raw.ics, fields, shiftFromBody(req.body.shift), recurrenceId)
          if (!moving) return reply.send(await store.updateObject(dav, original, newIcs))
          // Moving calendars: CalDAV has no rename/move verb, so re-create the
          // object on the target calendar and delete the original.
          const { created } = await createThen(dav, targetCalendarId, newIcs, () => store.deleteObject(dav, original))
          return reply.send(created)
        }

        if (scope === 'this' && !moving) {
          const newIcs = editScope.applyThisOccurrence(raw.ics, recurrenceId!, fields)
          return reply.send(await store.updateObject(dav, original, newIcs))
        }

        // The edited part of the series becomes an object of its own.
        let updatedIcs: string
        let newIcs: string
        if (scope === 'this') {
          ;({ updatedIcs, newIcs } = editScope.detachThisOccurrence(raw.ics, recurrenceId!, fields))
        } else {
          const split = editScope.applyThisAndFuture(raw.ics, recurrenceId!, fields)
          ;({ updatedIcs, newSeriesIcs: newIcs } = split)
        }
        const { created, result } = await createThen(dav, targetCalendarId, newIcs, () =>
          store.updateObject(dav, original, updatedIcs),
        )
        return reply.send({ updatedSeries: result, newSeries: created })
      } catch (err) {
        if (err instanceof EtagConflictError) {
          // The client reloads next, and must not be handed the same stale copy.
          store.invalidate?.(dav, calendarId)
          return reply.code(412).send({ error: 'conflict', message: err.message })
        }
        // The write may have gone through; don't serve the old copy from cache.
        store.invalidate?.(dav, calendarId)
        throw err
      }
    },
  )

  app.get<{ Params: { id: string; uid: string }; Querystring: { href?: string } }>(
    '/:id/events/:uid/export',
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return

      if (!req.query.href) {
        return reply.code(400).send({ error: 'bad_request', message: 'href query param is required' })
      }

      // Apply the same ownership discipline the write routes get
      // (href-under-calendar-path + UID match) rather than fetching any
      // same-host href the caller's credentials can read.
      const calendars = await store.discoverCalendars(dav)
      const calendar = calendars.find((c) => c.id === req.params.id)
      if (!calendar) {
        return reply.code(404).send({ error: 'not_found', message: 'Calendar not found' })
      }
      const raw = await loadOwnedRawObject(dav, calendar, req.query.href, req.params.uid, reply)
      if (!raw) return
      reply
        .header('Content-Type', 'text/calendar; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${sanitizeFilename(req.params.uid)}.ics"`)
        .send(raw.ics)
    },
  )

  app.delete<{ Params: { id: string; uid: string }; Body: DeleteEventInput }>(
    '/:id/events/:uid',
    async (req, reply) => {
      const dav = requireSession(req, reply)
      if (!dav) return
      const calendar = await requireWritableCalendar(writable, dav, req.params.id, reply)
      if (!calendar) return

      if (!req.body || typeof req.body.href !== 'string' || typeof req.body.etag !== 'string') {
        return reply.code(400).send({ error: 'bad_request', message: 'href and etag are required' })
      }
      const { href, etag, scope, recurrenceId } = req.body
      if (!isEditScope(scope)) {
        return reply
          .code(400)
          .send({ error: 'bad_request', message: 'scope must be this, thisAndFuture or all' })
      }
      const calendarId = req.params.id
      const uid = req.params.uid
      if (recurrenceId && !isDateString(recurrenceId)) {
        return reply.code(400).send({ error: 'bad_request', message: 'recurrenceId must be a date' })
      }
      // Never widen "this one" into "all of them".
      if (scope !== 'all' && !recurrenceId) {
        return reply.code(400).send({ error: 'bad_request', message: 'recurrenceId is required for this scope' })
      }

      try {
        if (scope === 'all') {
          if (!(await loadOwnedRawObject(dav, calendar, href, uid, reply))) return
          await store.deleteObject(dav, { calendarId, uid, href, etag })
          return reply.code(204).send()
        }

        const raw = await loadOwnedRawObject(dav, calendar, href, uid, reply)
        if (!raw) return
        if (scope === 'thisAndFuture' && editScope.coversWholeSeries(raw.ics, recurrenceId!)) {
          await store.deleteObject(dav, { calendarId, uid, href, etag })
          return reply.code(204).send()
        }
        const newIcs =
          scope === 'this'
            ? editScope.deleteThisOccurrence(raw.ics, recurrenceId!)
            : editScope.deleteThisAndFuture(raw.ics, recurrenceId!)
        const updated = await store.updateObject(dav, { calendarId, uid, href, etag }, newIcs)
        return reply.send(updated)
      } catch (err) {
        if (err instanceof EtagConflictError) {
          store.invalidate?.(dav, calendarId)
          return reply.code(412).send({ error: 'conflict', message: err.message })
        }
        throw err
      }
    },
  )
}
