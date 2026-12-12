<script setup lang="ts">
import FullCalendar from '@fullcalendar/vue3'
import type {
  CalendarOptions,
  DateClickInfo,
  DateSelectInfo,
  DatesSetInfo,
  EventClickInfo,
  EventDropInfo,
  EventResizeDoneInfo,
} from '@fullcalendar/vue3'
import dayGridPlugin from '@fullcalendar/vue3/daygrid'
import interactionPlugin from '@fullcalendar/vue3/interaction'
import listPlugin from '@fullcalendar/vue3/list'
import multiMonthPlugin from '@fullcalendar/vue3/multimonth'
import timeGridPlugin from '@fullcalendar/vue3/timegrid'
import classicThemePlugin from '@fullcalendar/vue3/themes/classic'
// v7 no longer injects its own CSS. The palette variables are remapped onto
// the app's theme tokens in the unscoped <style> block below.
import '@fullcalendar/vue3/skeleton.css'
import '@fullcalendar/vue3/themes/classic/theme.css'
import '@fullcalendar/vue3/themes/classic/palette.css'
import type { CalendarObject, EditScope, EventFields, EventShift } from '@yourdav/shared'
import { DateTime } from 'luxon'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppNavSwitcher from '../components/AppNavSwitcher.vue'
import CalendarList from '../components/CalendarList.vue'
import ConflictDialog from '../components/ConflictDialog.vue'
import EventDetailPopover from '../components/EventDetailPopover.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import DuplicateScopeDialog from '../components/DuplicateScopeDialog.vue'
import type { DuplicateScope } from '../components/DuplicateScopeDialog.vue'
import EventEditDialog from '../components/EventEditDialog.vue'
import ImportDialog from '../components/ImportDialog.vue'
import MiniMonth from '../components/MiniMonth.vue'
import PrintView from '../components/PrintView.vue'
import type { PrintEvent } from '../components/PrintView.vue'
import RecurrenceScopeDialog from '../components/RecurrenceScopeDialog.vue'
import SearchBox from '../components/SearchBox.vue'
import SettingsDialog from '../components/SettingsDialog.vue'
import SubscriptionList from '../components/SubscriptionList.vue'
import UndoToast from '../components/UndoToast.vue'
import { api, ApiRequestError } from '../api.js'
import { calendarLocales, currentLocale, t } from '../i18n.js'
import { seriesShift } from '../lib/seriesShift.js'
import { useCalendarsStore } from '../stores/calendars.js'
import { useEventsStore } from '../stores/events.js'
import { useNotificationsStore } from '../stores/notifications.js'
import { useSessionStore } from '../stores/session.js'
import { useSettingsStore } from '../stores/settings.js'
import { useSubscriptionsStore } from '../stores/subscriptions.js'
import { useUndoStore } from '../stores/undo.js'
import { useClipboardStore } from '../stores/clipboard.js'

const listUpcomingView = {
  type: 'list',
  // Agenda rows swap the colored dot for a vertical accent bar to match the
  // block events in the other views.
  listItemEventBeforeClass: 'yc-fc-agenda-bar',
  visibleRange: () => {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setFullYear(end.getFullYear() + 1)
    return { start, end }
  },
}

const session = useSessionStore()
const calendarsStore = useCalendarsStore()
const eventsStore = useEventsStore()
const notificationsStore = useNotificationsStore()
const settingsStore = useSettingsStore()
const subscriptionsStore = useSubscriptionsStore()
const undoStore = useUndoStore()
const clipboardStore = useClipboardStore()

const visibleRange = ref<{ start: string; end: string } | null>(null)
const currentViewType = ref<string | null>(null)
const LIST_UPCOMING_MAX_EVENTS = 100
const errorBanner = ref<string | null>(null)

// The browser prints FullCalendar's own table markup badly (missing grid
// lines, header not aligned to the day columns), so a purpose-built static
// <PrintView> is always mounted (hidden on screen) and swapped in by the
// @media print rules. It's driven entirely by `printContext`, kept current
// from onDatesSet -- so the browser's own Ctrl/Cmd-P works with no JS timing
// (Firefox in particular doesn't reliably flush a reactive change during
// beforeprint).
interface PrintContext {
  mode: 'month' | 'week' | 'day' | 'agenda' | 'year'
  anchor: string
  rangeStart: string
  rangeEnd: string
  title: string
}
const printContext = ref<PrintContext | null>(null)

function viewTypeToMode(type: string): PrintContext['mode'] {
  if (type === 'dayGridMonth') return 'month'
  if (type.startsWith('timeGridWeek') || type === 'dayGridWeek') return 'week'
  if (type.startsWith('timeGridDay') || type === 'dayGridDay') return 'day'
  if (type === 'multiMonthYear') return 'year'
  return 'agenda'
}

function printCalendar(): void {
  window.print()
}

const printEvents = computed<PrintEvent[]>(() =>
  rawVisibleEvents.value.map((e) => ({
    id: `${e.calendarId}:${e.uid}:${e.recurrenceId ?? ''}`,
    title: e.summary,
    start: e.start,
    end: e.end,
    allDay: e.allDay,
    color: e.color ?? calendarColors.value[e.calendarId] ?? '#3b82f6',
  })),
)
// Transient positive feedback (e.g. "Event copied"), auto-clears.
const noticeBanner = ref<string | null>(null)
let noticeTimer: ReturnType<typeof setTimeout> | undefined
function flashNotice(message: string): void {
  noticeBanner.value = message
  if (noticeTimer !== undefined) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (noticeBanner.value = null), 2000)
}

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

const rawVisibleEvents = computed(() => {
  if (!visibleRange.value) return []
  const calendarEvents = eventsStore.eventsFor(enabledCalendarIds.value, visibleRange.value.start, visibleRange.value.end)
  const subscriptionEvents = subscriptionsStore.eventsFor(visibleRange.value.start, visibleRange.value.end)
  return [...calendarEvents, ...subscriptionEvents]
})

watch(rawVisibleEvents, (events) => notificationsStore.scheduleForEvents(events))
// Permission is granted via an explicit user gesture (the "Enable
// notifications" button), typically well after events have already loaded
// -- without this, reminders for whatever's currently visible only start
// working after the next unrelated reload/navigation happens to re-fire
// the watcher above.
watch(
  () => notificationsStore.permission,
  (permission) => {
    if (permission === 'granted') notificationsStore.scheduleForEvents(rawVisibleEvents.value)
  },
)

const listUpcomingEvents = computed(() => {
  return [...rawVisibleEvents.value].sort((a, b) => a.start.localeCompare(b.start)).slice(0, LIST_UPCOMING_MAX_EVENTS)
})

const fullCalendarEvents = computed(() => {
  const events = currentViewType.value === 'listUpcoming' ? listUpcomingEvents.value : rawVisibleEvents.value
  return events.map((e) => ({
    id: `${e.calendarId}:${e.uid}:${e.recurrenceId ?? ''}`,
    title: e.summary,
    // All-day instants are UTC-midnight-anchored calendar dates (see
    // mapper.ts), not real instants in any timezone -- handing FullCalendar
    // the full ISO datetime lets it apply its own (local-zone-by-default)
    // conversion, landing on the previous day in any negative-offset zone.
    // A bare date string sidesteps that entirely.
    start: e.allDay ? e.start.slice(0, 10) : e.start,
    end: e.allDay ? e.end.slice(0, 10) : e.end,
    allDay: e.allDay,
    // FullCalendar v7 replaced backgroundColor/borderColor with a single
    // `color` (surfaced as --fc-event-color) plus `contrastColor` for text.
    color: e.color ?? calendarColors.value[e.calendarId],
    contrastColor: '#fff',
    editable: !isReadOnlyEvent(e),
    extendedProps: { source: e },
  }))
})

async function loadVisibleRange(): Promise<void> {
  if (!visibleRange.value) return
  try {
    await Promise.all([
      enabledCalendarIds.value.length > 0
        ? eventsStore.loadRange(enabledCalendarIds.value, visibleRange.value.start, visibleRange.value.end)
        : Promise.resolve(),
      subscriptionsStore.loadRange(visibleRange.value.start, visibleRange.value.end),
    ])
  } catch {
    // eventsStore.loadRange already commits whatever calendars *did* load
    // successfully (see its own allSettled handling) -- this is purely to
    // surface that some calendar failed, not to discard the rest. Doesn't
    // clobber a more specific error already showing (a background
    // auto-refresh can land while one is up).
    errorBanner.value ??= t('calendar.loadFailed')
  }
}

// The first day of the period the main view is showing (not arg.start,
// which includes leading days from the previous month in a month grid) --
// drives the sidebar mini-month so it follows the main calendar.
const calendarDate = ref<string | null>(null)

function onDatesSet(arg: DatesSetInfo): void {
  currentViewType.value = arg.view.type
  visibleRange.value = { start: arg.start.toISOString(), end: arg.end.toISOString() }
  calendarDate.value = arg.view.currentStart.toISOString()
  printContext.value = {
    mode: viewTypeToMode(arg.view.type),
    anchor: arg.view.currentStart.toISOString(),
    rangeStart: arg.start.toISOString(),
    rangeEnd: arg.end.toISOString(),
    title: arg.view.title,
  }
  void loadVisibleRange()
}

function onMiniMonthNavigate(date: Date): void {
  fullCalendarRef.value?.getApi().gotoDate(date)
}

// --- create / edit dialog state ---

const editingEvent = ref<CalendarObject | null>(null)
const isCreating = ref(false)
const createSlot = ref<{ start: string; end: string; allDay: boolean } | null>(null)
const detailEvent = ref<CalendarObject | null>(null)
const detailPosition = ref<{ x: number; y: number } | null>(null)
const confirmingDelete = ref<CalendarObject | null>(null)

// --- duplicate / copy-paste ---

// A recurring event awaiting the "this occurrence vs whole series" choice.
const duplicateScopeEvent = ref<CalendarObject | null>(null)
// Seeds the create dialog with a pre-filled copy. `event` is the source
// occurrence; `scope` decides whether the repeat rule is carried over.
const duplicateTemplate = ref<{ event: CalendarObject; scope: DuplicateScope } | null>(null)

// The CalendarObject handed to EventEditDialog as its content template --
// a 'single' duplicate/paste strips all recurrence so it lands as a plain
// one-off event.
const duplicateTemplateObject = computed<CalendarObject | null>(() => {
  const tpl = duplicateTemplate.value
  if (!tpl) return null
  return tpl.scope === 'series'
    ? tpl.event
    : { ...tpl.event, rrule: null, rdate: [], isRecurring: false, recurrenceId: null }
})

function requestDuplicate(event: CalendarObject): void {
  if (isReadOnlyEvent(event)) return
  if (event.isRecurring) {
    duplicateScopeEvent.value = event
  } else {
    startDuplicate(event, 'single')
  }
}

function startDuplicate(event: CalendarObject, scope: DuplicateScope): void {
  closeDialogs()
  duplicateTemplate.value = { event, scope }
}

function onDuplicateScopeChosen(scope: DuplicateScope): void {
  const event = duplicateScopeEvent.value
  duplicateScopeEvent.value = null
  if (event) startDuplicate(event, scope)
}

function onDetailDuplicate(): void {
  const event = detailEvent.value
  onDetailClose()
  if (event) requestDuplicate(event)
}

function onEditDuplicate(): void {
  const event = editingEvent.value
  closeDialogs()
  if (event) requestDuplicate(event)
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (!(e.ctrlKey || e.metaKey)) return
  const target = e.target as HTMLElement | null
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
  const key = e.key.toLowerCase()
  if (key === 'c' && detailEvent.value) {
    // Mirror the Duplicate action's guard -- a read-only source (shared
    // calendar or subscription) can't be pasted back anywhere, so don't
    // let it into the clipboard in the first place.
    if (isReadOnlyEvent(detailEvent.value)) return
    clipboardStore.copy(detailEvent.value)
    flashNotice(t('calendar.eventCopied'))
  } else if (key === 'v' && clipboardStore.copied) {
    e.preventDefault()
    // Paste always lands as a one-off, even from a recurring source (the
    // "whole series" path is only offered via the explicit Duplicate action).
    if (isReadOnlyEvent(clipboardStore.copied)) return
    startDuplicate(clipboardStore.copied, 'single')
  }
}

function calendarNameFor(calendarId: string): string {
  const calendar = calendarsStore.calendars.find((c) => c.id === calendarId)
  if (calendar) return calendar.displayName
  return subscriptionsStore.subscriptions.find((s) => s.id === calendarId)?.name ?? ''
}

// A save/delete on a recurring event is deferred behind this until a scope is chosen.
const pendingScopeAction = ref<
  | { kind: 'save'; event: CalendarObject; calendarId: string; fields: EventFields }
  | { kind: 'delete'; event: CalendarObject }
  // A dropped/resized recurring occurrence: the change is left in place until
  // a scope is chosen; cancelling (or a failed save) calls `revert`.
  | {
      kind: 'drop'
      action: 'move' | 'resize'
      event: CalendarObject
      fields: EventFields
      shift: EventShift
      revert: () => void
    }
  | null
>(null)

function onScopeCancel(): void {
  const action = pendingScopeAction.value
  pendingScopeAction.value = null
  if (action?.kind === 'drop') action.revert()
}

function onEventClick(arg: EventClickInfo): void {
  const rect = arg.el.getBoundingClientRect()
  detailEvent.value = arg.event.extendedProps.source as CalendarObject
  detailPosition.value = arg.jsEvent
    ? { x: arg.jsEvent.clientX, y: arg.jsEvent.clientY }
    : { x: rect.left, y: rect.bottom }
}

function onDetailClose(): void {
  detailEvent.value = null
  detailPosition.value = null
}

function onDetailEdit(): void {
  if (detailEvent.value && !isReadOnlyEvent(detailEvent.value)) {
    editingEvent.value = detailEvent.value
  }
  onDetailClose()
}

function onDetailDelete(): void {
  const event = detailEvent.value
  if (!event || isReadOnlyEvent(event)) return
  onDetailClose()
  confirmingDelete.value = event
}

// A single click on a day fires both `dateClick` and `select`. To let a
// double-click open the day view without the create dialog flashing open on
// the first click, the create dialog is opened on a short delay that a
// second click (or a year-view navigation) can cancel.
const DOUBLE_CLICK_MS = 350
const CREATE_DELAY_MS = 250
let pendingCreateTimer: ReturnType<typeof setTimeout> | undefined
let lastDayClick: { date: string; ts: number } | null = null
let lastNavTs = 0

function cancelPendingCreate(): void {
  if (pendingCreateTimer !== undefined) {
    clearTimeout(pendingCreateTimer)
    pendingCreateTimer = undefined
  }
}

function onSelect(arg: DateSelectInfo): void {
  if (writableEnabledCalendarIds.value.length === 0) {
    errorBanner.value = t('calendar.noWritableBanner')
    return
  }
  // The year overview is for navigating, not creating -- onDateClick handles it.
  if (fullCalendarRef.value?.getApi().view.type === 'multiMonthYear') return
  // A double-click just navigated to the day view; don't also open create.
  if (Date.now() - lastNavTs < DOUBLE_CLICK_MS + 100) return

  // For an all-day selection FullCalendar's `start`/`end` are local midnight;
  // toISOString() then rolls them to the previous calendar day in any
  // positive-offset zone (e.g. BST: 2026-09-01 00:00 -> 2026-08-31T23:00Z).
  // `startStr`/`endStr` are already the bare YYYY-MM-DD the dialog wants --
  // the same rollover `dropDateString()` avoids for all-day drag/drop.
  const slot = arg.allDay
    ? { start: arg.startStr, end: arg.endStr, allDay: true }
    : { start: arg.start.toISOString(), end: arg.end.toISOString(), allDay: false }
  cancelPendingCreate()
  pendingCreateTimer = setTimeout(() => {
    pendingCreateTimer = undefined
    createSlot.value = slot
    isCreating.value = true
  }, CREATE_DELAY_MS)
}

function onDateClick(arg: DateClickInfo): void {
  const api = fullCalendarRef.value?.getApi()

  // Year view: a day click zooms into that month rather than creating an event.
  if (api?.view.type === 'multiMonthYear') {
    cancelPendingCreate()
    lastNavTs = Date.now()
    api.changeView('dayGridMonth', arg.date)
    return
  }

  const now = Date.now()
  if (lastDayClick && lastDayClick.date === arg.dateStr && now - lastDayClick.ts < DOUBLE_CLICK_MS) {
    cancelPendingCreate()
    lastDayClick = null
    lastNavTs = now
    api?.changeView('timeGridDay', arg.date)
    return
  }
  lastDayClick = { date: arg.dateStr, ts: now }
}

function closeDialogs(): void {
  // The detail popover sits above every dialog overlay; if it's left open
  // (e.g. the Ctrl-V paste path, which doesn't go through onDetailClose)
  // its Edit button can stack a second dialog on top of the new one.
  detailEvent.value = null
  detailPosition.value = null
  editingEvent.value = null
  isCreating.value = false
  createSlot.value = null
  pendingScopeAction.value = null
  confirmingDelete.value = null
  duplicateScopeEvent.value = null
  duplicateTemplate.value = null
}

async function onCreateSave(calendarId: string, fields: EventFields): Promise<void> {
  closeDialogs()
  try {
    await eventsStore.createEvent(calendarId, fields)
    // Remember where this event landed so 'last-used' mode can default the
    // next new-event dialog to the same calendar.
    settingsStore.setLastUsedCalendarId(calendarId)
    // The reactive `events` option update alone doesn't always make
    // FullCalendar's Vue wrapper repaint the month grid in the same tick --
    // force it explicitly so the new event shows up immediately.
    fullCalendarRef.value?.getApi().refetchEvents()
  } catch (err) {
    errorBanner.value = err instanceof ApiRequestError ? err.message : t('calendar.createFailed')
  }
}

function onEditSave(calendarId: string, fields: EventFields): void {
  const event = editingEvent.value
  if (!event) return
  closeDialogs()

  if (event.isRecurring) {
    pendingScopeAction.value = { kind: 'save', event, calendarId, fields }
  } else {
    void doUpdate(event, fields, 'all', calendarId)
  }
}

function onEditDelete(): void {
  const event = editingEvent.value
  if (!event) return
  closeDialogs()
  confirmingDelete.value = event
}

function onConfirmDelete(): void {
  const event = confirmingDelete.value
  confirmingDelete.value = null
  if (!event) return

  if (event.isRecurring) {
    pendingScopeAction.value = { kind: 'delete', event }
  } else {
    void doDelete(event, 'all')
  }
}

// --- 412 conflict resolution: a dialog-driven edit/delete that loses the
// etag race gets a chance to see what changed and either discard or
// reapply against the fresh etag, rather than the edit just vanishing. ---

type PendingConflict =
  | {
      kind: 'update'
      event: CalendarObject
      fields: EventFields
      scope: EditScope
      calendarId: string
      shift?: EventShift
    }
  | { kind: 'delete'; event: CalendarObject; scope: EditScope }
const pendingConflict = ref<PendingConflict | null>(null)
const conflictServerEvent = ref<CalendarObject | null>(null)
const conflictServerVersion = computed(() => {
  const e = conflictServerEvent.value
  if (!e) return null
  // An all-day instant is a UTC-midnight-anchored calendar date, not a real
  // timezone-bearing instant -- read in the browser's local zone it can land
  // on the previous day in any negative-offset zone (see EventDetailPopover).
  const start = DateTime.fromISO(e.start, { zone: e.allDay ? 'utc' : undefined })
  return {
    title: e.summary || t('common.noTitle'),
    detail: start.toFormat(t(e.allDay ? 'datetime.shortDate' : 'datetime.shortDateTime')),
  }
})

async function doUpdate(
  event: CalendarObject,
  fields: EventFields,
  scope: EditScope,
  calendarId: string = event.calendarId,
  shift?: EventShift,
  onError?: () => void,
): Promise<void> {
  try {
    await eventsStore.updateEvent(event.calendarId, event.uid, {
      href: event.href,
      etag: event.etag,
      fields,
      scope,
      recurrenceId: event.recurrenceId,
      calendarId,
      shift,
    })
    offerEditUndo(event, calendarId, calendarId !== event.calendarId ? 'moved' : 'edited')
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 412) {
      await eventsStore.reloadLastRange()
      conflictServerEvent.value = eventsStore.findEvent(event.calendarId, event.uid, event.recurrenceId) ?? null
      pendingConflict.value = { kind: 'update', event, fields, scope, calendarId, shift }
      return
    }
    onError?.()
    errorBanner.value = err instanceof ApiRequestError ? err.message : t('calendar.saveFailed')
  }
}

async function doDelete(event: CalendarObject, scope: EditScope): Promise<void> {
  // Snapshot the full ICS before deleting so "Undo" can re-create the exact
  // object -- UID, RRULE, EXDATEs and per-occurrence overrides intact --
  // rather than a fresh-UID approximation. If the snapshot fails, the delete
  // still proceeds, just without an undo offer.
  let snapshotIcs: string | null = null
  try {
    snapshotIcs = await api.exportEventIcs(event.calendarId, event.uid, event.href)
  } catch {
    snapshotIcs = null
  }

  try {
    // A partial-scope delete leaves the rewritten series behind (fresh
    // href/etag); Undo needs it to clear the series before restoring the
    // snapshot, or the calendar ends up with two objects sharing the UID.
    const remaining = await eventsStore.deleteEvent(event.calendarId, event.uid, {
      href: event.href,
      etag: event.etag,
      scope,
      recurrenceId: event.recurrenceId,
    })
    if (snapshotIcs) {
      const ics = snapshotIcs
      undoStore.offer(t('undo.message.deleted', { title: event.summary || t('common.noTitle') }), async () => {
        await eventsStore.restoreEvent(event.calendarId, event.uid, ics, remaining)
        fullCalendarRef.value?.getApi().refetchEvents()
      })
    }
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 412) {
      await eventsStore.reloadLastRange()
      conflictServerEvent.value = eventsStore.findEvent(event.calendarId, event.uid, event.recurrenceId) ?? null
      pendingConflict.value = { kind: 'delete', event, scope }
      return
    }
    errorBanner.value = err instanceof ApiRequestError ? err.message : t('calendar.deleteFailed')
  }
}

function onConflictDiscard(): void {
  pendingConflict.value = null
  conflictServerEvent.value = null
}

function onConflictReapply(): void {
  const conflict = pendingConflict.value
  const fresh = conflictServerEvent.value
  pendingConflict.value = null
  conflictServerEvent.value = null
  if (!conflict || !fresh) return

  // Retry against the server's current etag/href -- last-write-wins, not a
  // field-level merge, which is a reasonable v1 scope for a personal
  // calendar app (see the approved plan).
  if (conflict.kind === 'update') {
    void doUpdate(
      { ...conflict.event, etag: fresh.etag, href: fresh.href },
      conflict.fields,
      conflict.scope,
      conflict.calendarId,
      conflict.shift,
    )
  } else {
    void doDelete({ ...conflict.event, etag: fresh.etag, href: fresh.href }, conflict.scope)
  }
}

function onScopeChosen(scope: EditScope): void {
  const action = pendingScopeAction.value
  pendingScopeAction.value = null
  if (!action) return

  if (action.kind === 'save') {
    const shift = scope === 'all' ? seriesShift(action.event, action.fields) : undefined
    void doUpdate(action.event, action.fields, scope, action.calendarId, shift)
  } else if (action.kind === 'drop') {
    void doUpdate(action.event, action.fields, scope, action.event.calendarId, action.shift, action.revert)
  } else {
    void doDelete(action.event, scope)
  }
}

// --- drag / resize: FullCalendar renders the move immediately and calls
// revert() if we report failure, giving true optimistic UX for free. ---

// FullCalendar hands back a Date at local midnight for an all-day event.
// Serialising that with toISOString() in a positive-offset timezone rolls
// it back to the previous day (the server takes the UTC date), so emit a
// bare local YYYY-MM-DD instead -- matching how all-day starts are stored.
function dropDateString(d: Date | null, allDay: boolean, fallback: string): string {
  if (!d) return fallback
  return allDay ? (DateTime.fromJSDate(d).toISODate() ?? fallback) : d.toISOString()
}

// A drop moves an event by `delta` (a FullCalendar Duration). Applying that
// delta to the event's *original* start/end keeps its duration intact. This
// matters for all-day events: FullCalendar reports no `end` for a single-day
// all-day event and an exclusive `end` otherwise, so deriving the new end
// from `arg.event` alone collapses multi-day spans (and turns single-day
// ones into a zero-length / previous-day event).
function shiftAllDay(iso: string, delta: EventDropInfo['delta']): string {
  const moved = DateTime.fromISO(iso).plus({
    years: delta.years ?? 0,
    months: delta.months ?? 0,
    days: delta.days ?? 0,
    milliseconds: delta.milliseconds ?? 0,
  })
  return moved.toISODate() ?? iso.slice(0, 10)
}

function toFields(event: CalendarObject, start: string, end: string): EventFields {
  return {
    summary: event.summary,
    description: event.description,
    location: event.location,
    start,
    end,
    allDay: event.allDay,
    timezone: event.timezone,
    rrule: event.rrule,
    color: event.color,
    alarms: event.alarms,
    rdate: event.rdate,
  }
}

// Offer a short-lived "Undo" for a just-completed edit/move of a
// non-recurring event. `before` is the pre-edit CalendarObject; undo
// re-applies its original fields against the server's *current* etag
// (looked up from the cache, which reloadLastRange has already refreshed
// by the time this runs). Recurring events are skipped -- reverting them
// correctly needs an edit-scope choice, out of scope for this toast.
function offerEditUndo(before: CalendarObject, newCalendarId: string, action: 'edited' | 'moved' | 'resized'): void {
  if (before.isRecurring) return
  const fresh = eventsStore.findEvent(newCalendarId, before.uid, null)
  if (!fresh) return
  const movedCalendars = newCalendarId !== before.calendarId
  undoStore.offer(t(`undo.message.${action}`, { title: before.summary || t('common.noTitle') }), async () => {
    await eventsStore.updateEvent(fresh.calendarId, fresh.uid, {
      href: fresh.href,
      etag: fresh.etag,
      fields: toFields(before, before.start, before.end),
      scope: 'all',
      recurrenceId: null,
      calendarId: movedCalendars ? before.calendarId : undefined,
    })
    fullCalendarRef.value?.getApi().refetchEvents()
  })
}

async function onEventDrop(arg: EventDropInfo): Promise<void> {
  const event = arg.event.extendedProps.source as CalendarObject
  let start: string
  let end: string
  if (event.allDay) {
    start = shiftAllDay(event.start, arg.delta)
    end = shiftAllDay(event.end, arg.delta)
  } else {
    start = dropDateString(arg.event.start, false, event.start)
    end = dropDateString(arg.event.end ?? arg.event.start, false, event.end)
  }
  if (event.isRecurring) {
    // Keep the dragged position on screen while the scope dialog is open;
    // "All" moves the whole series by the drag delta (see EventShift).
    const days = (arg.delta.years ?? 0) * 365 + (arg.delta.months ?? 0) * 30 + (arg.delta.days ?? 0)
    pendingScopeAction.value = {
      kind: 'drop',
      action: 'move',
      event,
      fields: toFields(event, start, end),
      shift: { days, milliseconds: arg.delta.milliseconds ?? 0 },
      revert: arg.revert,
    }
    return
  }
  try {
    await eventsStore.updateEvent(event.calendarId, event.uid, {
      href: event.href,
      etag: event.etag,
      fields: toFields(event, start, end),
      scope: 'all',
      recurrenceId: event.recurrenceId,
    })
    offerEditUndo(event, event.calendarId, 'moved')
  } catch (err) {
    arg.revert()
    errorBanner.value = err instanceof ApiRequestError ? err.message : t('calendar.moveFailed')
    await eventsStore.reloadLastRange()
  }
}

async function onEventResize(arg: EventResizeDoneInfo): Promise<void> {
  const event = arg.event.extendedProps.source as CalendarObject
  const start = dropDateString(arg.event.start, event.allDay, event.start)
  // For an all-day event with no reported end (single-day), the exclusive
  // DTEND is the day after the start, not the start itself.
  const endDate =
    arg.event.end ??
    (event.allDay && arg.event.start
      ? DateTime.fromJSDate(arg.event.start).plus({ days: 1 }).toJSDate()
      : arg.event.start)
  const end = dropDateString(endDate, event.allDay, event.end)
  if (event.isRecurring) {
    // Only the duration changes: a zero shift tells "All" to keep the series
    // start and take the new length from `fields` (see EventShift).
    pendingScopeAction.value = {
      kind: 'drop',
      action: 'resize',
      event,
      fields: toFields(event, start, end),
      shift: { days: 0, milliseconds: 0 },
      revert: arg.revert,
    }
    return
  }
  try {
    await eventsStore.updateEvent(event.calendarId, event.uid, {
      href: event.href,
      etag: event.etag,
      fields: toFields(event, start, end),
      scope: 'all',
      recurrenceId: event.recurrenceId,
    })
    offerEditUndo(event, event.calendarId, 'resized')
  } catch (err) {
    arg.revert()
    errorBanner.value = err instanceof ApiRequestError ? err.message : t('calendar.resizeFailed')
    await eventsStore.reloadLastRange()
  }
}

const calendarOptions = computed<CalendarOptions>(() => ({
  plugins: [classicThemePlugin, dayGridPlugin, timeGridPlugin, interactionPlugin, listPlugin, multiMonthPlugin],
  locales: calendarLocales.value,
  locale: currentLocale(),
  initialView: settingsStore.defaultView,
  views: {
    listUpcoming: listUpcomingView,
  },
  headerToolbar: {
    left: 'prev,next today',
    center: 'title',
    right: 'multiMonthYear,dayGridMonth,timeGridWeek,timeGridDay,listUpcoming',
  },
  // v7 dropped the top-level/per-view `buttonText`; labels live in `buttons`.
  buttons: {
    multiMonthYear: { text: t('calendar.year') },
    listUpcoming: { text: t('calendar.agenda') },
  },
  // The agenda view has nothing to show for an empty range -- spell that
  // out rather than leaving a bare gap.
  noEventsText: t('common.noEventsInRange'),
  height: '100%',
  expandRows: true,
  dayMaxEventRows: true,
  firstDay: settingsStore.firstDay,
  weekends: settingsStore.showWeekends,
  weekNumbers: settingsStore.weekNumbers,
  nowIndicator: settingsStore.nowIndicator,
  scrollTime: `${String(settingsStore.scrollHour).padStart(2, '0')}:00:00`,
  slotHeaderFormat: {
    hour: 'numeric',
    minute: '2-digit',
    hour12: settingsStore.timeFormat === '12h',
  },
  eventTimeFormat: {
    hour: 'numeric',
    minute: '2-digit',
    hour12: settingsStore.timeFormat === '12h',
  },
  // v7 renders hashed atomic class names, so the old .fc-* selectors are
  // gone -- these hooks attach our own classes (joined with the theme's)
  // for the overrides in the unscoped <style> block.
  toolbarTitleClass: 'yc-fc-title',
  buttonClass: (b) => ['yc-fc-button', b.isSelected && 'yc-fc-button-active'].filter(Boolean).join(' '),
  dayHeaderInnerClass: 'yc-fc-day-header',
  dayCellTopInnerClass: (d) => (d.isToday ? 'yc-fc-day-number yc-fc-today' : 'yc-fc-day-number'),
  eventClass: 'yc-fc-event',
  // Row events are the full-width bars: all-day events and timed events that
  // span several days. Single-day timed events stay as dot + text list items.
  rowEventClass: 'yc-fc-event-block',
  rowEventInnerClass: 'yc-fc-event-block-inner',
  // Timed events in the week/day columns get the same treatment.
  columnEventClass: 'yc-fc-event-block',
  columnEventInnerClass: 'yc-fc-event-block-inner',
  slotHeaderInnerClass: 'yc-fc-slot-label',
  editable: true,
  selectable: true,
  events: fullCalendarEvents.value,
  datesSet: onDatesSet,
  eventClick: onEventClick,
  select: onSelect,
  dateClick: onDateClick,
  eventDrop: onEventDrop,
  eventResize: onEventResize,
}))

async function onLogout(): Promise<void> {
  await session.logout()
  window.location.href = '/login'
}

function onNewEventClick(): void {
  if (writableEnabledCalendarIds.value.length === 0) {
    errorBanner.value = t('calendar.noWritableBanner')
    return
  }
  const start = new Date()
  start.setMinutes(0, 0, 0)
  start.setHours(start.getHours() + 1)
  const end = new Date(start.getTime() + settingsStore.defaultEventLength * 60 * 1000)
  createSlot.value = { start: start.toISOString(), end: end.toISOString(), allDay: false }
  isCreating.value = true
}

const fullCalendarRef = ref<InstanceType<typeof FullCalendar> | null>(null)
const calendarCardRef = ref<HTMLElement | null>(null)

function findDayCellRect(dateIso: string): DOMRect | null {
  const dateStr = DateTime.fromISO(dateIso).toFormat('yyyy-LL-dd')
  // FullCalendar tags each day/column with data-date="yyyy-LL-dd" in every
  // view (dayGrid, timeGrid) -- this exists as soon as the grid itself
  // renders, well before that date's events have necessarily finished
  // loading, so it's a reliable anchor right after gotoDate().
  const cell = calendarCardRef.value?.querySelector<HTMLElement>(`[data-date="${dateStr}"]`)
  return cell?.getBoundingClientRect() ?? null
}

function onSearchSelect(event: CalendarObject): void {
  fullCalendarRef.value?.getApi().gotoDate(event.start)
  // gotoDate() triggers FullCalendar's own internal reflow/scroll, and the
  // popover closes itself on any scroll (so a stale-positioned popover
  // can't linger after the page scrolls elsewhere) -- opening it in the
  // same tick means it would see that reflow and immediately close again.
  // Wait a beat for the navigation to settle first.
  window.setTimeout(() => {
    detailEvent.value = event
    const rect = findDayCellRect(event.start)
    detailPosition.value = rect
      ? { x: rect.left, y: rect.top }
      : { x: Math.max(320, window.innerWidth / 2 - 150), y: 140 }
  }, 50)
}

const showImportDialog = ref(false)
const showSettingsDialog = ref(false)

function onImported(): void {
  // ImportDialog closes itself on a fully successful import; after a partial
  // failure it stays open to show its "Imported N of M events" text.
  void eventsStore.reloadLastRange()
}

// Pick up changes made from other clients (phone, another tab) without a
// manual reload: re-check whenever the tab comes back into view, and
// periodically while it stays visible. Non-forced, so eventsStore's own
// FRESH_MS window stops this from refetching a range loaded moments ago.
const AUTO_REFRESH_MS = 5 * 60 * 1000
let autoRefreshTimer: ReturnType<typeof setInterval> | undefined

// Also re-reads the calendar list itself, so a calendar the owner renamed (or
// shared/unshared) shows up for a recipient without a manual reload.
function refreshInBackground(): void {
  void calendarsStore.load().catch(() => {})
  void loadVisibleRange()
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') refreshInBackground()
}

onMounted(async () => {
  window.addEventListener('keydown', onGlobalKeydown)
  document.addEventListener('visibilitychange', onVisibilityChange)
  autoRefreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshInBackground()
  }, AUTO_REFRESH_MS)
  void subscriptionsStore.init()
  await calendarsStore.load()
  await loadVisibleRange()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (autoRefreshTimer !== undefined) clearInterval(autoRefreshTimer)
  if (noticeTimer !== undefined) clearTimeout(noticeTimer)
})

// A calendar created (or toggled on) after the initial load has never had
// its event range fetched -- loadVisibleRange is otherwise only triggered
// by FullCalendar's onDatesSet, and reloadLastRange() (used after
// create/update/delete) replays the stale calendar-id list captured before
// this calendar existed, so it would silently never appear.
watch(enabledCalendarIds, (ids, oldIds) => {
  if (ids.length !== oldIds.length || ids.some((id, i) => id !== oldIds[i])) {
    void loadVisibleRange()
  }
})

// Same problem for subscriptions: SubscriptionList.vue's "Add" just pushes
// into subscriptionsStore's local list -- nothing calls loadRange for the
// new subscription's events until the next date navigation, so a newly
// added (or re-enabled) subscription silently shows no events.
const enabledSubscriptionIds = computed(() =>
  subscriptionsStore.subscriptions.filter((s) => subscriptionsStore.enabled[s.id]).map((s) => `${s.id}|${s.url}`),
)
watch(enabledSubscriptionIds, (ids, oldIds) => {
  if (ids.length !== oldIds.length || ids.some((id, i) => id !== oldIds[i])) {
    void loadVisibleRange()
  }
})
</script>

<template>
  <div class="layout">
    <aside class="sidebar">
      <AppNavSwitcher />

      <SearchBox @select="onSearchSelect" />

      <div class="sidebar__actions">
        <button
          class="btn btn-primary sidebar__new"
          :disabled="writableEnabledCalendarIds.length === 0"
          :title="writableEnabledCalendarIds.length === 0 ? $t('calendar.noWritable') : undefined"
          @click="onNewEventClick"
        >
          <span aria-hidden="true">+</span> {{ $t('calendar.new') }}
        </button>
        <button class="btn btn-secondary sidebar__import" :title="$t('calendar.importTitle')" @click="showImportDialog = true">
          {{ $t('calendar.import') }}
        </button>
        <button
          class="btn btn-secondary sidebar__print"
          :title="$t('calendar.printTitle')"
          @click="printCalendar"
        >
          {{ $t('calendar.print') }}
        </button>
      </div>

      <MiniMonth
        :first-day="settingsStore.firstDay"
        :focus-date="calendarDate"
        @navigate="onMiniMonthNavigate"
      />

      <CalendarList />

      <SubscriptionList />

      <button
        v-if="notificationsStore.permission === 'default'"
        type="button"
        class="btn btn-ghost sidebar__reminders-btn"
        @click="notificationsStore.requestPermission()"
      >
        🔔 {{ $t('calendar.enableNotifications') }}
      </button>
      <p v-else-if="notificationsStore.permission === 'denied'" class="sidebar__reminders-note">
        🔕 {{ $t('calendar.notificationsBlocked') }}
      </p>

      <div class="sidebar__user">
        <div class="sidebar__username-row">
          <span class="sidebar__avatar">{{ (session.info?.username ?? '?').slice(0, 1).toUpperCase() }}</span>
          <span class="sidebar__username">{{ session.info?.username }}</span>
        </div>
        <div class="sidebar__user-actions">
          <button
            type="button"
            class="btn btn-ghost sidebar__settings-btn"
            :title="$t('settings.title')"
            @click="showSettingsDialog = true"
          >
            <span aria-hidden="true">⚙️</span> {{ $t('settings.title') }}
          </button>
          <button class="btn btn-ghost sidebar__signout" @click="onLogout">{{ $t('common.signOut') }}</button>
        </div>
      </div>
    </aside>
    <main class="main">
      <Transition name="banner">
        <p v-if="errorBanner" class="error-banner" @click="errorBanner = null">{{ errorBanner }}</p>
      </Transition>
      <Transition name="banner">
        <p v-if="noticeBanner" class="notice-banner">{{ noticeBanner }}</p>
      </Transition>
      <div ref="calendarCardRef" class="calendar-card">
        <FullCalendar ref="fullCalendarRef" :options="calendarOptions" />
      </div>
    </main>

    <PrintView
      v-if="printContext"
      class="print-only"
      :mode="printContext.mode"
      :anchor="printContext.anchor"
      :range-start="printContext.rangeStart"
      :range-end="printContext.rangeEnd"
      :title="printContext.title"
      :week-start="settingsStore.firstDay"
      :events="printEvents"
    />

    <EventDetailPopover
      v-if="detailEvent && detailPosition"
      :event="detailEvent"
      :color="calendarColors[detailEvent.calendarId]"
      :calendar-name="calendarNameFor(detailEvent.calendarId)"
      :x="detailPosition.x"
      :y="detailPosition.y"
      :read-only="isReadOnlyEvent(detailEvent)"
      @edit="onDetailEdit"
      @delete="onDetailDelete"
      @duplicate="onDetailDuplicate"
      @close="onDetailClose"
    />

    <ImportDialog
      v-if="showImportDialog"
      :calendars="calendarsStore.calendars"
      @imported="onImported"
      @close="showImportDialog = false"
    />

    <SettingsDialog v-if="showSettingsDialog" @close="showSettingsDialog = false" />

    <EventEditDialog
      v-if="editingEvent"
      :event="editingEvent"
      :calendars="calendarsStore.calendars"
      :default-calendar-id="editingEvent.calendarId"
      @save="onEditSave"
      @remove="onEditDelete"
      @duplicate="onEditDuplicate"
      @close="closeDialogs"
    />

    <EventEditDialog
      v-if="isCreating && createSlot"
      :event="null"
      :calendars="calendarsStore.calendars"
      :default-calendar-id="preferredDefaultCalendarId"
      :initial-start="createSlot.start"
      :initial-end="createSlot.end"
      :initial-all-day="createSlot.allDay"
      @save="onCreateSave"
      @close="closeDialogs"
    />

    <EventEditDialog
      v-if="duplicateTemplate && duplicateTemplateObject"
      :event="null"
      :calendars="calendarsStore.calendars"
      :default-calendar-id="duplicateTemplate.event.calendarId"
      :initial-start="duplicateTemplate.event.start"
      :initial-end="duplicateTemplate.event.end"
      :initial-all-day="duplicateTemplate.event.allDay"
      :template="duplicateTemplateObject"
      @save="onCreateSave"
      @close="closeDialogs"
    />

    <DuplicateScopeDialog
      v-if="duplicateScopeEvent"
      :summary="duplicateScopeEvent.summary"
      @choose="onDuplicateScopeChosen"
      @cancel="duplicateScopeEvent = null"
    />

    <ConfirmDialog
      v-if="confirmingDelete"
      :title="$t('calendar.confirmDeleteTitle')"
      :message="$t('calendar.confirmDeleteMessage', { title: confirmingDelete.summary || $t('common.noTitle') })"
      @confirm="onConfirmDelete"
      @cancel="confirmingDelete = null"
    />

    <RecurrenceScopeDialog
      v-if="pendingScopeAction"
      :action="pendingScopeAction.kind === 'save' ? 'save' : pendingScopeAction.kind === 'drop' ? pendingScopeAction.action : 'delete'"
      @choose="onScopeChosen"
      @cancel="onScopeCancel"
    />

    <ConflictDialog
      v-if="pendingConflict"
      :kind="pendingConflict.kind"
      noun="event"
      :server-version="conflictServerVersion"
      :attempted-summary="pendingConflict.kind === 'update' ? pendingConflict.fields.summary : ''"
      @discard="onConflictDiscard"
      @reapply="onConflictReapply"
    />

    <UndoToast @error="errorBanner = $event" />
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  height: 100vh;
  background: var(--color-bg);
}
.sidebar {
  width: 256px;
  flex-shrink: 0;
  padding: 1.25rem 1rem;
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  overflow-y: auto;
}
/* Longer translations don't fit on one row, so the buttons wrap. "New" takes
   nearly all the spare width; a button left on its own row fills it. */
.sidebar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.sidebar__new {
  flex: 999 0 auto;
  font-size: 0.88rem;
  padding-inline: 0.7rem;
}
.sidebar__import,
.sidebar__print {
  flex: 1 0 auto;
  font-size: 0.85rem;
  padding: 0.5rem 0.7rem;
}
.sidebar__brand {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--color-primary);
  font-weight: 600;
  font-size: 0.95rem;
  padding: 0 0.25rem;
}
.sidebar__new span {
  font-size: 1.05rem;
  line-height: 1;
}
.sidebar__reminders-btn {
  font-size: 0.78rem;
  color: var(--color-text-faint);
  justify-content: flex-start;
  padding: 0.3rem 0.25rem;
}
.sidebar__reminders-note {
  margin: 0;
  padding: 0 0.25rem;
  font-size: 0.75rem;
  color: var(--color-text-faint);
}
.sidebar__user {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.6rem 0.25rem 0;
  border-top: 1px solid var(--color-border);
  font-size: 0.85rem;
}
.sidebar__username-row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  width: 100%;
  justify-content: flex-start;
  padding: 0.3rem 0.35rem;
}
.sidebar__avatar {
  width: 1.6rem;
  height: 1.6rem;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-weight: 600;
  font-size: 0.75rem;
}
.sidebar__username {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.85rem;
  color: var(--color-text-muted);
}
.sidebar__user-actions {
  display: flex;
  /* "Sign out" drops to its own row when a translation is too long. */
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.sidebar__settings-btn {
  padding: 0.3rem 0.5rem;
  font-size: 0.78rem;
  flex-shrink: 0;
}
.sidebar__signout {
  padding: 0.3rem 0.5rem;
  font-size: 0.8rem;
  flex-shrink: 0;
  margin-left: auto;
}
.main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
}
.calendar-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  padding: 1rem;
}
.calendar-card :deep(.fc) {
  flex: 1;
  min-height: 0;
}
.error-banner {
  background: var(--color-danger-soft);
  color: var(--color-danger);
  padding: 0.6rem 0.9rem;
  border-radius: var(--radius-sm);
  margin: 0 0 0.85rem;
  cursor: pointer;
  font-size: 0.85rem;
}
.notice-banner {
  background: var(--color-primary-soft);
  color: var(--color-primary);
  padding: 0.6rem 0.9rem;
  border-radius: var(--radius-sm);
  margin: 0 0 0.85rem;
  font-size: 0.85rem;
}
.banner-enter-active,
.banner-leave-active {
  transition:
    opacity 0.15s ease,
    transform 0.15s ease;
}
.banner-enter-from,
.banner-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>

<style>
/* FullCalendar theme overrides -- unscoped since FullCalendar renders its
   own markup (and its popovers / drag mirror under <body>) outside Vue's
   scoping attribute reach. The classic palette is remapped onto the app's
   tokens, which already switch on <html data-theme>, so dark mode follows
   without setting FullCalendar's own colorScheme option. :root:root outranks
   palette.css's :root regardless of stylesheet order. */
:root:root {
  --fc-classic-button: var(--color-surface);
  --fc-classic-button-border: var(--color-border-strong);
  --fc-classic-button-strong: var(--color-primary);
  --fc-classic-button-strong-border: var(--color-primary);
  --fc-classic-button-outline: var(--color-primary-soft);
  --fc-classic-button-foreground: var(--color-text);
  --fc-classic-primary: var(--color-primary);
  --fc-classic-primary-foreground: #fff;
  --fc-classic-highlight: color-mix(in srgb, var(--color-primary) 18%, transparent);
  --fc-classic-today: var(--color-primary-soft);
  --fc-classic-now: var(--color-danger);
  --fc-classic-background: var(--color-surface);
  --fc-classic-faint: var(--color-surface-hover);
  --fc-classic-muted: var(--color-surface-hover);
  --fc-classic-strong: var(--color-border-strong);
  --fc-classic-foreground: var(--color-text);
  --fc-classic-faint-foreground: var(--color-text-faint);
  --fc-classic-muted-foreground: var(--color-text-muted);
  --fc-classic-border: var(--color-border);
  --fc-classic-strong-border: var(--color-border-strong);
}
.calendar-card {
  font-family: var(--font-sans);
}
.calendar-card .yc-fc-title {
  font-size: 1.05rem;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.calendar-card .yc-fc-button {
  background: var(--color-surface);
  border: 1px solid var(--color-border-strong);
  color: var(--color-text);
  box-shadow: none;
  text-transform: capitalize;
  font-weight: 500;
  padding: 0.35rem 0.7rem;
}
.calendar-card .yc-fc-button:hover {
  background: var(--color-surface-hover);
  color: var(--color-text);
}
.calendar-card .yc-fc-button:focus-visible {
  box-shadow: 0 0 0 3px var(--color-primary-soft);
}
.calendar-card .yc-fc-button.yc-fc-button-active,
.calendar-card .yc-fc-button:not(:disabled):active {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: white;
}
.calendar-card .yc-fc-button:disabled {
  opacity: 0.5;
}
.calendar-card .yc-fc-day-header {
  color: var(--color-text-muted);
  font-weight: 500;
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding: 0.5rem 0;
}
.calendar-card .yc-fc-day-number {
  color: var(--color-text-muted);
  font-size: 0.82rem;
  padding: 0.4rem;
}
.calendar-card .yc-fc-day-number.yc-fc-today {
  color: var(--color-primary);
  font-weight: 600;
}
.calendar-card .yc-fc-event {
  border-radius: 5px;
  font-size: 0.82rem;
  font-weight: 600;
}
/* Block events (all-day, multi-day and week/day columns): a tinted fill with
   a solid accent bar and normal text, rather than a saturated block with
   white text -- much easier to read, especially on light calendar colors. */
.calendar-card .yc-fc-event-block {
  background-color: color-mix(in srgb, var(--fc-event-color) 24%, var(--color-surface));
}
.calendar-card .yc-fc-event-block::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 6px;
  background: var(--fc-event-color);
  border-radius: 4px 0 0 4px;
  pointer-events: none;
}
.calendar-card .yc-fc-event-block-inner {
  padding-left: 12px;
}
.calendar-card .yc-fc-event-block,
.calendar-card .yc-fc-event-block * {
  color: var(--color-text);
}
.calendar-card .yc-fc-agenda-bar {
  width: 5px;
  height: 1.3em;
  border-radius: 3px;
  background: var(--fc-event-color);
}
.calendar-card .yc-fc-slot-label {
  color: var(--color-text-faint);
  font-size: 0.75rem;
}

/* --- Print --- the live FullCalendar prints its own table markup badly
   (missing grid lines, header not aligned to the day columns), so while
   printing the app renders a purpose-built static <PrintView> instead and
   this block hides everything else. Unscoped so it reaches the teleported
   toast/popover and PrintView's host element. */
.print-only {
  display: none;
}
@media print {
  body,
  #app,
  .layout {
    display: block !important;
    height: auto !important;
    overflow: visible !important;
  }
  .sidebar,
  .main,
  .undo-toast,
  .popover,
  .overlay {
    display: none !important;
  }
  .print-only {
    display: block !important;
  }
  @page {
    size: landscape;
    margin: 1cm;
  }
}
</style>
