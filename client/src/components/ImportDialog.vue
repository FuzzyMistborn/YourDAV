<script setup lang="ts">
import { type Calendar, cssColorHex, type ImportPreview, type ImportPreviewEvent, normalizeHex } from '@yourdav/shared'
import { DateTime } from 'luxon'
import { computed, reactive, ref } from 'vue'
import { api, ApiRequestError } from '../api.js'
import { t } from '../i18n.js'
import { useCalendarsStore } from '../stores/calendars.js'

const calendarsStore = useCalendarsStore()

// Sentinel <select> value: create a calendar from the file's X-WR-CALNAME
// (or its filename) instead of importing into an existing one.
const NEW_CALENDAR = ''

/** The calendar-level lines: everything before the first component. */
function calendarHeader(ics: string): string {
  return ics.replace(/\r?\n[ \t]/g, '').split(/^BEGIN:(?!VCALENDAR)/m)[0]!
}

function headerValue(header: string, name: string): string | null {
  return new RegExp(`^${name}(?:;[^:\r\n]*)?:(.*)$`, 'im').exec(header)?.[1]?.trim() || null
}

// NAME and COLOR are RFC 7986; the X- forms are what came before them.
function calendarNameFromIcs(ics: string, fallback: string): string {
  const header = calendarHeader(ics)
  const name = (headerValue(header, 'NAME') ?? headerValue(header, 'X-WR-CALNAME'))
    ?.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c))
    .trim()
  return name || fallback
}

// The X- forms come first as they're exact (#RRGGBB or #RRGGBBAA), where COLOR
// is only a colour name. <input type="color"> only takes #rrggbb.
function calendarColorFromIcs(ics: string): string | null {
  const header = calendarHeader(ics)
  const exact = headerValue(header, 'X-APPLE-CALENDAR-COLOR') ?? headerValue(header, 'X-WR-CALCOLOR')
  const named = headerValue(header, 'COLOR')
  return (exact && normalizeHex(exact)) || (named && cssColorHex(named)) || null
}

const props = defineProps<{
  calendars: Calendar[]
}>()

const emit = defineEmits<{ imported: []; close: [] }>()

// A read-only calendar would 403 on every event in the file with no useful
// error surfaced (see importIcs's partial-failure handling) -- don't offer
// it as an import target at all.
const writableCalendars = computed(() => props.calendars.filter((c) => !c.readOnly))

// A new calendar by default; importing into the calendar the file is named
// after (e.g. the one a previous import of it made) is preselected instead,
// so that what is already there shows up as duplicates.
const calendarId = ref(NEW_CALENDAR)
// Same default as the sidebar's new-calendar swatch (CalendarList.vue).
const newColor = ref('#0082c9')
const file = ref<File | null>(null)
const submitting = ref(false)
const error = ref<string | null>(null)
const resultText = ref<string | null>(null)

const reading = ref(false)
const preview = ref<ImportPreview | null>(null)
// Positions (see ImportPreviewEvent.index) of the events to import.
const selected = reactive(new Set<number>())
const duplicateCount = computed(() => preview.value?.events.filter((e) => e.duplicate).length ?? 0)
const allSelected = computed(() => selected.size === preview.value?.events.length)

let fileSeq = 0
let previewSeq = 0

function fileName(picked: File): string {
  return picked.name.replace(/\.[^.]+$/, '') || t('import.fallbackName')
}

/**
 * Asks the server what importing into the chosen calendar would add, and ticks
 * all of it except the positions in `leaveOut`.
 */
async function loadPreview(leaveOut: ReadonlySet<number> = new Set()): Promise<void> {
  const picked = file.value
  const seq = ++previewSeq
  preview.value = null
  selected.clear()
  error.value = null
  if (!picked) return
  reading.value = true
  try {
    const result = await api.previewImport(await picked.text(), calendarId.value || undefined)
    if (seq !== previewSeq) return
    preview.value = result
    for (const event of result.events) if (!event.duplicate && !leaveOut.has(event.index)) selected.add(event.index)
  } catch (err) {
    if (seq === previewSeq) error.value = err instanceof ApiRequestError ? err.message : t('import.previewFailed')
  } finally {
    if (seq === previewSeq) reading.value = false
  }
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0] ?? null
  file.value = picked
  resultText.value = null
  const seq = ++fileSeq
  if (picked) {
    const ics = await picked.text()
    // A newer selection superseded this one while the file was being read.
    if (seq !== fileSeq) return
    const color = calendarColorFromIcs(ics)
    if (color) newColor.value = color
    const name = calendarNameFromIcs(ics, fileName(picked))
    calendarId.value = writableCalendars.value.find((c) => c.displayName === name)?.id ?? NEW_CALENDAR
  }
  await loadPreview()
}

function onCalendarChange(): void {
  resultText.value = null
  void loadPreview()
}

function toggle(index: number): void {
  if (selected.has(index)) selected.delete(index)
  else selected.add(index)
}

function toggleAll(): void {
  if (allSelected.value) selected.clear()
  else for (const event of preview.value?.events ?? []) selected.add(event.index)
}

function formatWhen(event: ImportPreviewEvent): string {
  const dt = DateTime.fromISO(event.start, { zone: event.allDay ? 'utc' : undefined })
  return dt.isValid ? dt.toFormat(t(event.allDay ? 'datetime.shortDate' : 'datetime.shortDateTime')) : ''
}

async function onSubmit(): Promise<void> {
  if (!file.value || selected.size === 0) return
  error.value = null
  resultText.value = null
  submitting.value = true
  // Taken before the first await, so this import is of what was on screen.
  const include = [...selected]
  const unticked = new Set(preview.value?.events.filter((e) => !selected.has(e.index)).map((e) => e.index))
  try {
    const ics = await file.value.text()
    let targetId = calendarId.value
    if (targetId === NEW_CALENDAR) {
      const created = await calendarsStore.create(calendarNameFromIcs(ics, fileName(file.value)), newColor.value)
      targetId = created.id
      // Retarget so a second click imports into this calendar rather than
      // creating a duplicate.
      calendarId.value = targetId
    }
    const result = await api.importIcs(targetId, ics, include)
    let text = t('import.result', { imported: result.imported, total: result.total }, result.total)
    if (result.skipped > 0) text += ` ${t('import.skipped', { skipped: result.skipped })}`
    if (result.duplicates > 0) text += ` ${t('import.duplicates', { n: result.duplicates }, result.duplicates)}`
    emit('imported')
    // Close on a clean import; a partial failure stays open so the user can
    // read the "Imported N of M" count.
    if (result.imported === result.total) {
      emit('close')
      return
    }
    // What got in now shows as duplicate, so another go adds only the rest.
    await loadPreview(unticked)
    resultText.value = text
  } catch (err) {
    error.value = err instanceof ApiRequestError ? err.message : t('import.failed')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <form class="dialog" @submit.prevent="onSubmit">
      <h2>{{ $t('import.title') }}</h2>
      <p class="dialog__hint">{{ $t('import.hint') }}</p>

      <label class="field">
        <span>{{ $t('common.calendar') }}</span>
        <select v-model="calendarId" :disabled="submitting" @change="onCalendarChange">
          <option :value="NEW_CALENDAR">{{ $t('import.newCalendar') }}</option>
          <option v-for="cal in writableCalendars" :key="cal.id" :value="cal.id">{{ cal.displayName }}</option>
        </select>
      </label>

      <label v-if="calendarId === NEW_CALENDAR" class="field">
        <span>{{ $t('common.color') }}</span>
        <input v-model="newColor" type="color" class="color-input" />
      </label>

      <label class="field">
        <span>{{ $t('import.file') }}</span>
        <input type="file" accept=".ics,text/calendar" required :disabled="submitting" @change="onFileChange" />
      </label>

      <p v-if="reading" class="dialog__hint">{{ $t('import.reading') }}</p>
      <div v-if="preview" class="preview">
        <label class="preview__all">
          <input type="checkbox" :checked="allSelected" :disabled="submitting" @change="toggleAll" />
          <span>{{ $t('import.selectAll') }}</span>
          <span class="preview__count">
            {{ $t('import.summary', { selected: selected.size, total: preview.events.length }) }}
          </span>
        </label>
        <ul class="preview__list">
          <li v-for="event in preview.events" :key="event.index">
            <label>
              <input
                type="checkbox"
                :checked="selected.has(event.index)"
                :disabled="submitting"
                @change="toggle(event.index)"
              />
              <span class="preview__event">
                <span class="preview__title">{{ event.summary || $t('common.noTitle') }}</span>
                <span class="preview__when">
                  {{ formatWhen(event) }}<template v-if="event.isRecurring"> ↻</template>
                </span>
              </span>
              <span v-if="event.duplicate" class="preview__badge">
                {{ $t(event.duplicate === 'file' ? 'import.inFile' : 'import.inCalendar') }}
              </span>
            </label>
          </li>
        </ul>
        <p v-if="preview.skipped > 0" class="dialog__hint">{{ $t('import.overLimit', { skipped: preview.skipped }) }}</p>
      </div>

      <p v-if="error" class="dialog__error">{{ error }}</p>
      <p v-if="resultText" class="dialog__success">{{ resultText }}</p>

      <div class="dialog__actions">
        <button type="button" class="btn btn-ghost" @click="emit('close')">{{ $t('common.close') }}</button>
        <button type="submit" class="btn btn-primary" :disabled="selected.size === 0 || submitting">
          {{
            submitting
              ? $t('import.importing')
              : preview
                ? $t('import.submitCount', { n: selected.size }, selected.size)
                : $t('import.submit')
          }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(16, 20, 26, 0.45);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 30;
  animation: fade-in 0.12s ease;
}
.dialog {
  background: var(--color-surface);
  padding: 1.5rem;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  width: 400px;
  max-width: calc(100vw - 2rem);
  max-height: 90vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  animation: pop-in 0.14s ease;
}
.dialog h2 {
  font-size: 1.05rem;
}
.dialog__hint {
  margin: -0.4rem 0 0;
  color: var(--color-text-muted);
  font-size: 0.82rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}
.color-input {
  width: 3rem;
  height: 2rem;
  padding: 0.15rem;
  cursor: pointer;
}
input,
select {
  padding: 0.5rem 0.6rem;
  font-size: 0.9rem;
}
.preview {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  font-size: 0.82rem;
}
.preview label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
}
.preview__all {
  padding: 0 0.5rem;
}
.preview__count {
  margin-left: auto;
  color: var(--color-text-muted);
}
.preview__list {
  max-height: 16rem;
  overflow-y: auto;
  margin: 0;
  padding: 0.25rem 0.5rem;
  list-style: none;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.preview__list li {
  padding: 0.25rem 0;
}
.preview__event {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.preview__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview__when {
  font-size: 0.75rem;
  color: var(--color-text-faint);
}
.preview__badge {
  flex-shrink: 0;
  padding: 0.1rem 0.4rem;
  border-radius: var(--radius-sm);
  background: var(--color-surface-hover);
  color: var(--color-text-muted);
  font-size: 0.72rem;
}
.dialog__error {
  margin: 0;
  padding: 0.5rem 0.7rem;
  background: var(--color-danger-soft);
  color: var(--color-danger);
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
}
.dialog__success {
  margin: 0;
  padding: 0.5rem 0.7rem;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
}
.dialog__actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.35rem;
  padding-top: 0.85rem;
  border-top: 1px solid var(--color-border);
}
@keyframes fade-in {
  from {
    opacity: 0;
  }
}
@keyframes pop-in {
  from {
    opacity: 0;
    transform: scale(0.97) translateY(4px);
  }
}
</style>
