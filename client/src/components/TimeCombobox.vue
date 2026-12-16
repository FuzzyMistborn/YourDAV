<script setup lang="ts">
import { DateTime, Info } from 'luxon'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { parseTime } from '../lib/parseTime.js'
import { useSettingsStore } from '../stores/settings.js'

const props = defineProps<{ modelValue: string }>() // 'HH:mm', 24h
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const settingsStore = useSettingsStore()

const STEP_MINUTES = 15

interface Option {
  value: string
  label: string
}

const displayFormat = computed(() => (settingsStore.timeFormat === '24h' ? 'HH:mm' : 'h:mm a'))

function labelFor(value: string): string {
  const dt = DateTime.fromFormat(value, 'HH:mm')
  return dt.isValid ? dt.toFormat(displayFormat.value) : value
}

function optionFor(value: string): Option {
  return { value, label: labelFor(value) }
}

const OPTIONS = computed<Option[]>(() => {
  const options: Option[] = []
  for (let total = 0; total < 24 * 60; total += STEP_MINUTES) {
    const h = String(Math.floor(total / 60)).padStart(2, '0')
    const m = String(total % 60).padStart(2, '0')
    options.push(optionFor(`${h}:${m}`))
  }
  return options
})

const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const optionEls = ref<Record<string, HTMLElement | null>>({})

const open = ref(false)
const query = ref(labelFor(props.modelValue))
const highlighted = ref(-1)
// Query starts each open already populated with the current value's label
// (so it's visible/selectable), but that same text must not filter the
// list down to just itself -- only text the user actually types should
// replace the options. Cleared whenever the list opens, set once real
// keyboard input happens.
const hasEdited = ref(false)
const listStyle = ref<Record<string, string>>({})

// The dropdown is teleported to <body> and positioned with fixed
// coordinates -- it's rendered inside a modal dialog that has
// `overflow-y: auto`, which would otherwise clip an absolutely-positioned
// dropdown the moment it extends past the dialog's own bounds. It goes above
// the input when it doesn't fit below and there is more room up there.
const LIST_MAX_PX = 200
function updateListPosition(): void {
  const rect = inputEl.value?.getBoundingClientRect()
  if (!rect) return
  const below = window.innerHeight - rect.bottom - 8
  const above = rect.top - 8
  const flip = below < LIST_MAX_PX && above > below
  listStyle.value = {
    ...(flip ? { bottom: `${window.innerHeight - rect.top + 4}px` } : { top: `${rect.bottom + 4}px` }),
    left: `${rect.left}px`,
    width: `${rect.width}px`,
    maxHeight: `${Math.min(LIST_MAX_PX, flip ? above : below)}px`,
  }
}

watch(
  () => props.modelValue,
  (value) => {
    if (!open.value) query.value = labelFor(value)
  },
)

const candidates = computed(() =>
  parseTime(query.value, settingsStore.timeFormat, Info.meridiems()),
)

// While the user types, the list is just what the text can be read as.
const visibleOptions = computed<Option[]>(() =>
  hasEdited.value && query.value.trim() ? candidates.value.map(optionFor) : OPTIONS.value,
)

function openList(): void {
  if (open.value) return
  open.value = true
  highlighted.value = -1
  hasEdited.value = false
  updateListPosition()
  nextTick(() => {
    // An off-grid value (9:07) has no row of its own: scroll to its slot.
    const [h, m] = props.modelValue.split(':').map(Number)
    const slot = OPTIONS.value[Math.floor((h * 60 + m) / STEP_MINUTES)]
    if (slot) optionEls.value[slot.value]?.scrollIntoView({ block: 'center' })
  })
}

function closeList(revert: boolean): void {
  open.value = false
  highlighted.value = -1
  hasEdited.value = false
  if (revert) query.value = labelFor(props.modelValue)
}

function choose(value: string): void {
  if (value !== props.modelValue) emit('update:modelValue', value)
  query.value = labelFor(value)
  closeList(false)
}

// Applies what was typed; text that isn't a time goes back to the old value.
function commit(): void {
  const parsed = hasEdited.value ? candidates.value[0] : undefined
  if (parsed) choose(parsed)
  else closeList(true)
}

function onEnter(): void {
  const option = open.value ? visibleOptions.value[highlighted.value] : undefined
  if (option) choose(option.value)
  else commit()
}

function onEscape(event: KeyboardEvent): void {
  // With the list closed, Esc belongs to the surrounding dialog.
  if (!open.value) return
  event.preventDefault()
  event.stopPropagation()
  closeList(true)
}

// Each keystroke highlights the best reading of the text, so Enter takes that
// rather than whatever the mouse happens to be resting on.
function onInput(): void {
  openList()
  hasEdited.value = true
  highlighted.value = candidates.value.length > 0 ? 0 : -1
}

function onArrow(direction: 1 | -1): void {
  openList()
  const count = visibleOptions.value.length
  if (count === 0) return
  if (highlighted.value < 0) {
    // Start from the current value rather than midnight.
    const current = visibleOptions.value.findIndex((o) => o.value >= props.modelValue)
    highlighted.value = current < 0 ? count - 1 : current
  } else {
    highlighted.value = (highlighted.value + direction + count) % count
  }
  nextTick(() => {
    const opt = visibleOptions.value[highlighted.value]
    if (opt) optionEls.value[opt.value]?.scrollIntoView({ block: 'nearest' })
  })
}

function onFocus(event: FocusEvent): void {
  openList()
  if (event.target instanceof HTMLInputElement) event.target.select()
}

function onScrollOrResize(event: Event): void {
  // Scroll events don't bubble but ARE observable via capturing listeners on
  // ancestors -- that includes scrolling *inside* the dropdown list itself,
  // which must not close it.
  if (listEl.value && event.target instanceof Node && listEl.value.contains(event.target)) return
  if (open.value) closeList(true)
}

onMounted(() => {
  window.addEventListener('scroll', onScrollOrResize, true)
  window.addEventListener('resize', onScrollOrResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScrollOrResize, true)
  window.removeEventListener('resize', onScrollOrResize)
})
</script>

<template>
  <div class="combobox">
    <input
      ref="inputEl"
      v-model="query"
      type="text"
      autocomplete="off"
      class="combobox__input"
      role="combobox"
      :aria-expanded="open"
      @input="onInput"
      @focus="onFocus"
      @click="openList"
      @blur="commit"
      @keydown.down.prevent="onArrow(1)"
      @keydown.up.prevent="onArrow(-1)"
      @keydown.enter.prevent="onEnter"
      @keydown.esc="onEscape"
    />
    <Teleport to="body">
      <ul v-if="open" ref="listEl" class="combobox__list" role="listbox" :style="listStyle" @mousedown.prevent>
        <li
          v-for="(option, index) in visibleOptions"
          :key="option.value"
          :ref="(el) => (optionEls[option.value] = el as HTMLElement | null)"
          class="combobox__option"
          :class="{
            'combobox__option--active': index === highlighted,
            'combobox__option--current': option.value === modelValue,
          }"
          role="option"
          :aria-selected="option.value === modelValue"
          @mousedown.prevent="choose(option.value)"
          @mouseenter="highlighted = index"
        >
          {{ option.label }}
        </li>
        <li v-if="visibleOptions.length === 0" class="combobox__empty">{{ $t('search.noMatches') }}</li>
      </ul>
    </Teleport>
  </div>
</template>

<style scoped>
.combobox {
  position: relative;
  flex: 1;
  min-width: 0;
}
.combobox__input {
  width: 100%;
  padding: 0.5rem 0.6rem;
  font-size: 0.9rem;
}
.combobox__list {
  position: fixed;
  z-index: 1000;
  overflow-y: auto;
  margin: 0;
  padding: 0.25rem;
  list-style: none;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-md);
}
.combobox__option {
  padding: 0.4rem 0.6rem;
  border-radius: 4px;
  font-size: 0.88rem;
  cursor: pointer;
}
.combobox__option--active {
  background: var(--color-surface-hover);
}
.combobox__option--current {
  font-weight: 600;
  color: var(--color-primary);
}
.combobox__empty {
  padding: 0.4rem 0.6rem;
  font-size: 0.85rem;
  color: var(--color-text-faint);
}
</style>
