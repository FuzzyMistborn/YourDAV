<script setup lang="ts">
import type { Contact, PostalAddress } from '@yourdav/shared'
import { computed, ref } from 'vue'
import type { ContactActions } from '../../composables/useContactActions.js'
import type { ContactConflicts } from '../../composables/useContactConflict.js'
import { t } from '../../i18n.js'
import { addressLines, formatDate, typeLabel } from '../../lib/labels.js'
import { useContactsStore } from '../../stores/contacts.js'
import { useSettingsStore } from '../../stores/settings.js'
import BookMenu from '../BookMenu.vue'
import ConfirmDialog from '../ConfirmDialog.vue'
import ContactAvatar from '../ContactAvatar.vue'

const props = defineProps<{ actions: ContactActions; conflicts: ContactConflicts; canCreate: boolean }>()
const emit = defineEmits<{ create: []; edit: [] }>()

const contactsStore = useContactsStore()
const settings = useSettingsStore()
const { flash, guarded, bookName } = props.actions

const confirmingDelete = ref<Contact | null>(null)
const selectedReadOnly = computed(() => {
  const c = contactsStore.selectedContact
  return c ? contactsStore.isReadOnly(c) : false
})

// Targets for the move/copy menu, for the contact in the detail pane...
const detailMoveTargets = computed(() => {
  const c = contactsStore.selectedContact
  if (!c || contactsStore.isReadOnly(c)) return []
  return contactsStore.writableBooks.filter((b) => b.id !== c.addressBookId)
})
const detailCopyTargets = computed(() => {
  const c = contactsStore.selectedContact
  return c ? contactsStore.writableBooks.filter((b) => b.id !== c.addressBookId) : []
})
function onTransfer(bookId: string, mode: 'move' | 'copy'): Promise<void> {
  const c = contactsStore.selectedContact
  if (!c) return Promise.resolve()
  return guarded(async () => {
    await contactsStore.transferContact(c, bookId, mode)
    flash(t(mode === 'move' ? 'contacts.movedOne' : 'contacts.copiedOne', { name: c.fullName, book: bookName(bookId) }))
  })
}

async function onDeleteContact(): Promise<void> {
  const contact = confirmingDelete.value
  confirmingDelete.value = null
  if (contact) await props.conflicts.deleteContact(contact)
}

// --- Display helpers ----------------------------------------------------

function addressLinesFor(a: PostalAddress): string[] {
  return addressLines(a, settings.addressFormat)
}

function mapUrl(a: PostalAddress): string {
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(addressLinesFor(a).join(', '))}`
}

// Only link schemes that are safe to follow from a contact someone else may have authored.
function safeHref(u: string): string | null {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`
  return /^https?:\/\//i.test(withScheme) ? withScheme : null
}
</script>

<template>
  <div v-if="contactsStore.selectedContact" class="detail-card">
    <div class="detail-header">
      <ContactAvatar class="detail-avatar" :contact="contactsStore.selectedContact" />
      <div class="detail-titles">
        <h1 class="detail-name">{{ contactsStore.selectedContact.fullName }}</h1>
        <p v-if="contactsStore.selectedContact.nickname" class="detail-org">
          “{{ contactsStore.selectedContact.nickname }}”
        </p>
        <p v-if="contactsStore.selectedContact.title || contactsStore.selectedContact.org" class="detail-org">
          {{ [contactsStore.selectedContact.title, contactsStore.selectedContact.org].filter(Boolean).join(' • ') }}
        </p>
        <p v-if="contactsStore.selectedContact.categories.length" class="chips chips--detail">
          <span v-for="g in contactsStore.selectedContact.categories" :key="g" class="chip">{{ g }}</span>
        </p>
      </div>
      <div class="detail-actions">
        <template v-if="!selectedReadOnly">
          <button type="button" class="btn btn-secondary" @click="emit('edit')">{{ $t('common.edit') }}</button>
          <button type="button" class="btn btn-danger" @click="confirmingDelete = contactsStore.selectedContact">
            {{ $t('common.delete') }}
          </button>
        </template>
        <BookMenu
          v-if="detailMoveTargets.length || detailCopyTargets.length"
          :label="$t('contacts.moveCopy')"
          :move-targets="detailMoveTargets"
          :copy-targets="detailCopyTargets"
          @pick="onTransfer"
        />
      </div>
    </div>

    <div class="detail-body">
      <!-- Phones -->
      <div v-if="contactsStore.selectedContact.phones.length > 0" class="detail-group">
        <span class="detail-label">{{ $t('contacts.phone') }}</span>
        <div v-for="(ph, i) in contactsStore.selectedContact.phones" :key="i" class="detail-entry">
          <a :href="`tel:${ph.value.replace(/[^\d+*#]/g, '')}`" class="detail-link">{{ ph.value }}</a>
          <span v-if="typeLabel(ph.types)" class="badge">{{ typeLabel(ph.types) }}</span>
        </div>
      </div>

      <!-- Emails -->
      <div v-if="contactsStore.selectedContact.emails.length > 0" class="detail-group">
        <span class="detail-label">{{ $t('contacts.email') }}</span>
        <div v-for="(em, i) in contactsStore.selectedContact.emails" :key="i" class="detail-entry">
          <a :href="`mailto:${em.value}`" class="detail-link">{{ em.value }}</a>
          <span v-if="typeLabel(em.types)" class="badge">{{ typeLabel(em.types) }}</span>
        </div>
      </div>

      <!-- Websites -->
      <div v-if="contactsStore.selectedContact.urls.length > 0" class="detail-group">
        <span class="detail-label">{{ $t('contacts.website') }}</span>
        <div v-for="(u, i) in contactsStore.selectedContact.urls" :key="i" class="detail-entry">
          <a
            v-if="safeHref(u.value)"
            :href="safeHref(u.value)!"
            target="_blank"
            rel="noopener noreferrer"
            class="detail-link"
          >
            {{ u.value }}
          </a>
          <template v-else>{{ u.value }}</template>
          <span v-if="typeLabel(u.types)" class="badge">{{ typeLabel(u.types) }}</span>
        </div>
      </div>

      <!-- Addresses -->
      <div v-if="contactsStore.selectedContact.addresses.length > 0" class="detail-group">
        <span class="detail-label">{{ $t('contacts.address') }}</span>
        <div v-for="(ad, i) in contactsStore.selectedContact.addresses" :key="i" class="detail-address">
          <span v-if="typeLabel(ad.types)" class="badge mb-1">{{ typeLabel(ad.types) }}</span>
          <a :href="mapUrl(ad)" target="_blank" rel="noopener noreferrer" class="detail-link">
            <p v-for="(line, j) in addressLinesFor(ad)" :key="j">{{ line }}</p>
          </a>
        </div>
      </div>

      <!-- Birthday / Anniversary -->
      <div v-if="contactsStore.selectedContact.birthday" class="detail-group">
        <span class="detail-label">{{ $t('contact.birthday') }}</span>
        <div class="detail-entry">{{ formatDate(contactsStore.selectedContact.birthday) }}</div>
      </div>
      <div v-if="contactsStore.selectedContact.anniversary" class="detail-group">
        <span class="detail-label">{{ $t('contact.anniversary') }}</span>
        <div class="detail-entry">{{ formatDate(contactsStore.selectedContact.anniversary) }}</div>
      </div>

      <!-- Notes -->
      <div v-if="contactsStore.selectedContact.notes" class="detail-group">
        <span class="detail-label">{{ $t('contact.notes') }}</span>
        <div class="detail-notes">{{ contactsStore.selectedContact.notes }}</div>
      </div>

      <p class="detail-foot">
        {{ contactsStore.bookOf(contactsStore.selectedContact)?.displayName }}<template v-if="selectedReadOnly">
          · {{ $t('contacts.readOnly') }}</template
        >
        · vCard
        {{ contactsStore.selectedContact.version }}
      </p>
    </div>
  </div>

  <!-- View Mode: Empty Selection -->
  <div v-else class="detail-card empty-card">
    <div class="empty-state">
      <svg class="empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
      <h3>{{ $t('contacts.noneSelected') }}</h3>
      <p>{{ $t('contacts.noneSelectedHint') }}</p>
      <button v-if="canCreate" class="btn btn-primary mt-3" @click="emit('create')">+ {{ $t('contacts.newContact') }}</button>
    </div>
  </div>

  <ConfirmDialog
    v-if="confirmingDelete"
    :title="$t('contacts.confirmDeleteTitle')"
    :message="$t('contacts.confirmDelete', { name: confirmingDelete.fullName })"
    :confirm-label="$t('common.delete')"
    @confirm="onDeleteContact"
    @cancel="confirmingDelete = null"
  />
</template>

<style scoped src="../../styles/contacts-shared.css"></style>

<style scoped>
.detail-header {
  display: flex;
  align-items: center;
  gap: 1.25rem;
  padding-bottom: 1.25rem;
  border-bottom: 1px solid var(--color-border);
}

.detail-avatar {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-size: 1.3rem;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.detail-titles {
  flex: 1;
  min-width: 0;
}

.detail-name {
  margin: 0;
  font-size: 1.4rem;
  font-weight: 700;
  color: var(--color-text);
}

.detail-org {
  margin: 0.25rem 0 0;
  font-size: 0.9rem;
  color: var(--color-text-muted);
}

.detail-actions {
  display: flex;
  gap: 0.5rem;
}

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.detail-group {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.detail-label {
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--color-text-faint);
}

.detail-entry {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.92rem;
  color: var(--color-text);
}

.detail-link {
  color: var(--color-primary);
  text-decoration: none;
}

.detail-link:hover {
  text-decoration: underline;
}

.detail-address {
  font-size: 0.9rem;
  line-height: 1.45;
}

.detail-address p {
  margin: 0;
}

.detail-notes {
  white-space: pre-wrap;
  font-size: 0.88rem;
  line-height: 1.5;
  background: var(--color-surface-hover);
  border: 1px solid var(--color-border);
  padding: 0.75rem 1rem;
  border-radius: var(--radius-sm);
  color: var(--color-text);
}

.badge {
  font-size: 0.68rem;
  text-transform: uppercase;
  font-weight: 600;
  padding: 0.15rem 0.45rem;
  border-radius: var(--radius-sm);
  background: var(--color-surface-hover);
  color: var(--color-text-muted);
  border: 1px solid var(--color-border);
}

.mb-1 {
  margin-bottom: 0.35rem;
  display: inline-block;
}

.empty-card {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-state {
  text-align: center;
  padding: 2.5rem 1rem;
  color: var(--color-text-muted);
}

.empty-icon {
  width: 44px;
  height: 44px;
  margin-bottom: 0.75rem;
  color: var(--color-text-faint);
}

.empty-state h3 {
  margin: 0 0 0.35rem;
  color: var(--color-text);
  font-size: 1.05rem;
}

.empty-state p {
  margin: 0;
  font-size: 0.88rem;
}

.mt-3 {
  margin-top: 1rem;
}

.chips--detail {
  margin: 0.4rem 0 0;
}

.detail-foot {
  margin: 1rem 0 0;
  font-size: 0.78rem;
  color: var(--color-text-faint);
}
</style>
