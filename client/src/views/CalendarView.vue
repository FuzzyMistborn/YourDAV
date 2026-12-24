<script setup lang="ts">
import FullCalendar from '@fullcalendar/vue3'
import type { CalendarOptions, DateClickInfo, DateSelectInfo, DatesSetInfo, EventClickInfo } from '@fullcalendar/vue3'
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
import type { CalendarObject } from '@yourdav/shared'
import { DateTime } from 'luxon'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CalendarSidebar from '../components/calendar/CalendarSidebar.vue'
import EventDialogs from '../components/calendar/EventDialogs.vue'
import PrintView from '../components/PrintView.vue'
import type { PrintEvent } from '../components/PrintView.vue'
import UndoToast from '../components/UndoToast.vue'
import { useCalendarLookup } from '../composables/useCalendarLookup.js'
import type { QuickAddResult } from '../lib/quickAdd.js'
import { calendarLocales, currentLocale, t } from '../i18n.js'
import { useCalendarsStore } from '../stores/calendars.js'
import { useEventsStore } from '../stores/events.js'
import { useNotificationsStore } from '../stores/notifications.js'
import { useSettingsStore } from '../stores/settings.js'
import { useSubscriptionsStore } from '../stores/subscriptions.js'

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

const calendarsStore = useCalendarsStore()
const eventsStore = useEventsStore()
const notificationsStore = useNotificationsStore()
const settingsStore = useSettingsStore()
const subscriptionsStore = useSubscriptionsStore()
const { enabledCalendarIds, writableEnabledCalendarIds, calendarColors, isReadOnlyEvent } = useCalendarLookup()
const dialogs = ref<InstanceType<typeof EventDialogs> | null>(null)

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

function refetchEvents(): void {
  fullCalendarRef.value?.getApi().refetchEvents()
}

function onMiniMonthNavigate(date: Date): void {
  fullCalendarRef.value?.getApi().gotoDate(date)
}

function onEventClick(arg: EventClickInfo): void {
  const rect = arg.el.getBoundingClientRect()
  dialogs.value?.showDetail(
    arg.event.extendedProps.source as CalendarObject,
    arg.jsEvent ? { x: arg.jsEvent.clientX, y: arg.jsEvent.clientY } : { x: rect.left, y: rect.bottom },
  )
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
    dialogs.value?.create(slot)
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
  eventDrop: (arg) => void dialogs.value?.onEventDrop(arg),
  eventResize: (arg) => void dialogs.value?.onEventResize(arg),
}))

function onNewEventClick(): void {
  if (writableEnabledCalendarIds.value.length === 0) {
    errorBanner.value = t('calendar.noWritableBanner')
    return
  }
  const start = new Date()
  start.setMinutes(0, 0, 0)
  start.setHours(start.getHours() + 1)
  const end = new Date(start.getTime() + settingsStore.defaultEventLength * 60 * 1000)
  dialogs.value?.create({ start: start.toISOString(), end: end.toISOString(), allDay: false })
}

// Opens the create dialog filled in, so what was read from the text can be
// checked (and the calendar chosen) before anything is saved.
function onQuickAdd(result: QuickAddResult): void {
  dialogs.value?.create(result)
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
    const rect = findDayCellRect(event.start)
    dialogs.value?.showDetail(
      event,
      rect ? { x: rect.left, y: rect.top } : { x: Math.max(320, window.innerWidth / 2 - 150), y: 140 },
    )
  }, 50)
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
  document.addEventListener('visibilitychange', onVisibilityChange)
  autoRefreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshInBackground()
  }, AUTO_REFRESH_MS)
  void subscriptionsStore.init()
  await calendarsStore.load()
  await loadVisibleRange()
})

onBeforeUnmount(() => {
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
    <CalendarSidebar
      :can-create="writableEnabledCalendarIds.length > 0"
      :focus-date="calendarDate"
      @new-event="onNewEventClick"
      @quick-add="onQuickAdd"
      @navigate="onMiniMonthNavigate"
      @search-select="onSearchSelect"
    />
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

    <EventDialogs ref="dialogs" :refetch="refetchEvents" @error="errorBanner = $event" @notice="flashNotice" />

    <UndoToast @error="errorBanner = $event" />
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  height: 100vh;
  background: var(--color-bg);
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

<!-- Unscoped: FullCalendar's markup is out of scoped styles' reach. -->
<style src="../styles/calendar.css"></style>
