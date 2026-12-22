import type { CalendarObject } from '@yourdav/shared'
import { computed } from 'vue'
import { useCalendarsStore } from '../stores/calendars.js'
import { useSettingsStore } from '../stores/settings.js'
import { useSubscriptionsStore } from '../stores/subscriptions.js'

/** What the calendar view and its dialogs need to know about calendars and subscriptions. */
export function useCalendarLookup() {
  const calendarsStore = useCalendarsStore()
  const settingsStore = useSettingsStore()
  const subscriptionsStore = useSubscriptionsStore()

  const enabledCalendarIds = computed(() =>
    calendarsStore.calendars.filter((c) => calendarsStore.enabled[c.id]).map((c) => c.id),
  )
  // New events can only ever go into a writable, currently-visible calendar --
  // used to gate the "New event" button and to seed the create dialog's
  // default calendar, so it can't open with an empty or read-only id that
  // would only fail once the user actually submits.
  const writableEnabledCalendarIds = computed(() =>
    calendarsStore.calendars.filter((c) => calendarsStore.enabled[c.id] && !c.readOnly).map((c) => c.id),
  )
  // Prefer the user's saved default calendar, but fall back to the first
  // writable/enabled one if it's unset, disabled, hidden, or no longer exists.
  // In 'last-used' mode the most recently used calendar takes precedence over
  // the fixed default (still subject to the same writable/enabled check).
  const preferredDefaultCalendarId = computed(() => {
    const candidates =
      settingsStore.defaultCalendarMode === 'last-used'
        ? [settingsStore.lastUsedCalendarId, settingsStore.defaultCalendarId]
        : [settingsStore.defaultCalendarId]
    return (
      candidates.find((id) => writableEnabledCalendarIds.value.includes(id)) ??
      writableEnabledCalendarIds.value[0] ??
      ''
    )
  })
  const calendarColors = computed(() => {
    const fromCalendars = Object.fromEntries(calendarsStore.calendars.map((c) => [c.id, calendarsStore.colorFor(c.id)]))
    const fromSubscriptions = Object.fromEntries(subscriptionsStore.subscriptions.map((s) => [s.id, s.color]))
    return { ...fromCalendars, ...fromSubscriptions }
  })
  const subscriptionIds = computed(() => new Set(subscriptionsStore.subscriptions.map((s) => s.id)))

  function isSubscriptionEvent(event: CalendarObject): boolean {
    return subscriptionIds.value.has(event.calendarId)
  }

  const calendarReadOnlyMap = computed(() =>
    Object.fromEntries(calendarsStore.calendars.map((c) => [c.id, c.readOnly])),
  )

  // Subscriptions are always read-only (they're not real CalDAV collections);
  // a real calendar can also be read-only if the server's own ACLs say so
  // (Calendar.readOnly, populated via current-user-privilege-set discovery).
  function isReadOnlyEvent(event: CalendarObject): boolean {
    return isSubscriptionEvent(event) || (calendarReadOnlyMap.value[event.calendarId] ?? false)
  }

  function calendarNameFor(calendarId: string): string {
    const calendar = calendarsStore.calendars.find((c) => c.id === calendarId)
    if (calendar) return calendar.displayName
    return subscriptionsStore.subscriptions.find((s) => s.id === calendarId)?.name ?? ''
  }

  return {
    enabledCalendarIds,
    writableEnabledCalendarIds,
    preferredDefaultCalendarId,
    calendarColors,
    isReadOnlyEvent,
    calendarNameFor,
  }
}
