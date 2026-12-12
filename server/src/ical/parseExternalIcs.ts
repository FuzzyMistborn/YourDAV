import ICAL from 'ical.js'
// Registers the RFC 7986 properties before anything is parsed.
import './rfc7986.js'

// A bare YYYYMMDD value (or list of them) on a date property that doesn't say
// VALUE=DATE.
const BARE_DATE = /^(DTSTART|DTEND|RECURRENCE-ID|EXDATE|RDATE)((?:;(?!VALUE=)[^;:\r\n]*)*):(\d{8}(?:,\d{8})*)(?=\r?$)/gim

/**
 * ICAL.parse for files and feeds we didn't write. Some publishers write an
 * all-day date as `DTSTART:20261213`, without the `;VALUE=DATE` that RFC 5545
 * requires; ical.js then reads it as a malformed date-time and the event is
 * lost. Declare those values as dates before parsing.
 */
export function parseExternalIcs(text: string): ReturnType<typeof ICAL.parse> {
  const unfolded = text.replace(/\r?\n[ \t]/g, '')
  return ICAL.parse(unfolded.replace(BARE_DATE, '$1;VALUE=DATE$2:$3'))
}
