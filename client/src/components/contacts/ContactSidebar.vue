<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { api, ApiRequestError } from '../../api.js'
import { t } from '../../i18n.js'
import { ALL_BOOKS, UNGROUPED, useContactsStore } from '../../stores/contacts.js'
import AppNavSwitcher from '../AppNavSwitcher.vue'
import ConfirmDialog from '../ConfirmDialog.vue'
import SidebarUser from '../SidebarUser.vue'

defineProps<{ canCreate: boolean }>()
/** `leave`: what is being shown has changed, so any open editor should close. */
const emit = defineEmits<{ create: []; leave: [] }>()

const contactsStore = useContactsStore()

const confirmingDeleteBook = ref<string | null>(null)
const newBookName = ref('')
const showNewBookForm = ref(false)
const newBookInput = ref<HTMLInputElement | null>(null)
const bookError = ref<string | null>(null)
const renamingGroup = ref<string | null>(null)
const renameValue = ref('')
const savingGroup = ref<{ from: string; to: string } | null>(null)
const importInput = ref<HTMLInputElement | null>(null)
const importMessage = ref<string | null>(null)
const showUrl = ref(false)
const urlCopied = ref(false)
const urlInput = ref<HTMLInputElement | null>(null)

// The selected book (a concrete one, not "all") being read-only blocks
// importing and renaming groups.
const activeReadOnly = computed(() => !!contactsStore.activeBook?.readOnly)

// --- Address books ------------------------------------------------------

function toggleNewBookForm(): void {
  showNewBookForm.value = !showNewBookForm.value
  bookError.value = null
  if (showNewBookForm.value) {
    newBookName.value = ''
    void nextTick(() => newBookInput.value?.focus())
  }
}

async function createBook(): Promise<void> {
  const name = newBookName.value.trim()
  if (!name) return
  bookError.value = null
  try {
    await contactsStore.createAddressBook(name)
    newBookName.value = ''
    showNewBookForm.value = false
    emit('leave')
  } catch (err) {
    bookError.value = err instanceof ApiRequestError ? err.message : t('contacts.bookCreateFailed')
  }
}

async function onDeleteBook(): Promise<void> {
  const id = confirmingDeleteBook.value
  confirmingDeleteBook.value = null
  if (!id) return
  try {
    await contactsStore.deleteAddressBook(id)
    emit('leave')
  } catch (err) {
    bookError.value = err instanceof ApiRequestError ? err.message : t('contacts.bookDeleteFailed')
  }
}

function pickBook(id: string): void {
  emit('leave')
  void contactsStore.selectAddressBook(id)
}

// --- Groups, import & export --------------------------------------------

// Only one group is ever being renamed, so a plain function ref is enough
// (a template ref inside v-for would be an array).
let renameInputEl: HTMLInputElement | null = null
function setRenameInput(el: unknown): void {
  renameInputEl = el as HTMLInputElement | null
}

function startRename(name: string): void {
  if (savingGroup.value) return
  renamingGroup.value = name
  renameValue.value = name
  // Focus explicitly: `autofocus` is unreliable on elements added after load.
  void nextTick(() => {
    renameInputEl?.focus()
    renameInputEl?.select()
  })
}

function cancelRename(): void {
  renamingGroup.value = null
  renameValue.value = ''
}

function onRenameBlur(): void {
  // If the user cancelled via Escape, renamingGroup is already null.
  if (renamingGroup.value !== null) {
    void submitRename()
  }
}

let isRenaming = false
async function submitRename(): Promise<void> {
  if (isRenaming) return
  const from = renamingGroup.value
  const to = renameValue.value.trim()
  if (!from) return
  renamingGroup.value = null
  renameValue.value = ''
  if (!to || to === from) return

  isRenaming = true
  savingGroup.value = { from, to }
  try {
    const failed = await contactsStore.renameGroup(from, to)
    if (failed > 0) bookError.value = t('contacts.renameFailed', { n: failed }, failed)
  } catch (err) {
    bookError.value = err instanceof ApiRequestError ? err.message : t('contacts.groupRenameFailed')
  } finally {
    isRenaming = false
    if (savingGroup.value?.from === from) {
      savingGroup.value = null
    }
  }
}

async function onImport(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const bookId = contactsStore.activeBook?.id
  if (!file || !bookId) return
  importMessage.value = null
  try {
    const result = await api.importVcf(bookId, await file.text())
    importMessage.value = t('contacts.importResult', { imported: result.imported, skipped: result.skipped })
    await contactsStore.loadContacts(bookId, true)
  } catch (err) {
    importMessage.value = err instanceof ApiRequestError ? err.message : t('contacts.importFailed')
  }
}

async function copyUrl(): Promise<void> {
  const url = contactsStore.activeBook?.url
  if (!url) return
  urlInput.value?.select()
  try {
    // Only available in a secure context (https or localhost); otherwise the
    // text is left selected for a manual copy.
    await navigator.clipboard.writeText(url)
    urlCopied.value = true
    setTimeout(() => (urlCopied.value = false), 1500)
  } catch {
    urlCopied.value = false
  }
}
</script>

<template>
  <aside class="sidebar">
    <AppNavSwitcher />

    <div class="sidebar__actions">
      <button
        class="btn btn-primary sidebar__new"
        :disabled="!canCreate"
        :title="canCreate ? $t('contacts.createTitle') : $t('contacts.bookReadOnly')"
        @click="emit('create')"
      >
        <span aria-hidden="true">+</span> {{ $t('contacts.newContact') }}
      </button>
    </div>

    <div v-if="contactsStore.activeBook" class="sidebar__io">
      <button type="button" class="btn btn-ghost btn-sm" :disabled="activeReadOnly" @click="importInput?.click()">
        {{ $t('contacts.importVcf') }}
      </button>
      <a class="btn btn-ghost btn-sm" :href="api.exportUrl(contactsStore.activeBook.id)" download>{{ $t('common.export') }}</a>
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        :aria-pressed="showUrl"

        :title="$t('contacts.urlTitle')"
        @click="showUrl = !showUrl"
      >
        {{ $t('contacts.url') }}
      </button>
      <input ref="importInput" type="file" accept=".vcf,text/vcard" hidden @change="onImport" />
    </div>
    <p v-else-if="contactsStore.isAllBooks" class="sidebar__note">
      {{ $t('contacts.pickBook') }}
    </p>
    <div v-if="showUrl && contactsStore.activeBook" class="sidebar__url">
      <label for="carddav-url">{{ $t('contacts.carddavUrl') }}</label>
      <div class="sidebar__url-row">
        <input
          id="carddav-url"
          ref="urlInput"
          class="address-books__new-input"
          type="text"
          readonly
          :value="contactsStore.activeBook.url"
          @focus="($event.target as HTMLInputElement).select()"
        />
        <button type="button" class="btn btn-secondary btn-sm" @click="copyUrl">
          {{ urlCopied ? $t('contacts.copied') : $t('contacts.copy') }}
        </button>
      </div>
    </div>
    <p v-if="importMessage" class="sidebar__note">{{ importMessage }}</p>

    <!-- Address Books Section (Mirrors CalendarList.vue) -->
    <div class="address-books">
      <div class="address-books__header">
        <h2 class="address-books__heading">{{ $t('contacts.books') }}</h2>
        <button type="button" class="icon-add-btn" :title="$t('contacts.newBook')" @click="toggleNewBookForm">+</button>
      </div>

      <form
        v-if="showNewBookForm"
        class="address-books__new-form"
        @submit.prevent="createBook"
        @keydown.esc="showNewBookForm = false"
      >
        <input
          ref="newBookInput"
          v-model="newBookName"
          type="text"
          :placeholder="$t('contacts.bookNamePlaceholder')"
          class="address-books__new-input"
        />
        <div class="address-books__new-row">
          <button type="button" class="btn btn-ghost btn-sm" @click="showNewBookForm = false">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary btn-sm" :disabled="!newBookName.trim()">{{ $t('common.save') }}</button>
        </div>
      </form>

      <ul class="address-books__list">
        <li
          v-if="contactsStore.addressBooks.length > 1"
          class="address-books__item"
          :class="{ 'address-books__item--active': contactsStore.isAllBooks }"
          @click="pickBook(ALL_BOOKS)"
        >
          <span class="address-books__icon" aria-hidden="true">📚</span>
          <span class="address-books__name">{{ $t('contacts.allBooks') }}</span>
        </li>
        <li
          v-for="book in contactsStore.addressBooks"
          :key="book.id"
          class="address-books__item"
          :class="{ 'address-books__item--active': book.id === contactsStore.activeBookId }"
          @click="pickBook(book.id)"
        >
          <span class="address-books__icon" aria-hidden="true">📇</span>
          <span class="address-books__name" :title="book.displayName">{{ book.displayName }}</span>
          <button
            v-if="contactsStore.addressBooks.length > 1 && !book.readOnly"
            type="button"
            class="icon-remove-btn address-books__delete"
            :title="$t('contacts.deleteBook')"
            @click.stop="confirmingDeleteBook = book.id"
          >
            ×
          </button>
        </li>
      </ul>
      <p v-if="bookError" class="sidebar__error">{{ bookError }}</p>
    </div>

    <!-- Groups (vCard CATEGORIES) of the active address book -->
    <div v-if="contactsStore.groups.length > 0" class="address-books">
      <div class="address-books__header">
        <h2 class="address-books__heading">{{ $t('contact.groups') }}</h2>
      </div>
      <ul class="address-books__list">
        <li
          class="address-books__item"
          :class="{ 'address-books__item--active': contactsStore.selectedGroup === null }"
          @click="contactsStore.selectedGroup = null"
        >
          <span class="address-books__name">{{ $t('contacts.allContacts') }}</span>
          <span class="address-books__count">{{ contactsStore.contacts.length }}</span>
        </li>
        <li
          v-for="g in contactsStore.groups"
          :key="g.name"
          class="address-books__item"
          :class="{
            'address-books__item--active':
              contactsStore.selectedGroup === g.name ||
              (savingGroup?.from === g.name && contactsStore.selectedGroup === savingGroup.to),
            'address-books__item--saving': savingGroup?.from === g.name,
          }"
          @click="contactsStore.selectedGroup = g.name"
        >
          <form
            v-if="renamingGroup === g.name"
            class="address-books__rename"
            @click.stop
            @submit.prevent="submitRename"
            @keydown.esc="cancelRename"
          >
            <input
              :ref="setRenameInput"
              v-model="renameValue"
              type="text"
              class="address-books__new-input"
              :aria-label="$t('contacts.groupName')"
              @blur="onRenameBlur"
            />
          </form>
          <template v-else>
            <span class="address-books__name" :title="savingGroup?.from === g.name ? savingGroup.to : g.name">
              {{ savingGroup?.from === g.name ? savingGroup.to : g.name }}
            </span>
            <!-- The count and the rename button share one right-aligned slot:
                 the count shows at rest, the button replaces it on hover/focus.
                 While saving, a spinner replaces both. -->
            <span class="address-books__trail">
              <span
                v-if="savingGroup?.from === g.name"
                class="address-books__spinner"
                role="status"
                :aria-label="$t('contacts.savingGroup')"
                :title="$t('common.saving')"
              ></span>
              <template v-else>
                <span class="address-books__count">{{ g.count }}</span>
                <button
                  v-if="!activeReadOnly"
                  type="button"
                  class="address-books__edit"
                  :title="$t('contacts.renameGroup')"
                  :aria-label="$t('contacts.renameGroup')"
                  @click.stop="startRename(g.name)"
                >
                  ✎
                </button>
              </template>
            </span>
          </template>
        </li>
        <li
          v-if="contactsStore.ungroupedCount > 0"
          class="address-books__item"
          :class="{ 'address-books__item--active': contactsStore.selectedGroup === UNGROUPED }"
          @click="contactsStore.selectedGroup = UNGROUPED"
        >
          <span class="address-books__name">{{ $t('contacts.ungrouped') }}</span>
          <span class="address-books__count">{{ contactsStore.ungroupedCount }}</span>
        </li>
      </ul>
    </div>

    <SidebarUser />
  </aside>

  <ConfirmDialog
    v-if="confirmingDeleteBook"
    :title="$t('contacts.confirmDeleteBookTitle')"
    :message="$t('contacts.confirmDeleteBook')"
    :confirm-label="$t('common.delete')"
    @confirm="onDeleteBook"
    @cancel="confirmingDeleteBook = null"
  />
</template>

<style scoped src="../../styles/contacts-shared.css"></style>

<style scoped>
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

.sidebar__actions {
  display: flex;
  gap: 0.5rem;
}

.sidebar__new {
  flex: 1;
  font-size: 0.88rem;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
}

.sidebar__new span {
  font-size: 1.05rem;
  line-height: 1;
}

/* Address Books Section (Mirrors CalendarList.vue) */
.address-books {
  display: flex;
  flex-direction: column;
}

.address-books__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.4rem;
}

.address-books__heading {
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-text-faint);
  margin: 0;
}

.address-books__new-form {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.5rem;
  margin-bottom: 0.4rem;
  background: var(--color-surface-hover);
  border-radius: var(--radius-sm);
}

.address-books__new-input {
  width: 100%;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
  background: var(--color-surface);
  color: inherit;
  box-sizing: border-box;
}

.address-books__new-row {
  display: flex;
  justify-content: flex-end;
  gap: 0.4rem;
}

.address-books__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.address-books__item {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.35rem 0.5rem;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color 0.12s ease;
  font-size: 0.88rem;
  color: var(--color-text);
}

.address-books__item:hover {
  background: var(--color-surface-hover);
}

.address-books__item--active {
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-weight: 600;
}

.address-books__icon {
  font-size: 0.95rem;
  flex-shrink: 0;
}

.address-books__name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.address-books__delete {
  opacity: 0;
  transition: opacity 0.12s ease;
}

.address-books__item:hover .address-books__delete {
  opacity: 1;
}

/* Added alongside the data-model port: groups, import/export, photo, chips */
.sidebar__io {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.sidebar__note,
.sidebar__error {
  margin: 0;
  font-size: 0.78rem;
  color: var(--color-text-muted);
}

.address-books__count {
  font-size: 0.75rem;
  color: var(--color-text-faint);
  /* It is faded out (opacity: 0) while the rename button takes its place, and
     a transparent element still catches clicks -- and paints above a plain
     sibling -- so without this it would sit on top of the button. */
  pointer-events: none;
}

/* Count and rename button stacked in one grid cell, right-aligned, so every
   row's number lines up at the right edge and nothing shifts on hover. */
.address-books__trail {
  display: inline-grid;
  align-items: center;
  justify-items: end;
  flex-shrink: 0;
}

.address-books__trail > * {
  grid-area: 1 / 1;
}

.address-books__edit {
  padding: 0 0.1rem;
  border: none;
  background: none;
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font-size: 0.85rem;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}

.address-books__edit:hover {
  color: var(--color-primary);
}

.address-books__item:hover .address-books__trail .address-books__count,
.address-books__item:focus-within .address-books__trail .address-books__count {
  opacity: 0;
}

.address-books__item:hover .address-books__edit,
.address-books__item:focus-within .address-books__edit {
  opacity: 1;
  pointer-events: auto;
}

/* No hover on touch screens: show the button next to the count instead. */
@media (hover: none) {
  .address-books__trail {
    display: inline-flex;
    gap: 0.4rem;
  }

  .address-books__item:hover .address-books__trail .address-books__count {
    opacity: 1;
  }

  .address-books__edit {
    opacity: 1;
    pointer-events: auto;
  }
}

.address-books__rename {
  flex: 1;
}

.address-books__item--saving {
  pointer-events: none;
}

.address-books__spinner {
  width: 0.75rem;
  height: 0.75rem;
  border: 1.5px solid var(--color-border);
  border-top-color: var(--color-primary);
  border-radius: 50%;
  animation: address-books-spin 0.6s linear infinite;
  display: inline-block;
  pointer-events: none;
}

@keyframes address-books-spin {
  to {
    transform: rotate(360deg);
  }
}

.sidebar__url {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.sidebar__url label {
  font-size: 0.74rem;
  color: var(--color-text-muted);
}

.sidebar__url-row {
  display: flex;
  gap: 0.4rem;
}

.sidebar__url-row input {
  flex: 1;
  min-width: 0;
}
</style>
