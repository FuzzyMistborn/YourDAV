import ICAL from 'ical.js'

/** Deep-clones a component independently of its original parent (jCal round-trip). */
export function cloneComponent(c: ICAL.Component): ICAL.Component {
  return new ICAL.Component(JSON.parse(JSON.stringify(c.toJSON())))
}

/** Whether a time is in a named zone, i.e. needs a TZID parameter when written. */
export function isZoned(t: ICAL.Time): boolean {
  return !t.isDate && !!t.zone && t.zone.tzid !== 'UTC' && t.zone.tzid !== 'floating'
}

/**
 * Appends a date or date-time property. ical.js doesn't derive TZID from the
 * value's zone, so without this a zoned value is written as a floating one.
 */
export function addTime(comp: ICAL.Component, name: string, time: ICAL.Time): void {
  const prop = new ICAL.Property(name)
  prop.setValue(time)
  if (isZoned(time)) prop.setParameter('tzid', time.zone.tzid)
  comp.addProperty(prop)
}

export function setTime(comp: ICAL.Component, name: string, time: ICAL.Time): void {
  comp.removeAllProperties(name)
  addTime(comp, name, time)
}

/**
 * The client's name for one occurrence of a series, as a value of the same
 * type and zone as the series' DTSTART -- RFC 5545 requires that of
 * RECURRENCE-ID and EXDATE. A floating series' ids carry no offset.
 */
export function occurrenceTime(recurrenceId: string, dtstart: ICAL.Time): ICAL.Time {
  if (dtstart.isDate) return ICAL.Time.fromDateString(recurrenceId.slice(0, 10))
  const floating = dtstart.zone.tzid === 'floating'
  if (floating && !/(Z|[+-]\d\d:?\d\d)$/.test(recurrenceId)) return ICAL.Time.fromDateTimeString(recurrenceId.slice(0, 19))
  const instant = ICAL.Time.fromJSDate(new Date(recurrenceId), true)
  if (!floating) return instant.convertToZone(dtstart.zone)
  instant.zone = ICAL.Timezone.localTimezone
  return instant
}

export interface Period {
  start: ICAL.Time
  end: ICAL.Time
}

/** The periods of an RDATE;VALUE=PERIOD property, with its TZID applied (ical.js ignores it). */
export function periodsOf(prop: ICAL.Property): Period[] {
  const tzid = prop.getParameter('tzid')
  const zone = typeof tzid === 'string' ? ICAL.TimezoneService.get(tzid) : undefined
  return (prop.getValues() as ICAL.Period[]).map((period) => {
    const start = period.start.clone()
    if (zone && start.zone.tzid === 'floating') start.zone = zone
    let end: ICAL.Time
    if (period.end) {
      end = period.end.clone()
      if (zone && end.zone.tzid === 'floating') end.zone = zone
    } else {
      end = start.clone()
      end.addDuration(period.duration!)
    }
    return { start, end }
  })
}

/**
 * Gives a UID to events lacking the required one. A UID-less override joins
 * the UID-less series if there is exactly one; otherwise it stands alone.
 */
export function assignMissingUids(vevents: ICAL.Component[], newUid: (index: number) => string): void {
  const loose = vevents.filter((v) => !v.getFirstPropertyValue('uid'))
  const series = loose.filter((v) => !v.hasProperty('recurrence-id') && (v.hasProperty('rrule') || v.hasProperty('rdate')))
  loose.forEach((vevent, index) => {
    if (vevent.hasProperty('recurrence-id') && series.length === 1) return
    vevent.removeAllProperties('recurrence-id')
    vevent.updatePropertyWithValue('uid', newUid(index))
  })
  for (const vevent of loose) {
    if (!vevent.getFirstPropertyValue('uid')) vevent.updatePropertyWithValue('uid', series[0]!.getFirstPropertyValue('uid')!)
  }
}
