<script setup lang="ts">
import { type Calendar, cssColorHex, normalizeHex } from '@yourdav/shared'
import { computed, ref } from 'vue'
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

// Defaults to creating a new calendar from the file; existing calendars are
// opt-in from the dropdown.
const calendarId = ref(NEW_CALENDAR)
// Same default as the sidebar's new-calendar swatch (CalendarList.vue).
const newColor = ref('#0082c9')
const file = ref<File | null>(null)
const submitting = ref(false)
const error = ref<string | null>(null)
const resultText = ref<string | null>(null)

let fileSeq = 0

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0] ?? null
  file.value = picked
  const seq = ++fileSeq
  if (!picked) return
  const color = calendarColorFromIcs(await picked.text())
  // A newer selection superseded this one while the file was being read.
  if (seq !== fileSeq) return
  if (color) newColor.value = color
}

async function onSubmit(): Promise<void> {
  if (!file.value) return
  error.value = null
  resultText.value = null
  submitting.value = true
  try {
    const ics = await file.value.text()
    let targetId = calendarId.value
    if (targetId === NEW_CALENDAR) {
      const fallback = file.value.name.replace(/\.[^.]+$/, '') || t('import.fallbackName')
      const created = await calendarsStore.create(calendarNameFromIcs(ics, fallback), newColor.value)
      targetId = created.id
      // Retarget so a second click imports into this calendar rather than
      // creating a duplicate.
      calendarId.value = targetId
    }
    const result = await api.importIcs(targetId, ics)
    resultText.value = t('import.result', { imported: result.imported, total: result.total }, result.total)
    if (result.skipped > 0) {
      resultText.value += ` ${t('import.skipped', { skipped: result.skipped })}`
    }
    emit('imported')
    // Close on a clean import; a partial failure stays open so the user can
    // read the "Imported N of M" count.
    if (result.imported === result.total) emit('close')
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
        <select v-model="calendarId">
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
        <input type="file" accept=".ics,text/calendar" required @change="onFileChange" />
      </label>

      <p v-if="error" class="dialog__error">{{ error }}</p>
      <p v-if="resultText" class="dialog__success">{{ resultText }}</p>

      <div class="dialog__actions">
        <button type="button" class="btn btn-ghost" @click="emit('close')">{{ $t('common.close') }}</button>
        <button type="submit" class="btn btn-primary" :disabled="!file || submitting">
          {{ submitting ? $t('import.importing') : $t('import.submit') }}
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
  width: 340px;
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
