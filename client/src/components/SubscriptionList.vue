<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { api } from '../api.js'
import { currentLocale, t } from '../i18n.js'
import { useSettingsStore } from '../stores/settings.js'
import { useSubscriptionsStore } from '../stores/subscriptions.js'
import ConfirmDialog from './ConfirmDialog.vue'

const store = useSubscriptionsStore()
const settingsStore = useSettingsStore()

// Follows the "Sort calendars by" setting; 'server' keeps the order added.
const sortedSubscriptions = computed(() => {
  switch (settingsStore.calendarSortOrder) {
    case 'name-asc':
      return [...store.subscriptions].sort((a, b) => a.name.localeCompare(b.name, currentLocale()))
    case 'name-desc':
      return [...store.subscriptions].sort((a, b) => b.name.localeCompare(a.name, currentLocale()))
    default:
      return store.subscriptions
  }
})

const adding = ref(false)
const newName = ref('')
const newUrl = ref('')
const urlInput = ref<HTMLInputElement | null>(null)
const submitting = ref(false)
// Bumped to abandon an add that is still waiting on its feed.
let addRequest = 0

function toggleAdd(): void {
  adding.value = !adding.value
  addRequest++
  submitting.value = false
  // The bare `autofocus`/HTML default isn't honored on v-if re-insertion.
  if (adding.value) void nextTick(() => urlInput.value?.focus())
}

function onColorInput(id: string, event: Event): void {
  store.setColor(id, (event.target as HTMLInputElement).value)
}

// The feed's own name and colour fill in what wasn't typed.
async function submitAdd(): Promise<void> {
  const url = newUrl.value.trim()
  if (!url || submitting.value) return
  submitting.value = true
  const request = ++addRequest
  // A feed that can't be read is still added; the list then shows why.
  const feed = await api.getSubscriptionMetadata(url).catch(() => null)
  if (request !== addRequest) return // cancelled while loading
  submitting.value = false
  store.add(newName.value.trim() || feed?.name || feedHost(url), url, feed?.color ?? undefined)
  newName.value = ''
  newUrl.value = ''
  adding.value = false
}

function feedHost(url: string): string {
  try {
    return new URL(url.replace(/^webcal:/, 'https:')).hostname
  } catch {
    return url
  }
}

// Built-in holiday calendars are ordinary subscriptions whose URL is
// `holidays:<country code>`; the server generates their events locally.
const addingHolidays = ref(false)
const countries = ref<{ code: string; name: string }[]>([])
const countriesError = ref(false)
const selectedCountry = ref('')
const includeObservances = ref(false)

const addedCountryCodes = computed(
  () => new Set(
    store.subscriptions.filter((s) => s.url.startsWith('holidays:')).map((s) => s.url.slice('holidays:'.length).split('?')[0]),
  ),
)

// The server lists countries by their English name; other languages show the
// browser's translation when it has one.
function countryName(c: { code: string; name: string }): string {
  if (currentLocale() === 'en') return c.name
  try {
    return new Intl.DisplayNames([currentLocale()], { type: 'region' }).of(c.code) ?? c.name
  } catch {
    return c.name
  }
}

// Sorted by the name shown, which for a translation differs from the server's order.
const sortedCountries = computed(() =>
  countries.value
    .map((c) => ({ code: c.code, label: countryName(c) }))
    .sort((a, b) => a.label.localeCompare(b.label, currentLocale())),
)

async function toggleHolidays(): Promise<void> {
  addingHolidays.value = !addingHolidays.value
  if (addingHolidays.value && countries.value.length === 0) {
    countriesError.value = false
    try {
      countries.value = await api.getHolidayCountries()
    } catch {
      countriesError.value = true
    }
  }
}

function submitHolidays(): void {
  const country = countries.value.find((c) => c.code === selectedCountry.value)
  if (!country) return
  const withObservances = includeObservances.value
  store.add(
    t(withObservances ? 'subscriptions.holidaysObservancesName' : 'subscriptions.holidaysName', { country: countryName(country) }),
    `holidays:${country.code}${withObservances ? '?observances' : ''}`,
  )
  selectedCountry.value = ''
  includeObservances.value = false
  addingHolidays.value = false
}

// Inline edit of one subscription's name and (for real feeds) URL. Built-in
// holiday calendars have a generated `holidays:` URL, so only their name is editable.
const editingId = ref<string | null>(null)
const editName = ref('')
const editUrl = ref('')
const editNameInput = ref<HTMLInputElement[] | null>(null)
const editingIsHoliday = computed(() => editUrl.value.startsWith('holidays:'))
function startEdit(sub: { id: string; name: string; url: string }): void {
  editingId.value = sub.id
  editName.value = sub.name
  editUrl.value = sub.url
  // The input only exists after v-if re-renders, and it's inside a v-for (so the ref is an array).
  void nextTick(() => editNameInput.value?.[0]?.select())
}
function submitEdit(): void {
  if (!editingId.value || !editName.value.trim() || !editUrl.value.trim()) return
  store.update(editingId.value, { name: editName.value.trim(), url: editUrl.value.trim() })
  editingId.value = null
}

// Overflow menu, matching CalendarListItem; only one is open at a time.
const menuOpenId = ref<string | null>(null)
function toggleMenu(id: string): void {
  menuOpenId.value = menuOpenId.value === id ? null : id
}
function onDocumentMouseDown(event: MouseEvent): void {
  if (!(event.target as HTMLElement)?.closest?.('.subscription-list__menu-wrap')) menuOpenId.value = null
}
onMounted(() => document.addEventListener('mousedown', onDocumentMouseDown))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocumentMouseDown))

const confirmingRemove = ref<{ id: string; name: string } | null>(null)

function onEditClick(sub: { id: string; name: string; url: string }): void {
  menuOpenId.value = null
  startEdit(sub)
}

function onRemoveClick(id: string, name: string): void {
  menuOpenId.value = null
  confirmingRemove.value = { id, name }
}

function confirmRemove(): void {
  if (confirmingRemove.value) store.remove(confirmingRemove.value.id)
  confirmingRemove.value = null
}
</script>

<template>
  <div class="subscription-list">
    <div class="subscription-list__header">
      <h2 class="subscription-list__heading">{{ $t('subscriptions.heading') }}</h2>
      <span class="subscription-list__header-actions">
        <button type="button" class="btn btn-ghost subscription-list__holidays-btn" @click="toggleHolidays">
          {{ $t('subscriptions.holidays') }}
        </button>
        <button type="button" class="icon-add-btn" :title="$t('subscriptions.add')" @click="toggleAdd">+</button>
      </span>
    </div>
    <p v-if="store.syncError" class="subscription-list__sync-error" role="alert">
      {{ $t('subscriptions.syncError', { error: store.syncError }) }}
    </p>

    <form v-if="addingHolidays" class="subscription-list__form" @submit.prevent="submitHolidays">
      <select v-model="selectedCountry" required :aria-label="$t('common.country')">
        <option value="" disabled>{{ countriesError ? $t('subscriptions.countriesFailed') : $t('subscriptions.chooseCountry') }}</option>
        <option v-for="c in sortedCountries" :key="c.code" :value="c.code" :disabled="addedCountryCodes.has(c.code)">
          {{ c.label }}
        </option>
      </select>
      <label class="subscription-list__check">
        <input v-model="includeObservances" type="checkbox" />
        <span>{{ $t('subscriptions.observances') }}</span>
      </label>
      <div class="subscription-list__form-actions">
        <button type="button" class="btn btn-ghost" @click="addingHolidays = false">{{ $t('common.cancel') }}</button>
        <button type="submit" class="btn btn-primary" :disabled="!selectedCountry">{{ $t('common.add') }}</button>
      </div>
    </form>

    <form v-if="adding" class="subscription-list__form" @submit.prevent="submitAdd">
      <input ref="urlInput" v-model="newUrl" type="url" :placeholder="$t('subscriptions.urlPlaceholder')" required />
      <input v-model="newName" type="text" :placeholder="$t('subscriptions.nameOptionalPlaceholder')" />
      <div class="subscription-list__form-actions">
        <button type="button" class="btn btn-ghost" @click="toggleAdd">{{ $t('common.cancel') }}</button>
        <button type="submit" class="btn btn-primary" :disabled="submitting">{{ $t('common.add') }}</button>
      </div>
    </form>

    <ul>
      <li v-for="sub in sortedSubscriptions" :key="sub.id" :class="editingId === sub.id ? 'subscription-list__editing' : 'subscription-list__item'">
        <form v-if="editingId === sub.id" class="subscription-list__form" @submit.prevent="submitEdit">
          <input ref="editNameInput" v-model="editName" type="text" :placeholder="$t('subscriptions.namePlaceholder')" required />
          <input v-if="!editingIsHoliday" v-model="editUrl" type="url" :placeholder="$t('subscriptions.urlPlaceholder')" required />
          <div class="subscription-list__form-actions">
            <button type="button" class="btn btn-ghost" @click="editingId = null">{{ $t('common.cancel') }}</button>
            <button type="submit" class="btn btn-primary">{{ $t('common.save') }}</button>
          </div>
        </form>
        <template v-else>
        <label class="subscription-list__toggle">
          <input type="checkbox" :checked="store.enabled[sub.id]" @change="store.toggle(sub.id)" />
          <span class="subscription-list__name">{{ sub.name }}</span>
        </label>
        <span v-if="store.errors[sub.id]" class="subscription-list__error" :title="store.errors[sub.id]">!</span>
        <input
          type="color"
          class="subscription-list__swatch"
          :value="sub.color"
          :title="$t('common.colorFor', { name: sub.name })"
          @input="onColorInput(sub.id, $event)"
        />
        <div class="subscription-list__menu-wrap">
          <button type="button" class="subscription-list__menu-btn" :title="$t('common.moreOptions')" @click="toggleMenu(sub.id)">⋯</button>
          <ul v-if="menuOpenId === sub.id" class="subscription-list__menu">
            <li>
              <button type="button" @click="onEditClick(sub)">✎ {{ $t('common.edit') }}</button>
            </li>
            <li>
              <button type="button" class="subscription-list__menu-danger" @click="onRemoveClick(sub.id, sub.name)">✕ {{ $t('common.remove') }}</button>
            </li>
          </ul>
        </div>
        </template>
      </li>
      <li v-if="store.subscriptions.length === 0" class="subscription-list__empty">{{ $t('subscriptions.empty') }}</li>
    </ul>

    <ConfirmDialog
      v-if="confirmingRemove"
      :title="$t('subscriptions.removeTitle')"
      :message="$t('subscriptions.removeMessage', { name: confirmingRemove.name })"
      :confirm-label="$t('common.remove')"
      @confirm="confirmRemove"
      @cancel="confirmingRemove = null"
    />
  </div>
</template>

<style scoped>
.subscription-list__header-actions {
  display: flex;
  align-items: center;
  gap: 0.3rem;
}
.subscription-list__holidays-btn {
  padding: 0.1rem 0.45rem;
  font-size: 0.72rem;
}
.subscription-list__check {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
  font-size: 0.78rem;
}
.subscription-list__check input {
  margin-top: 0.15rem;
}
.subscription-list__form select {
  padding: 0.35rem 0.5rem;
  font-size: 0.82rem;
}
.subscription-list__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.4rem;
}
.subscription-list__heading {
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-text-faint);
  margin: 0;
}
.subscription-list__form {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.5rem;
  margin-bottom: 0.4rem;
  background: var(--color-surface-hover);
  border-radius: var(--radius-sm);
}
.subscription-list__form input {
  padding: 0.35rem 0.5rem;
  font-size: 0.82rem;
}
.subscription-list__form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.4rem;
}
.subscription-list__form-actions .btn {
  padding: 0.3rem 0.6rem;
  font-size: 0.78rem;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.subscription-list__item {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.2rem 0.5rem;
  border-radius: var(--radius-sm);
}
.subscription-list__menu-wrap {
  position: relative;
  flex-shrink: 0;
}
.subscription-list__menu-btn {
  padding: 0.1rem 0.35rem;
  border: none;
  background: none;
  color: var(--color-text-faint);
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
  border-radius: var(--radius-sm);
}
.subscription-list__menu-btn:hover {
  color: var(--color-text);
  background: var(--color-surface-hover);
}
.subscription-list__menu {
  position: absolute;
  top: calc(100% + 2px);
  right: 0;
  z-index: 25;
  margin: 0;
  padding: 0.3rem;
  list-style: none;
  min-width: 11rem;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-md);
  animation: pop-in 0.1s ease;
}
.subscription-list__menu button {
  display: block;
  width: 100%;
  padding: 0.45rem 0.65rem;
  border: none;
  background: none;
  color: var(--color-text);
  font-size: 0.95rem;
  text-align: left;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
}
.subscription-list__menu button:hover {
  background: var(--color-surface-hover);
}
.subscription-list__menu .subscription-list__menu-danger {
  color: var(--color-danger);
}
@keyframes pop-in {
  from {
    opacity: 0;
    transform: translateY(-2px);
  }
}
.subscription-list__item:hover {
  background: var(--color-surface-hover);
}
.subscription-list__toggle {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  flex: 1;
  min-width: 0;
  padding: 0.2rem 0;
  cursor: pointer;
}
.subscription-list__toggle input[type='checkbox'] {
  width: 15px;
  height: 15px;
  margin: 0;
  cursor: pointer;
}
.subscription-list__name {
  font-size: 0.88rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subscription-list__error {
  flex-shrink: 0;
  color: var(--color-danger);
  font-weight: 700;
  font-size: 0.78rem;
  cursor: help;
}
.subscription-list__sync-error {
  margin: 0.2rem 0.5rem;
  color: var(--color-danger);
  font-size: 0.78rem;
}
.subscription-list__empty {
  padding: 0.4rem 0.5rem;
  color: var(--color-text-faint);
  font-size: 0.85rem;
}
.subscription-list__swatch {
  -webkit-appearance: none;
  appearance: none;
  width: 1.1rem;
  height: 1.1rem;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--color-border-strong);
  border-radius: 50%;
  background: none;
  cursor: pointer;
  overflow: hidden;
}
.subscription-list__swatch::-webkit-color-swatch-wrapper {
  padding: 0;
}
.subscription-list__swatch::-webkit-color-swatch {
  border: none;
  border-radius: 50%;
}
.subscription-list__swatch::-moz-color-swatch {
  border: none;
  border-radius: 50%;
}
</style>
