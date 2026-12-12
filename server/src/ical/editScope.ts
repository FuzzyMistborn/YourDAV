import type { EventFields, EventShift } from '@yourdav/shared'
import ICAL from 'ical.js'
import { buildVeventComponent } from './mapper.js'
import { registerEmbeddedTimezones } from './timezones.js'
import { addTime, cloneComponent, occurrenceTime, periodsOf, setTime } from './values.js'

function parseCalendar(ics: string): ICAL.Component {
  const comp = new ICAL.Component(ICAL.parse(ics))
  registerEmbeddedTimezones(comp)
  return comp
}

function getMaster(comp: ICAL.Component): ICAL.Component {
  const master = comp.getAllSubcomponents('vevent').find((v) => !v.hasProperty('recurrence-id'))
  if (!master) throw new Error('No master VEVENT found in recurring series')
  return master
}

function getRecurrenceId(vevent: ICAL.Component): ICAL.Time | null {
  return vevent.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
}

function startOf(vevent: ICAL.Component): ICAL.Time {
  return vevent.getFirstPropertyValue('dtstart') as ICAL.Time
}

// What a reschedule changes, as far as anyone invited is concerned (RFC 5545 SEQUENCE).
const SIGNIFICANT = ['dtstart', 'dtend', 'duration', 'rrule', 'rdate', 'exdate', 'status']

function schedule(vevent: ICAL.Component): string {
  return SIGNIFICANT.flatMap((name) => vevent.getAllProperties(name).map((p) => p.toICALString())).join('\n')
}

/** Bumps SEQUENCE when `next` reschedules `previous`. */
function revise(previous: ICAL.Component, next: ICAL.Component): void {
  if (schedule(previous) === schedule(next)) return
  const sequence = Number(previous.getFirstPropertyValue('sequence') ?? 0)
  next.updatePropertyWithValue('sequence', sequence + 1)
}

/** Keeps only the RDATE or EXDATE values that `keep` accepts, by start time. */
function filterDates(vevent: ICAL.Component, name: 'rdate' | 'exdate', keep: (start: ICAL.Time) => boolean): void {
  for (const prop of vevent.getAllProperties(name)) {
    const values = prop.getValues()
    const starts = prop.type === 'period' ? periodsOf(prop).map((p) => p.start) : (values as ICAL.Time[])
    const kept = values.filter((_, i) => keep(starts[i]!))
    if (kept.length === 0) vevent.removeProperty(prop)
    else if (kept.length < values.length) prop.setValues(kept)
  }
}

/** Number of `recur`'s own occurrences (starting at `dtstart`) that fall strictly before `boundary`. */
function countOccurrencesBefore(recur: ICAL.Recur, dtstart: ICAL.Time, boundary: ICAL.Time): number {
  const iterator = recur.iterator(dtstart)
  let count = 0
  let occurrence = iterator.next()
  while (occurrence && occurrence.compare(boundary) < 0) {
    count++
    occurrence = iterator.next()
  }
  return count
}

/** Bounds a master's RRULE so it produces no occurrence at or after `boundary`. */
function truncateRrule(master: ICAL.Component, boundary: ICAL.Time): void {
  const rrule = master.getFirstProperty('rrule')
  if (!rrule) return
  const recur = rrule.getFirstValue() as ICAL.Recur
  const until = boundary.clone()
  // RFC 5545 requires UNTIL's value type to match DTSTART's. For an all-day
  // (DATE-typed) boundary, subtracting a sub-day duration is meaningless --
  // step back a whole day instead so the boundary occurrence itself is
  // excluded. For a DATE-TIME boundary, one second back is enough.
  if (until.isDate) {
    until.addDuration(ICAL.Duration.fromString('-P1D'))
  } else {
    until.addDuration(ICAL.Duration.fromString('-P0DT0H0M1S'))
  }
  // UNTIL is UTC when DTSTART has a zone.
  recur.until = until.isDate || until.zone.tzid === 'floating' ? until : until.convertToZone(ICAL.Timezone.utcTimezone)
  recur.count = null
  rrule.setValue(recur)
}

/** this-occurrence edit: replace/insert an override VEVENT with RECURRENCE-ID. */
export function applyThisOccurrence(ics: string, recurrenceId: string, fields: EventFields): string {
  const comp = parseCalendar(ics)
  const master = getMaster(comp)
  const uid = master.getFirstPropertyValue('uid') as string
  const target = occurrenceTime(recurrenceId, startOf(master))

  let existing: ICAL.Component | null = null
  for (const v of comp.getAllSubcomponents('vevent')) {
    const rid = getRecurrenceId(v)
    // Compare as ICAL.Time, not stringified instants: recurrenceId may
    // arrive as a bare YYYY-MM-DD (all-day series) or a full ISO instant,
    // and rid.toJSDate().toISOString() is server-TZ-dependent for DATE values.
    if (rid && rid.compare(target) === 0) {
      existing = v
      comp.removeSubcomponent(v)
    }
  }

  // An override (RECURRENCE-ID) VEVENT must never carry its own RRULE per
  // RFC 5545 -- but the client can't tell "editing a single occurrence"
  // apart from "editing the master" when populating its repeat picker (it
  // only ever sees one CalendarObject, whose .rrule reflects whatever
  // VEVENT it was actually built from -- the master's, for a not-yet-
  // overridden occurrence), so it currently reconstructs and resends the
  // inherited RRULE even for a `scope: 'this'` edit. Defensively strip it
  // here regardless of what the client sent, rather than trusting it.
  const base = cloneComponent(existing ?? master)
  for (const name of ['rrule', 'rdate', 'exdate', 'recurrence-id']) base.removeAllProperties(name)
  const override = buildVeventComponent(uid, { ...fields, rrule: null, rdate: [] }, base)

  let previous = existing
  if (!previous) {
    // The occurrence as the series had it.
    previous = cloneComponent(base)
    const event = new ICAL.Event(master)
    const end = target.clone()
    end.addDuration(event.duration)
    setTime(previous, 'dtstart', target)
    setTime(previous, 'dtend', end)
    previous.removeAllProperties('duration')
  }
  revise(previous, override)
  addTime(override, 'recurrence-id', target)
  comp.addSubcomponent(override)
  ICAL.helpers.updateTimezones(comp)
  return comp.toString()
}

/**
 * Shifts an override VEVENT's RECURRENCE-ID/DTSTART/DTEND by `delta` in
 * place -- used to carry an override forward when the master's own DTSTART
 * moves (applyAll) or a series is split (applyThisAndFuture). Preserves the
 * override's own field values (summary/description/color/alarms/etc)
 * completely untouched, and preserves its *relative* time offset from the
 * master (e.g. "this occurrence starts 2h later than the rest of the
 * series") by shifting both the recurrence-id (which slot it fills) and its
 * own dtstart/dtend (its actual time) by the same amount the master moved.
 */
function shiftOverride(override: ICAL.Component, delta: ICAL.Duration, seriesStart: ICAL.Time): void {
  const rid = getRecurrenceId(override)
  if (rid) {
    // In the series' (possibly new) zone, as RECURRENCE-ID must be. Converting
    // from floating keeps the wall-clock reading.
    const shifted = seriesStart.isDate ? rid.clone() : rid.convertToZone(seriesStart.zone)
    shifted.addDuration(delta)
    const range = override.getFirstProperty('recurrence-id')!.getParameter('range')
    setTime(override, 'recurrence-id', shifted)
    if (range) override.getFirstProperty('recurrence-id')!.setParameter('range', range)
  }
  for (const prop of ['dtstart', 'dtend'] as const) {
    const value = override.getFirstPropertyValue(prop) as ICAL.Time | null
    if (!value) continue
    const shifted = value.clone()
    shifted.addDuration(delta)
    override.updatePropertyWithValue(prop, shifted)
  }
}

/**
 * Re-adds the master's EXDATEs, moved by as much as the series start moved.
 * Measured in wall-clock time, not elapsed time: an excluded 9:00 must stay
 * on its occurrence even when the move or the date crosses a DST change.
 */
function carryExdates(master: ICAL.Component, exdates: ICAL.Time[], oldStart: ICAL.Time, newStart: ICAL.Time): void {
  const wall = (time: ICAL.Time): ICAL.Time => {
    const floating = time.clone()
    floating.zone = ICAL.Timezone.localTimezone
    return floating
  }
  const delta = wall(newStart).subtractDate(wall(oldStart))
  for (const exdate of exdates) {
    let moved = wall(exdate.isDate ? exdate : exdate.convertToZone(oldStart.zone))
    moved.addDuration(delta)
    if (!moved.isDate) moved.zone = newStart.zone
    addTime(master, 'exdate', moved)
  }
}

/**
 * all-events edit: rewrite the master with the new fields.
 *
 * Existing per-occurrence overrides are preserved (not dropped) when
 * possible: their own fields are left completely untouched, and their
 * recurrence-id/time are shifted by however much the master's own DTSTART
 * moved, so "this one occurrence was moved +2h" survives an edit that
 * changes the series's own time. Best-effort: if the edit toggles
 * all-day-ness (DTSTART's value type changes between DATE and DATE-TIME),
 * there's no sensible delta to compute, so overrides are dropped in that
 * one case only, same as the old blanket behavior.
 */
export function applyAll(ics: string, fields: EventFields, shift?: EventShift): string {
  const comp = parseCalendar(ics)
  const master = getMaster(comp)
  const uid = master.getFirstPropertyValue('uid') as string
  const oldMasterDtstart = master.getFirstPropertyValue('dtstart') as ICAL.Time
  const overrides = comp.getAllSubcomponents('vevent').filter((v) => v !== master)
  // Deleted occurrences aren't part of `fields`, so they have to be carried.
  const exdates = master.getAllProperties('exdate').flatMap((p) => p.getValues() as ICAL.Time[])

  for (const v of comp.getAllSubcomponents('vevent')) {
    comp.removeSubcomponent(v)
  }
  const base = cloneComponent(master)
  base.removeAllProperties('exdate')
  const newMaster = buildVeventComponent(uid, fields, base)
  comp.addSubcomponent(newMaster)

  if (shift) {
    // `fields` describe one occurrence, not the master: move the master's own
    // start by the delta (wall-clock, so it survives DST) and keep the
    // duration, zone and all-day-ness `fields` carry.
    const fieldEvent = new ICAL.Event(newMaster)
    const fieldStart = fieldEvent.startDate
    const duration = fieldEvent.endDate.subtractDate(fieldStart)
    let movedStart: ICAL.Time
    if (oldMasterDtstart.isDate === fieldStart.isDate) {
      movedStart = fieldStart.isDate ? oldMasterDtstart.clone() : oldMasterDtstart.convertToZone(fieldStart.zone)
      movedStart.addDuration(
        new ICAL.Duration({ days: shift.days, seconds: Math.trunc(shift.milliseconds / 1000) }),
      )
    } else {
      // All-day toggled: the series' own date, with the new time of day.
      movedStart = fieldStart.clone()
      movedStart.year = oldMasterDtstart.year
      movedStart.month = oldMasterDtstart.month
      movedStart.day = oldMasterDtstart.day
      movedStart.addDuration(new ICAL.Duration({ days: shift.days }))
    }
    const movedEnd = movedStart.clone()
    movedEnd.addDuration(duration)
    newMaster.removeAllProperties('duration')
    setTime(newMaster, 'dtstart', movedStart)
    setTime(newMaster, 'dtend', movedEnd)
  }

  const newMasterDtstart = startOf(newMaster)
  if (oldMasterDtstart.isDate === newMasterDtstart.isDate) {
    // A floating series that gains a zone keeps its wall-clock reading, so
    // measure the move from that reading in the new zone.
    const anchor =
      !oldMasterDtstart.isDate && oldMasterDtstart.zone.tzid === 'floating'
        ? oldMasterDtstart.convertToZone(newMasterDtstart.zone)
        : oldMasterDtstart
    const delta = newMasterDtstart.subtractDate(anchor)
    for (const override of overrides) {
      shiftOverride(override, delta, newMasterDtstart)
      comp.addSubcomponent(override)
    }
    if (fields.rrule || newMaster.hasProperty('rdate')) carryExdates(newMaster, exdates, anchor, newMasterDtstart)
  }
  revise(master, newMaster)

  ICAL.helpers.updateTimezones(comp)
  return comp.toString()
}

/**
 * this-and-future edit: truncates the existing series with UNTIL just
 * before `recurrenceId`, and returns a fresh ICS for a brand new series
 * (new UID) starting at recurrenceId with the edited fields.
 *
 * Overrides at/after the split point are migrated onto the new series
 * (not dropped): each is re-keyed onto `newUid` (ical.js associates an
 * override to its master purely by shared UID) and its recurrence-id/time
 * shifted by however much the split's own instant differs from the new
 * series's actual start -- e.g. splitting off a series and changing its
 * time from 10am to 2pm shifts every migrated override by the same +4h, so
 * a occurrence that was "+30min late" relative to the old series stays
 * +30min late relative to the new one. Best-effort: if the split also
 * toggles all-day-ness, there's no sensible delta, so those overrides are
 * dropped instead (same fallback as applyAll).
 *
 * A COUNT-based RRULE has its count reduced by however many occurrences
 * the original series already produced before the split point, so the
 * carried rule continues the original series's remaining occurrence
 * budget instead of restarting it (a COUNT=6 series split at occurrence 4
 * ends up with COUNT=2 on the new series, six total, not nine).
 */
export function applyThisAndFuture(
  ics: string,
  recurrenceId: string,
  fields: EventFields,
): { updatedIcs: string; newSeriesIcs: string; newUid: string } {
  const comp = parseCalendar(ics)
  const master = getMaster(comp)
  const boundary = occurrenceTime(recurrenceId, startOf(master))
  const previous = cloneComponent(master)
  const fromBoundary = (start: ICAL.Time): boolean => start.compare(boundary) >= 0

  // getFirstPropertyValue returns the underlying Recur object by reference, not
  // a copy -- truncateRrule mutates it in place, so this must be cloned before
  // truncating or the "carried" rule silently ends up truncated too.
  const originalRrule = master.getFirstPropertyValue('rrule') as ICAL.Recur | null
  const carriedRrule = originalRrule ? originalRrule.clone() : null
  if (carriedRrule?.count) {
    const masterDtstart = master.getFirstPropertyValue('dtstart') as ICAL.Time
    const occurrencesBefore = countOccurrencesBefore(originalRrule as ICAL.Recur, masterDtstart, boundary)
    carriedRrule.count = Math.max(1, carriedRrule.count - occurrencesBefore)
  }

  const migratedOverrides: ICAL.Component[] = []
  for (const v of comp.getAllSubcomponents('vevent')) {
    if (v === master) continue
    const rid = getRecurrenceId(v)
    if (rid && rid.compare(boundary) >= 0) {
      comp.removeSubcomponent(v)
      migratedOverrides.push(v)
    }
  }
  truncateRrule(master, boundary)

  // Extra and excluded dates go with whichever half of the series they fall in.
  const base = cloneComponent(master)
  base.removeAllProperties('exdate')
  filterDates(base, 'rdate', fromBoundary)
  const laterExdates = master
    .getAllProperties('exdate')
    .flatMap((p) => p.getValues() as ICAL.Time[])
    .filter(fromBoundary)
  filterDates(master, 'rdate', (start) => !fromBoundary(start))
  filterDates(master, 'exdate', (start) => !fromBoundary(start))
  revise(previous, master)

  const newUid = crypto.randomUUID()
  const newFields: EventFields = {
    ...fields,
    rrule: fields.rrule ?? (carriedRrule ? carriedRrule.toString() : null),
    rdate: fields.rdate.filter((iso) => fromBoundary(occurrenceTime(iso, boundary))),
  }

  const newComp = new ICAL.Component(['vcalendar', [], []])
  newComp.updatePropertyWithValue('prodid', '-//calendar//standalone//EN')
  newComp.updatePropertyWithValue('version', '2.0')
  const newMaster = buildVeventComponent(newUid, newFields, base)
  newComp.addSubcomponent(newMaster)

  const newMasterDtstart = startOf(newMaster)
  if (boundary.isDate === newMasterDtstart.isDate) {
    const delta = newMasterDtstart.subtractDate(boundary)
    for (const override of migratedOverrides) {
      override.updatePropertyWithValue('uid', newUid)
      shiftOverride(override, delta, newMasterDtstart)
      newComp.addSubcomponent(override)
    }
    carryExdates(newMaster, laterExdates, boundary, newMasterDtstart)
  }

  ICAL.helpers.updateTimezones(comp)
  ICAL.helpers.updateTimezones(newComp)

  return { updatedIcs: comp.toString(), newSeriesIcs: newComp.toString(), newUid }
}

/** this-occurrence delete: remove any override for it and EXDATE it out of the master. */
export function deleteThisOccurrence(ics: string, recurrenceId: string): string {
  const comp = parseCalendar(ics)
  const master = getMaster(comp)
  const previous = cloneComponent(master)
  const target = occurrenceTime(recurrenceId, startOf(master))

  for (const v of comp.getAllSubcomponents('vevent')) {
    const rid = getRecurrenceId(v)
    // See applyThisOccurrence: match on ICAL.Time, not stringified instants.
    if (rid && rid.compare(target) === 0) comp.removeSubcomponent(v)
  }

  // A fresh ICAL.Time rather than `target`, which the compare loop above holds
  // -- no shared reference into the serialized component.
  addTime(master, 'exdate', occurrenceTime(recurrenceId, startOf(master)))
  revise(previous, master)
  ICAL.helpers.updateTimezones(comp)
  return comp.toString()
}

/** this-and-future delete: truncate the master's RRULE and drop overrides at/after the boundary. */
export function deleteThisAndFuture(ics: string, recurrenceId: string): string {
  const comp = parseCalendar(ics)
  const master = getMaster(comp)
  const previous = cloneComponent(master)
  const boundary = occurrenceTime(recurrenceId, startOf(master))

  for (const v of comp.getAllSubcomponents('vevent')) {
    if (v === master) continue
    const rid = getRecurrenceId(v)
    if (rid && rid.compare(boundary) >= 0) comp.removeSubcomponent(v)
  }
  truncateRrule(master, boundary)
  filterDates(master, 'rdate', (start) => start.compare(boundary) < 0)
  revise(previous, master)
  ICAL.helpers.updateTimezones(comp)
  return comp.toString()
}
