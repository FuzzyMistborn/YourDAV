import { DateTime, IANAZone } from 'luxon'

/** The zone a new event is in: the server's DEFAULT_TIMEZONE when it names one, else the browser's. */
export function newEventZone(serverDefault: string | null | undefined): string {
  return serverDefault && IANAZone.isValidZone(serverDefault) ? serverDefault : DateTime.local().zoneName
}
