<script setup lang="ts">
import type { EventDropInfo, EventResizeDoneInfo } from '@fullcalendar/vue3'
import type { CalendarObject, EditScope, EventFields, EventShift } from '@yourdav/shared'
import { DateTime } from 'luxon'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api, ApiRequestError } from '../../api.js'
import { useCalendarLookup } from '../../composables/useCalendarLookup.js'
import { t } from '../../i18n.js'
import { deltaDays, dropDateString, shiftAllDay, toFields } from '../../lib/eventFields.js'
import { seriesShift } from '../../lib/seriesShift.js'
import { useCalendarsStore } from '../../stores/calendars.js'
import { useClipboardStore } from '../../stores/clipboard.js'
import { useEventsStore } from '../../stores/events.js'
import { useSettingsStore } from '../../stores/settings.js'
import { useUndoStore } from '../../stores/undo.js'
import ConfirmDialog from '../ConfirmDialog.vue'
import ConflictDialog from '../ConflictDialog.vue'
import DuplicateScopeDialog from '../DuplicateScopeDialog.vue'
import type { DuplicateScope } from '../DuplicateScopeDialog.vue'
import EventDetailPopover from '../EventDetailPopover.vue'
import EventEditDialog from '../EventEditDialog.vue'
import RecurrenceScopeDialog from '../RecurrenceScopeDialog.vue'

/**
 * Everything that happens to an event once it's picked: the detail popover,
 * the create/edit/duplicate dialogs, delete, drag and resize, the scope and
 * conflict questions, and the writes behind them.
 */
const props = defineProps<{
  /** Makes the calendar grid repaint after a write. */
  refetch: () => void
}>()
const emit = defineEmits<{ error: [message: string]; notice: [message: string] }>()

/** When a new event is, and its title if already known (quick add). */
interface CreateSlot {
  start: string
  end: string
  allDay: boolean
  summary?: string
}

const calendarsStore = useCalendarsStore()
const clipboardStore = useClipboardStore()
const eventsStore = useEventsStore()
const settingsStore = useSettingsStore()
const undoStore = useUndoStore()
const { preferredDefaultCalendarId, calendarColors, isReadOnlyEvent, calendarNameFor } = useCalendarLookup()

const editingEvent = ref<CalendarObject | null>(null)
const isCreating = ref(false)
const createSlot = ref<CreateSlot | null>(null)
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
    emit('notice', t('calendar.eventCopied'))
  } else if (key === 'v' && clipboardStore.copied) {
    e.preventDefault()
    // Paste always lands as a one-off, even from a recurring source (the
    // "whole series" path is only offered via the explicit Duplicate action).
    if (isReadOnlyEvent(clipboardStore.copied)) return
    startDuplicate(clipboardStore.copied, 'single')
  }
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
    props.refetch()
  } catch (err) {
    emit('error', err instanceof ApiRequestError ? err.message : t('calendar.createFailed'))
  }
}

/**
 * Whether there is a "this one or all of them?" to ask. A search hit for a
 * series with every occurrence deleted names none, so it can only mean the
 * whole series.
 */
function needsScope(event: CalendarObject): boolean {
  return event.isRecurring && event.recurrenceId !== null
}

function onEditSave(calendarId: string, fields: EventFields): void {
  const event = editingEvent.value
  if (!event) return
  closeDialogs()

  if (needsScope(event)) {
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

  if (needsScope(event)) {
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
    emit('error', err instanceof ApiRequestError ? err.message : t('calendar.saveFailed'))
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
        props.refetch()
      })
    }
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 412) {
      await eventsStore.reloadLastRange()
      conflictServerEvent.value = eventsStore.findEvent(event.calendarId, event.uid, event.recurrenceId) ?? null
      pendingConflict.value = { kind: 'delete', event, scope }
      return
    }
    emit('error', err instanceof ApiRequestError ? err.message : t('calendar.deleteFailed'))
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
    props.refetch()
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
  if (needsScope(event)) {
    // Keep the dragged position on screen while the scope dialog is open;
    // "All" moves the whole series by the drag delta (see EventShift).
    pendingScopeAction.value = {
      kind: 'drop',
      action: 'move',
      event,
      fields: toFields(event, start, end),
      shift: { days: deltaDays(arg.delta), milliseconds: arg.delta.milliseconds ?? 0 },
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
    emit('error', err instanceof ApiRequestError ? err.message : t('calendar.moveFailed'))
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
  if (needsScope(event)) {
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
    emit('error', err instanceof ApiRequestError ? err.message : t('calendar.resizeFailed'))
    await eventsStore.reloadLastRange()
  }
}

function showDetail(event: CalendarObject, position: { x: number; y: number }): void {
  detailEvent.value = event
  detailPosition.value = position
}

function create(slot: CreateSlot): void {
  closeDialogs()
  createSlot.value = slot
  isCreating.value = true
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown))

defineExpose({ showDetail, create, onEventDrop, onEventResize })
</script>

<template>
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
    :initial-summary="createSlot.summary"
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
</template>
