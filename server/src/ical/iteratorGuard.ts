/**
 * ical.js loops forever looking for the next occurrence of a rule that can
 * never match, such as FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30, and one such event
 * (typed in, shared, or in a subscribed feed) would freeze the whole server.
 * This caps the work its iterator may do between two occurrences. Import it
 * from every module that iterates a recurrence.
 */
import ICAL from 'ical.js'

// Far above what a real rule needs: a minutely rule limited to one weekday
// takes under 10,000 steps to get from one week to the next.
const MAX_STEPS = 100_000

export class UnsatisfiableRuleError extends Error {
  constructor() {
    super('Recurrence rule never produces another occurrence')
  }
}

type Method = (this: { steps?: number }, ...args: unknown[]) => unknown
const proto = ICAL.RecurIterator.prototype as unknown as Record<string, Method>

// next() starts a fresh count. Its own recursive retry (an argument) does not.
const next = proto.next!
proto.next = function (...args) {
  if (!args[0]) this.steps = 0
  return next.apply(this, args)
}

// Every loop in the iterator passes through at least one of these.
for (const name of [
  'check_contracting_rules',
  'increment_generic',
  'increment_monthday',
  'increment_month',
  'increment_year',
]) {
  const step = proto[name]
  if (!step) throw new Error(`ical.js no longer has RecurIterator.${name}; update iteratorGuard.ts`)
  proto[name] = function (...args) {
    this.steps = (this.steps ?? 0) + 1
    if (this.steps > MAX_STEPS) throw new UnsatisfiableRuleError()
    return step.apply(this, args)
  }
}
