import type { Chrono, ParsedResult } from 'chrono-node'
import { DateTime, FixedOffsetZone } from 'luxon'
import type { Locale } from '../languages.js'

/**
 * "Lunch Friday 12pm" -> a title and when. Dates are read by chrono-node,
 * which has no Basque: that falls back to English.
 */
export interface QuickAddResult {
  summary: string
  /** ISO instants, or YYYY-MM-DD with an exclusive end for an all-day event. */
  start: string
  end: string
  allDay: boolean
}

export interface QuickAddOptions {
  /** The zone the typed times are in. */
  zone: string
  defaultMinutes: number
  now?: Date
}

interface Language {
  parser: Chrono
  /** "for 2 hours": chrono doesn't read a length on its own. Groups: number, unit. */
  duration: RegExp
  /** A word left dangling once the date after it is removed. */
  dangling: RegExp
  /** "tonight", "in the morning": a time of day, though no hour is said. */
  partOfDay: RegExp
}

export async function loadParser(locale: Locale, browserLanguage = navigator.language): Promise<Language> {
  if (locale === 'fr') {
    const { fr } = await import('chrono-node')
    return {
      parser: fr.casual,
      duration: /(?<!\p{L})pendant\s+(\d+(?:[.,]\d+)?)\s*(heures?|h|minutes?|min)(?!\p{L})/iu,
      dangling: /(?<!\p{L})(le|à|de|du|au|ce)\s*$/iu,
      partOfDay: /(?<!\p{L})(matin|midi|après-midi|soir|soirée|nuit)(?!\p{L})/iu,
    }
  }
  if (locale === 'es') {
    const { es } = await import('chrono-node')
    return {
      parser: es.casual,
      duration: /(?<!\p{L})(?:durante|por)\s+(\d+(?:[.,]\d+)?)\s*(horas?|h|minutos?|min)(?!\p{L})/iu,
      dangling: /(?<!\p{L})(el|la|a las|a la|a|de|este)\s*$/iu,
      // "mañana" alone is tomorrow, not the morning.
      partOfDay: /(?<!\p{L})(esta (mañana|tarde|noche)|por la (mañana|tarde|noche)|mediodía)(?!\p{L})/iu,
    }
  }
  const { en } = await import('chrono-node')
  // Outside the US, 3/4 is the third of April.
  const dayFirst = /^en-(?!US)/i.test(browserLanguage)
  return {
    parser: dayFirst ? en.GB : en.casual,
    duration: /\bfor\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i,
    dangling: /\b(on|at|from|this)\s*$/i,
    partOfDay: /\b(tonight|morning|afternoon|evening|night)\b/i,
  }
}

type Part = ParsedResult['start']

/** Which of several date-like phrases is the one meant: the most specific, else the last. */
function mostSpecific(results: ParsedResult[]): ParsedResult | undefined {
  const score = (r: ParsedResult): number =>
    (['day', 'weekday', 'hour'] as const).filter((c) => r.start.isCertain(c)).length
  return results.reduce<ParsedResult | undefined>((best, r) => (!best || score(r) >= score(best) ? r : best), undefined)
}

const namesDay = (r: ParsedResult): boolean => (['day', 'weekday', 'month'] as const).some((c) => r.start.isCertain(c))

/**
 * The phrases that say when: one, or a day and a time said apart ("tomorrow
 * with Bob at 7pm"), which chrono reports separately.
 */
function whenPhrases(results: ParsedResult[]): { date?: ParsedResult; time?: ParsedResult } {
  const day = results.find((r) => !r.start.isCertain('hour'))
  const time = results.find((r) => r.start.isCertain('hour') && !namesDay(r))
  if (day && time) return { date: day, time }
  const one = mostSpecific(results)
  return { date: one, time: one }
}

export function parseQuickAdd(input: string, language: Language, options: QuickAddOptions): QuickAddResult | null {
  let text = input.trim()
  if (!text) return null

  let minutes: number | null = null
  const length = language.duration.exec(text)
  if (length) {
    const amount = Number(length[1]!.replace(',', '.'))
    minutes = Math.round(/^h/i.test(length[2]!) ? amount * 60 : amount)
    text = text.replace(length[0], ' ')
  }

  const now = DateTime.fromJSDate(options.now ?? new Date(), { zone: options.zone })
  // Read "today", "in 2 hours" and so on from the wall clock of the target zone.
  const reference = { instant: now.toJSDate(), timezone: now.offset }
  const { date, time } = whenPhrases(language.parser.parse(text, reference, { forwardDate: true }))

  // Cut the later phrase first, so the earlier one's position still holds.
  let rest = text
  for (const found of [...new Set([date, time])].filter((r) => r !== undefined).sort((a, b) => b.index - a.index)) {
    const before = rest.slice(0, found.index).trimEnd().replace(language.dangling, '')
    rest = `${before} ${rest.slice(found.index + found.text.length)}`
  }
  const summary = rest.replace(/\s+/g, ' ').replace(/^[\s,;:-]+|[\s,;:-]+$/g, '')

  // The day from one part and the hour from another (usually the same one).
  const at = (day: Part, clock: Part = day): DateTime => {
    // A zone typed into the text ("3pm EST"), or the reference's own for a
    // relative time. Otherwise the target zone, with its DST rules.
    const offset = clock.isCertain('timezoneOffset') ? clock.get('timezoneOffset') : null
    return DateTime.fromObject(
      {
        year: day.get('year')!,
        month: day.get('month')!,
        day: day.get('day')!,
        hour: clock.get('hour') ?? 0,
        minute: clock.get('minute') ?? 0,
      },
      { zone: offset === null ? options.zone : FixedOffsetZone.instance(offset) },
    )
  }

  const timed = time && (time.start.isCertain('hour') || language.partOfDay.test(time.text))
  if (date && !timed) {
    const first = at(date.start)
    const last = date.end ? at(date.end) : first
    return { summary, start: first.toISODate()!, end: DateTime.max(first, last).plus({ days: 1 }).toISODate()!, allDay: true }
  }

  // No date at all: the next full hour, like the New button.
  const start = date && time ? at(date.start, time.start) : now.startOf('hour').plus({ hours: 1 })
  let end =
    date && time?.end && minutes === null
      ? at(date === time ? time.end : date.start, time.end)
      : start.plus({ minutes: minutes ?? options.defaultMinutes })
  // "11pm to 1am"
  if (end <= start) end = end.plus({ days: 1 })
  return { summary, start: start.toUTC().toISO()!, end: end.toUTC().toISO()!, allDay: false }
}
