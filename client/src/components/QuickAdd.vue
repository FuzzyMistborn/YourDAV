<script setup lang="ts">
import { DateTime } from 'luxon'
import { computed, shallowRef, ref, watch } from 'vue'
import { currentLocale, t } from '../i18n.js'
import { newEventZone } from '../lib/defaultZone.js'
import { loadParser, parseQuickAdd, type QuickAddResult } from '../lib/quickAdd.js'
import { useSessionStore } from '../stores/session.js'
import { useSettingsStore } from '../stores/settings.js'

defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ add: [result: QuickAddResult] }>()

const session = useSessionStore()
const settingsStore = useSettingsStore()

const text = ref('')
const parser = shallowRef<Awaited<ReturnType<typeof loadParser>> | null>(null)
const zone = computed(() => newEventZone(session.info?.defaultTimezone))

const loadFailed = ref(false)

// The date parser is only fetched once someone uses the box.
async function load(): Promise<void> {
  try {
    parser.value = await loadParser(currentLocale())
    loadFailed.value = false
  } catch {
    loadFailed.value = true
  }
}
watch(currentLocale, () => {
  if (parser.value) void load()
})

function parse(): QuickAddResult | null {
  if (!parser.value) return null
  return parseQuickAdd(text.value, parser.value, { zone: zone.value, defaultMinutes: settingsStore.defaultEventLength })
}

const preview = computed(parse)

const when = computed(() => {
  const result = preview.value
  if (!result) return ''
  if (result.allDay) {
    const first = DateTime.fromISO(result.start)
    const last = DateTime.fromISO(result.end).minus({ days: 1 })
    const label = first.toFormat(t('datetime.shortDate'))
    return last > first ? `${label} – ${last.toFormat(t('datetime.shortDate'))}` : `${label}, ${t('common.allDay')}`
  }
  const clock = settingsStore.timeFormat === '12h' ? 'h:mm a' : 'HH:mm'
  const start = DateTime.fromISO(result.start, { zone: zone.value })
  const end = DateTime.fromISO(result.end, { zone: zone.value })
  const sameDay = start.hasSame(end, 'day')
  const endLabel = sameDay ? end.toFormat(clock) : `${end.toFormat(t('datetime.shortDay'))} ${end.toFormat(clock)}`
  return `${start.toFormat(t('datetime.shortDay'))}, ${start.toFormat(clock)} – ${endLabel}`
})

async function onSubmit(): Promise<void> {
  // Enter can beat the parser's first load.
  if (!parser.value) await load()
  const result = parse()
  if (!result) return
  text.value = ''
  emit('add', result)
}
</script>

<template>
  <form class="quick-add" @submit.prevent="onSubmit">
    <input
      v-model="text"
      type="text"
      class="quick-add__input"
      :disabled="disabled"
      :placeholder="$t('quickAdd.placeholder')"
      :aria-label="$t('quickAdd.label')"
      @focus="load"
      @keydown.esc="text = ''"
    />
    <p v-if="loadFailed" class="quick-add__preview quick-add__preview--error">{{ $t('quickAdd.failed') }}</p>
    <p v-else-if="preview" class="quick-add__preview" aria-live="polite">
      <strong>{{ preview.summary || $t('common.noTitle') }}</strong> · {{ when }}
    </p>
  </form>
</template>

<style scoped>
.quick-add__input {
  width: 100%;
  padding: 0.45rem 0.6rem;
  font-size: 0.85rem;
}
.quick-add__preview {
  margin: 0.3rem 0.15rem 0;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.quick-add__preview--error {
  color: var(--color-danger);
}
</style>
