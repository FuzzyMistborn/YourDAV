import type { ContactInput, EventFields } from '@yourdav/shared'
import ICAL from 'ical.js'
import './iteratorGuard.js'

/** Request bodies are untyped JSON: these check what the types only promise. */
export const isString = (value: unknown): value is string => typeof value === 'string'
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const isOptionalString = (value: unknown): boolean => value === undefined || value === null || isString(value)
const isDate = (value: unknown): boolean => isString(value) && !Number.isNaN(new Date(value).getTime())
const isArrayOf = (value: unknown, check: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && value.every(check)

function isRrule(value: unknown): boolean {
  if (!isString(value)) return false
  try {
    // ical.js accepts text with no FREQ at all, so look for one.
    return !!ICAL.Recur.fromString(value).freq
  } catch {
    return false
  }
}

/** Whether the rule can be walked from `start`: an impossible one is stopped by the iterator guard. */
function canRecur(rrule: string, start: Date, allDay: boolean): boolean {
  try {
    const time = ICAL.Time.fromJSDate(start, true)
    time.isDate = allDay
    const iterator = ICAL.Recur.fromString(rrule).iterator(time)
    // The first is the start itself; the rule is only searched after it.
    iterator.next()
    iterator.next()
    return true
  } catch {
    return false
  }
}

/**
 * Validates a start/end query-param pair before it reaches `new Date()` and,
 * downstream, `ICAL.Time.fromJSDate()` -- which throws on NaN and would
 * otherwise surface as an uncaught 500 instead of a 400.
 */
export function timeRangeError(
  start: string | undefined,
  end: string | undefined,
): string | null {
  if (!start || !end) {
    return 'start and end query params are required'
  }
  if (!isDate(start) || !isDate(end)) {
    return 'start and end must be valid ISO dates'
  }
  return null
}

export function eventFieldsError(fields: EventFields | undefined | null): string | null {
  if (!fields || typeof fields.start !== 'string' || typeof fields.end !== 'string') {
    return 'fields.start and fields.end are required'
  }
  if (typeof fields.summary !== 'string' || !fields.summary.trim()) {
    return 'fields.summary is required'
  }
  const start = new Date(fields.start)
  const end = new Date(fields.end)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return 'start and end must be valid dates'
  }
  if (end <= start) {
    return 'end must be after start'
  }
  for (const name of ['description', 'location', 'timezone', 'color'] as const) {
    if (!isOptionalString(fields[name])) return `${name} must be a string or null`
  }
  if (typeof fields.allDay !== 'boolean') return 'allDay must be a boolean'
  if (fields.rrule && !(isRrule(fields.rrule) && canRecur(fields.rrule, start, fields.allDay))) {
    return 'rrule is not a valid recurrence rule'
  }
  const isAlarm = (a: unknown): boolean =>
    isObject(a) && Number.isInteger(a.minutesBefore) && (a.minutesBefore as number) >= 0
  if (!isArrayOf(fields.alarms, isAlarm)) return 'alarms must be a list of { minutesBefore }'
  if (!isArrayOf(fields.rdate, isDate)) return 'rdate must be a list of dates'
  return null
}

const NAME_PARTS = ['family', 'given', 'additional', 'prefix', 'suffix']
const ADDRESS_PARTS = ['poBox', 'extended', 'street', 'locality', 'region', 'postalCode', 'country']

/** The shape of a contact body; whether it says enough is the route's business. */
export function contactShapeError(body: ContactInput | undefined): string | null {
  if (!isObject(body)) return 'body is required'
  const input = body as unknown as Record<string, unknown>
  const strings = (value: unknown, keys: string[]): boolean => isObject(value) && keys.every((k) => isString(value[k]))
  if (!strings(input.name, NAME_PARTS)) return 'name is required'
  for (const key of ['nickname', 'org', 'title', 'birthday', 'anniversary', 'notes']) {
    if (!isString(input[key])) return `${key} must be a string`
  }
  if (!isOptionalString(input.fullName)) return 'fullName must be a string'
  if (!isOptionalString(input.photo)) return 'photo must be a string or null'
  const typed = (item: unknown): boolean => isObject(item) && isArrayOf(item.types, isString)
  for (const key of ['emails', 'phones', 'urls']) {
    if (!isArrayOf(input[key], (item) => typed(item) && strings(item, ['value']))) return `${key} is malformed`
  }
  if (!isArrayOf(input.addresses, (item) => typed(item) && strings(item, ADDRESS_PARTS))) return 'addresses is malformed'
  if (!isArrayOf(input.categories, isString)) return 'categories must be a list of strings'
  return null
}
