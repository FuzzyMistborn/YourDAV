<script setup lang="ts">
import type { CalendarObject, SearchResponse } from '@yourdav/shared'
import { DateTime } from 'luxon'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { api } from '../api.js'
import { useCalendarLookup } from '../composables/useCalendarLookup.js'
import { t } from '../i18n.js'
import { useCalendarsStore } from '../stores/calendars.js'
import { useSubscriptionsStore } from '../stores/subscriptions.js'

const emit = defineEmits<{ select: [event: CalendarObject] }>()

const calendarsStore = useCalendarsStore()
const subscriptionsStore = useSubscriptionsStore()
const { calendarColors, calendarNameFor } = useCalendarLookup()

const query = ref('')
const results = ref<CalendarObject[]>([])
const failed = ref<string[]>([])
const open = ref(false)
const loading = ref(false)
const searchFailed = ref(false)
// Set when subscriptions were only searched over part of the picked dates.
const feedDates = ref<SearchResponse['feedDates']>()

const showFilters = ref(false)
const from = ref('')
const to = ref('')
// What is unticked, so that calendars added later are searched too.
const excluded = reactive(new Set<string>())

const sources = computed(() => [
  ...calendarsStore.calendars.map((c) => ({ id: c.id, name: c.displayName })),
  ...subscriptionsStore.subscriptions.map((s) => ({ id: s.id, name: s.name })),
])
const filtering = computed(() => Boolean(from.value || to.value) || sources.value.some((s) => excluded.has(s.id)))
const badRange = computed(() => Boolean(from.value && to.value && from.value > to.value))

let debounceHandle: ReturnType<typeof setTimeout> | null = null
// Guards against an older, slower request's response landing after a
// newer one's and clobbering fresher results.
let requestSeq = 0

function formatWhen(event: CalendarObject): string {
  // Same all-day/UTC-vs-local-zone fix as EventDetailPopover's timeRangeText.
  const dt = DateTime.fromISO(event.start, { zone: event.allDay ? 'utc' : undefined })
  return dt.toFormat(t(event.allDay ? 'datetime.shortDate' : 'datetime.shortDateTime'))
}

function formatDate(date: string): string {
  return DateTime.fromISO(date).toFormat(t('datetime.shortDate'))
}

async function runSearch(): Promise<void> {
  const q = query.value.trim()
  const seq = ++requestSeq
  if (q.length < 2 || badRange.value) {
    results.value = []
    open.value = false
    loading.value = false
    return
  }
  loading.value = true
  // Not if the user has moved on while this was waiting to run.
  open.value = Boolean(root.value?.contains(document.activeElement))
  const calendars = calendarsStore.calendars.filter((c) => !excluded.has(c.id))
  try {
    const response = await api.search({
      q,
      from: from.value || undefined,
      to: to.value || undefined,
      // Left out when nothing is unticked: the list may still be loading.
      calendarIds: calendars.length < calendarsStore.calendars.length ? calendars.map((c) => c.id) : undefined,
      subscriptions: subscriptionsStore.subscriptions
        .filter((s) => !excluded.has(s.id))
        .map(({ id, url }) => ({ id, url })),
    })
    if (seq !== requestSeq) return // a newer search superseded this one
    results.value = response.results
    failed.value = response.failed
    feedDates.value = response.feedDates
    searchFailed.value = false
  } catch {
    if (seq !== requestSeq) return
    results.value = []
    failed.value = []
    searchFailed.value = true
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

function schedule(): void {
  if (debounceHandle) clearTimeout(debounceHandle)
  debounceHandle = setTimeout(runSearch, 300)
}

watch([from, to, () => [...excluded].join()], schedule)
onBeforeUnmount(() => {
  if (debounceHandle) clearTimeout(debounceHandle)
})

function toggle(id: string): void {
  if (excluded.has(id)) excluded.delete(id)
  else excluded.add(id)
}

function clearFilters(): void {
  from.value = ''
  to.value = ''
  excluded.clear()
}

function onSelect(event: CalendarObject): void {
  emit('select', event)
  open.value = false
  query.value = ''
  results.value = []
}

function close(): void {
  if (debounceHandle) clearTimeout(debounceHandle)
  open.value = false
}

// Closes once focus leaves the whole box, not when it moves to a filter.
const root = ref<HTMLElement | null>(null)
function onFocusOut(event: FocusEvent): void {
  if (!root.value?.contains(event.relatedTarget as Node | null)) open.value = false
}
</script>

<template>
  <div ref="root" class="search-box" @focusout="onFocusOut" @keydown.esc="close">
    <div class="search-box__row">
      <input
        v-model="query"
        type="search"
        :placeholder="$t('search.placeholder')"
        class="search-box__input"
        @input="schedule"
        @focus="query.trim().length >= 2 && (open = true)"
      />
      <button
        type="button"
        class="btn btn-ghost search-box__toggle"
        :class="{ 'search-box__toggle--on': filtering }"
        :aria-expanded="showFilters"
        :title="$t('search.filters')"
        :aria-label="$t('search.filters')"
        @click="showFilters = !showFilters"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 3h12M4.5 8h7M7 13h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </svg>
      </button>
    </div>

    <div v-if="showFilters" class="search-box__filters">
      <label class="search-box__date">
        <span>{{ $t('search.from') }}</span>
        <input v-model="from" type="date" :max="to || undefined" />
      </label>
      <label class="search-box__date">
        <span>{{ $t('search.to') }}</span>
        <input v-model="to" type="date" :min="from || undefined" />
      </label>
      <p v-if="badRange" class="search-box__error">{{ $t('search.badRange') }}</p>
      <fieldset class="search-box__calendars">
        <legend>{{ $t('search.calendars') }}</legend>
        <label v-for="source in sources" :key="source.id">
          <input type="checkbox" :checked="!excluded.has(source.id)" @change="toggle(source.id)" />
          <span class="search-box__dot" :style="{ background: calendarColors[source.id] }" />
          <span class="search-box__name">{{ source.name }}</span>
        </label>
      </fieldset>
      <button v-if="filtering" type="button" class="btn btn-ghost search-box__clear" @click="clearFilters">
        {{ $t('search.clearFilters') }}
      </button>
    </div>

    <!-- tabindex so that clicking the list itself (e.g. its scrollbar) keeps it open. -->
    <ul v-if="open" class="search-box__results" tabindex="-1">
      <li v-if="loading" class="search-box__empty">{{ $t('search.searching') }}</li>
      <template v-else>
        <li v-if="searchFailed" class="search-box__error">{{ $t('search.failed') }}</li>
        <li v-else-if="results.length === 0" class="search-box__empty">{{ $t('search.noMatches') }}</li>
        <li v-if="feedDates" class="search-box__empty">
          {{ $t('search.feedDates', { from: formatDate(feedDates.from), to: formatDate(feedDates.to) }) }}
        </li>
        <li v-for="id in failed" :key="id" class="search-box__error">
          {{ $t('search.feedFailed', { name: calendarNameFor(id) }) }}
        </li>
        <li v-for="event in results" :key="`${event.calendarId}:${event.uid}:${event.recurrenceId ?? ''}`">
          <button type="button" class="search-box__result" @mousedown.prevent @click="onSelect(event)">
            <span class="search-box__result-title">{{ event.summary || $t('common.noTitle') }}</span>
            <span class="search-box__result-when">
              <span class="search-box__dot" :style="{ background: event.color ?? calendarColors[event.calendarId] }" />
              {{ formatWhen(event) }} · {{ calendarNameFor(event.calendarId) }}
            </span>
          </button>
        </li>
      </template>
    </ul>
  </div>
</template>

<style scoped>
.search-box {
  position: relative;
}
.search-box__row {
  display: flex;
  gap: 0.3rem;
}
.search-box__input {
  flex: 1;
  min-width: 0;
  padding: 0.45rem 0.6rem;
  font-size: 0.85rem;
}
.search-box__toggle {
  padding: 0 0.5rem;
}
.search-box__toggle--on {
  color: var(--color-primary);
  background: var(--color-primary-soft);
}
.search-box__filters {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  margin-top: 0.4rem;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}
.search-box__date {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.search-box__date input {
  width: 9.5rem;
  padding: 0.3rem 0.4rem;
}
.search-box__calendars {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  max-height: 9rem;
  overflow-y: auto;
  margin: 0;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.search-box__calendars label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  color: var(--color-text);
  cursor: pointer;
}
.search-box__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-box__clear {
  align-self: flex-start;
  font-size: 0.78rem;
  padding: 0.2rem 0.3rem;
}
.search-box__dot {
  display: inline-block;
  flex-shrink: 0;
  width: 0.55rem;
  height: 0.55rem;
  border-radius: 50%;
}
/* In the flow below the filters when they're open, over the sidebar otherwise. */
.search-box__results {
  position: absolute;
  z-index: 20;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 16rem;
  overflow-y: auto;
  margin: 0;
  padding: 0.25rem;
  list-style: none;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-md);
}
.search-box__empty,
.search-box__error {
  margin: 0;
  padding: 0.5rem 0.6rem;
  font-size: 0.82rem;
  color: var(--color-text-faint);
}
.search-box__error {
  color: var(--color-danger);
}
.search-box__result {
  display: flex;
  flex-direction: column;
  width: 100%;
  gap: 0.1rem;
  padding: 0.4rem 0.6rem;
  border: none;
  background: none;
  border-radius: 4px;
  text-align: left;
  cursor: pointer;
}
.search-box__result:hover,
.search-box__result:focus-visible {
  background: var(--color-surface-hover);
}
.search-box__result-title {
  font-size: 0.85rem;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-box__result-when {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.75rem;
  color: var(--color-text-faint);
}
</style>
