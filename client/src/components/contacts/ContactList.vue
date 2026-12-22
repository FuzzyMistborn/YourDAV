<script setup lang="ts">
import type { Contact, ContactInput } from '@yourdav/shared'
import { computed, ref } from 'vue'
import type { ContactActions } from '../../composables/useContactActions.js'
import { t } from '../../i18n.js'
import { ContactConflictError, useContactsStore } from '../../stores/contacts.js'
import BookMenu from '../BookMenu.vue'
import ConfirmDialog from '../ConfirmDialog.vue'
import ContactAvatar from '../ContactAvatar.vue'
import GroupMenu from '../GroupMenu.vue'
import MergeDialog from '../MergeDialog.vue'

const props = defineProps<{
  actions: ContactActions
  /** A new contact is being written, so no row is the current one. */
  creating: boolean
}>()
const emit = defineEmits<{ select: [contact: Contact] }>()

const contactsStore = useContactsStore()
const { status, working, flash, guarded, report, bookName, contactCount } = props.actions

const selectMode = ref(false)
const confirmingBatchDelete = ref(false)
const mergePair = ref<[Contact, Contact] | null>(null)
const merging = ref(false)
const mergeError = ref<string | null>(null)

const selecting = computed(() => selectMode.value || contactsStore.checkedIds.length > 0)
const checked = computed(() => contactsStore.checkedContacts)
const checkedWritable = computed(() => checked.value.length > 0 && checked.value.every((c) => !contactsStore.isReadOnly(c)))
const allChecked = computed(
  () => contactsStore.filteredContacts.length > 0 && contactsStore.checkedIds.length === contactsStore.filteredContacts.length,
)

function onRowClick(e: MouseEvent, contact: Contact): void {
  if (e.shiftKey) contactsStore.checkRange(contact.id)
  else if (e.ctrlKey || e.metaKey) contactsStore.toggleChecked(contact.id)
  else emit('select', contact)
}

function onCheck(e: MouseEvent, contact: Contact): void {
  if (e.shiftKey) contactsStore.checkRange(contact.id)
  else contactsStore.toggleChecked(contact.id)
}

function toggleSelectAll(): void {
  if (allChecked.value) contactsStore.clearChecked()
  else contactsStore.checkAll()
}

function clearSelection(): void {
  contactsStore.clearChecked()
  selectMode.value = false
}

/** The one address book every contact in `list` shares, if they all share one. */
function commonBookId(list: Contact[]): string | null {
  const ids = new Set(list.map((c) => c.addressBookId))
  return ids.size === 1 ? [...ids][0] : null
}

// Targets for the move/copy menu of the ticked batch. Copying out of a read-only book is fine; moving is not.
const batchMoveTargets = computed(() => {
  if (!checkedWritable.value) return []
  const only = commonBookId(checked.value)
  return contactsStore.writableBooks.filter((b) => b.id !== only)
})
const batchCopyTargets = computed(() => {
  const only = commonBookId(checked.value)
  return contactsStore.writableBooks.filter((b) => b.id !== only)
})
const selectionGroups = computed(() => [...new Set(checked.value.flatMap((c) => c.categories))].sort())
const allGroupNames = computed(() => contactsStore.groups.map((g) => g.name))

function onBatchTransfer(bookId: string, mode: 'move' | 'copy'): Promise<void> {
  // A move skips contacts already in the target; there is nothing to do for them.
  const list = checked.value.filter((c) => mode === 'copy' || c.addressBookId !== bookId)
  return guarded(async () => {
    const r = await contactsStore.transferContacts(list, bookId, mode)
    contactsStore.clearChecked()
    report(mode === 'move' ? 'moved' : 'copied', r, { book: bookName(bookId) })
  })
}

function onBatchGroup(change: { add: string } | { remove: string }): Promise<void> {
  const list = [...checked.value]
  return guarded(async () => {
    const r = await contactsStore.setGroup(list, change)
    const name = 'add' in change ? change.add : change.remove
    report('add' in change ? 'added' : 'removed', r, { group: name })
  })
}

/** Exactly two ticked contacts, both editable, can be merged. */
const canMerge = computed(() => checked.value.length === 2 && checkedWritable.value)

function startMerge(): void {
  if (!canMerge.value) return
  // Present them in list order so "first card" is the one that sorts first.
  const order = contactsStore.filteredContacts.map((c) => c.id)
  const [x, y] = [...checked.value].sort((p, q) => order.indexOf(p.id) - order.indexOf(q.id))
  mergeError.value = null
  mergePair.value = [x, y]
}

async function onMerge(survivor: Contact, other: Contact, input: ContactInput): Promise<void> {
  if (merging.value) return
  merging.value = true
  mergeError.value = null
  try {
    const merged = await contactsStore.mergeContacts(survivor, other, input)
    mergePair.value = null
    contactsStore.clearChecked()
    flash(t('contacts.merged', { name: merged.fullName }))
  } catch (err) {
    if (err instanceof ContactConflictError) {
      // The dialog holds the old cards. Both stay ticked, so merging again starts fresh.
      mergePair.value = null
      flash(err.message, true)
    } else {
      mergeError.value = err instanceof Error ? err.message : t('contacts.mergeFailed')
    }
  } finally {
    merging.value = false
  }
}

function onBatchDelete(): Promise<void> {
  const list = [...checked.value]
  confirmingBatchDelete.value = false
  return guarded(async () => {
    const r = await contactsStore.deleteContacts(list)
    report('deleted', r)
  })
}

const contactCountLabel = computed(() => contactCount(contactsStore.filteredContacts.length))
</script>

<template>
  <section class="contacts-list-pane">
    <div class="contacts-list-header">
      <div class="search-box-wrap">
        <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          v-model="contactsStore.searchQuery"
          type="text"
          class="search-input"
          :placeholder="$t('contacts.searchPlaceholder')"
        />
      </div>
      <div class="contacts-list-header__row">
        <span class="contacts-count">{{ contactCountLabel }}</span>
        <button
          type="button"
          class="btn-text"
          :aria-pressed="selectMode"
          :title="$t('contacts.selectTitle')"
          @click="selectMode ? clearSelection() : (selectMode = true)"
        >
          {{ selecting ? $t('common.done') : $t('contacts.select') }}
        </button>
      </div>
    </div>

    <div v-if="contactsStore.checkedIds.length > 0" class="batch-bar">
      <div class="batch-bar__top">
        <strong>{{ $t('contacts.selected', { n: contactsStore.checkedIds.length }, contactsStore.checkedIds.length) }}</strong>
        <button type="button" class="btn-text" @click="toggleSelectAll">
          {{ allChecked ? $t('contacts.selectNone') : $t('contacts.selectAll') }}
        </button>
      </div>
      <div class="batch-bar__actions">
        <BookMenu
          :label="$t('contacts.moveCopy')"
          :move-targets="batchMoveTargets"
          :copy-targets="batchCopyTargets"
          @pick="onBatchTransfer"
        />
        <GroupMenu
          v-if="checkedWritable"
          :groups="allGroupNames"
          :removable="selectionGroups"
          @add="(name) => onBatchGroup({ add: name })"
          @remove="(name) => onBatchGroup({ remove: name })"
        />
        <button
          v-if="contactsStore.checkedIds.length === 2"
          type="button"
          class="btn btn-secondary btn-sm"
          :disabled="!canMerge || working"
          :title="canMerge ? $t('contacts.mergeTitle') : $t('contacts.someReadOnly')"
          @click="startMerge"
        >
          {{ $t('contacts.merge') }}
        </button>
        <button
          type="button"
          class="btn btn-danger btn-sm"
          :disabled="!checkedWritable || working"
          :title="checkedWritable ? $t('contacts.deleteSelected') : $t('contacts.someReadOnly')"
          @click="confirmingBatchDelete = true"
        >
          {{ $t('common.delete') }}
        </button>
      </div>
    </div>
    <p v-if="status" class="list-status" :class="{ 'list-status--error': status.error }" role="status">
      {{ status.text }}
    </p>

    <div v-if="contactsStore.error" class="pane-state pane-state--error">{{ contactsStore.error }}</div>
    <div v-else-if="contactsStore.loading && contactsStore.contacts.length === 0" class="pane-state">{{ $t('contacts.loading') }}</div>
    <div v-else-if="contactsStore.filteredContacts.length === 0" class="pane-state">
      <p v-if="contactsStore.searchQuery">{{ $t('contacts.noMatch') }}</p>
      <p v-else>{{ $t('contacts.emptyBook') }}</p>
    </div>
    <ul v-else class="contact-items">
      <li
        v-for="contact in contactsStore.filteredContacts"
        :key="contact.id"
        class="contact-item"
        :class="{
          'contact-item--active': contact.id === contactsStore.selectedId && !creating,
          'contact-item--checked': contactsStore.checkedIds.includes(contact.id),
        }"
        @click="onRowClick($event, contact)"
      >
        <div class="contact-item__lead" :class="{ 'contact-item__lead--selecting': selecting }">
          <ContactAvatar class="contact-item__avatar" :contact="contact" />
          <input
            type="checkbox"
            class="contact-item__check"
            :checked="contactsStore.checkedIds.includes(contact.id)"
            :aria-label="$t('contacts.selectOne', { name: contact.fullName })"
            @click.stop="onCheck($event, contact)"
          />
        </div>
        <div class="contact-item__info">
          <span class="contact-item__name">{{ contact.fullName }}</span>
          <span class="contact-item__sub">
            {{ contact.org || contact.emails[0]?.value || contact.phones[0]?.value || '' }}
          </span>
        </div>
        <span v-if="contactsStore.isAllBooks" class="contact-item__book">
          {{ contactsStore.bookOf(contact)?.displayName }}
        </span>
      </li>
    </ul>
  </section>

  <MergeDialog
    v-if="mergePair"
    :a="mergePair[0]"
    :b="mergePair[1]"
    :saving="merging"
    :error="mergeError"
    @cancel="mergePair = null"
    @merge="onMerge"
  />

  <ConfirmDialog
    v-if="confirmingBatchDelete"
    :title="$t('contacts.confirmDeleteManyTitle')"
    :message="$t('contacts.confirmDeleteMany', { count: contactCount(contactsStore.checkedIds.length) })"
    :confirm-label="$t('common.delete')"
    @confirm="onBatchDelete"
    @cancel="confirmingBatchDelete = false"
  />
</template>

<style scoped src="../../styles/contacts-shared.css"></style>

<style scoped>
/* Contacts List Pane (Left of Card) */
.contacts-list-pane {
  width: 290px;
  min-width: 290px;
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-surface);
}

.contacts-list-header {
  padding: 0.75rem 0.85rem;
  border-bottom: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.search-box-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 0.6rem;
  width: 14px;
  height: 14px;
  color: var(--color-text-faint);
  pointer-events: none;
}

.search-input {
  width: 100%;
  padding: 0.35rem 0.5rem 0.35rem 1.9rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-hover);
  color: var(--color-text);
  font-size: 0.85rem;
  outline: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.search-input:focus {
  border-color: var(--color-primary);
  background: var(--color-surface);
}

.contacts-count {
  font-size: 0.75rem;
  color: var(--color-text-faint);
  padding-left: 0.2rem;
}

.contact-items {
  list-style: none;
  padding: 0;
  margin: 0;
  flex: 1;
  overflow-y: auto;
}

.contact-item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.65rem 0.85rem;
  border-bottom: 1px solid var(--color-border);
  cursor: pointer;
  transition: background-color 0.1s ease;
}

.contact-item:hover {
  background: var(--color-surface-hover);
}

.contact-item--active {
  background: var(--color-primary-soft) !important;
}

.contact-item__avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--color-surface-hover);
  border: 1px solid var(--color-border);
  color: var(--color-text);
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.78rem;
  flex-shrink: 0;
}

.contact-item--active .contact-item__avatar {
  background: var(--color-primary);
  color: #fff;
  border-color: var(--color-primary);
}

.contact-item__info {
  flex: 1;
  min-width: 0;
}

.contact-item__name {
  display: block;
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.contact-item__sub {
  display: block;
  font-size: 0.78rem;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-state {
  padding: 2.5rem 1rem;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.85rem;
}

.contact-item__book {
  margin-left: auto;
  max-width: 6rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.7rem;
  color: var(--color-text-faint);
  flex-shrink: 0;
}

/* Selection and batch actions */
.contacts-list-header__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.contact-item__lead {
  position: relative;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
}

/* The checkbox sits over the avatar. While it is hidden it must not take
   clicks (an invisible element still does), so pointer-events follows opacity. */
.contact-item__check {
  position: absolute;
  inset: 0;
  width: 18px;
  height: 18px;
  margin: auto;
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
}

.contact-item:hover .contact-item__check,
.contact-item__lead--selecting .contact-item__check,
.contact-item__check:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.contact-item:hover .contact-item__avatar,
.contact-item__lead--selecting .contact-item__avatar {
  opacity: 0;
}

.contact-item--checked {
  background: var(--color-primary-soft);
}

.batch-bar {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.6rem 0.85rem;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-hover);
  font-size: 0.82rem;
}

.batch-bar__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.batch-bar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.list-status {
  margin: 0;
  padding: 0.45rem 0.85rem;
  border-bottom: 1px solid var(--color-border);
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.list-status--error {
  color: var(--color-danger, #c0392b);
}
</style>
