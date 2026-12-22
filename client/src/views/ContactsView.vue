<script setup lang="ts">
import type { Contact, ContactInput } from '@yourdav/shared'
import { computed, onMounted, ref } from 'vue'
import ContactDetail from '../components/contacts/ContactDetail.vue'
import ContactEditor from '../components/contacts/ContactEditor.vue'
import ContactList from '../components/contacts/ContactList.vue'
import ContactSidebar from '../components/contacts/ContactSidebar.vue'
import ConflictDialog from '../components/ConflictDialog.vue'
import { useContactActions } from '../composables/useContactActions.js'
import { useContactConflict } from '../composables/useContactConflict.js'
import { t } from '../i18n.js'
import { useContactsStore } from '../stores/contacts.js'

const contactsStore = useContactsStore()
const actions = useContactActions()

const isEditing = ref(false)
const isCreating = ref(false)
const editing = computed(() => isCreating.value || isEditing.value)
// Bumped for each editing session so the editor starts with a fresh form.
const editorSession = ref(0)

// The selected book (a concrete one, not "all") being read-only blocks creating;
// whether one contact can be edited depends on the book that contact lives in.
const canCreate = computed(() => !!contactsStore.createTargetBook && !contactsStore.activeBook?.readOnly)

const conflicts = useContactConflict((session) => {
  if (session === editorSession.value) closeEditor()
})
const { pendingConflict, serverVersion } = conflicts

function attemptedName(input: ContactInput): string {
  return input.fullName || [input.name.given, input.name.family].filter(Boolean).join(' ') || t('contacts.noName')
}

onMounted(async () => {
  await contactsStore.loadAddressBooks()
})

function closeEditor(): void {
  isEditing.value = false
  isCreating.value = false
}

function selectContact(contact: Contact): void {
  contactsStore.selectedId = contact.id
  closeEditor()
}

function startCreate(): void {
  if (!canCreate.value) return
  contactsStore.selectedId = null
  editorSession.value++
  isEditing.value = false
  isCreating.value = true
}

function startEdit(): void {
  const c = contactsStore.selectedContact
  if (!c || contactsStore.isReadOnly(c)) return
  editorSession.value++
  isCreating.value = false
  isEditing.value = true
}
</script>

<template>
  <div class="layout">
    <ContactSidebar :can-create="canCreate" @create="startCreate" @leave="closeEditor" />

    <!-- Main Content: Framed inside the exact same card style as CalendarView -->
    <main class="main">
      <div class="contacts-card">
        <ContactList :actions="actions" :creating="isCreating" @select="selectContact" />

        <section class="contact-detail-pane">
          <ContactEditor
            v-if="editing"
            :key="editorSession"
            :session="editorSession"
            :is-creating="isCreating"
            :conflicts="conflicts"
            @close="closeEditor"
          />
          <ContactDetail
            v-else
            :actions="actions"
            :conflicts="conflicts"
            :can-create="canCreate"
            @create="startCreate"
            @edit="startEdit"
          />
        </section>
      </div>
    </main>

    <ConflictDialog
      v-if="pendingConflict"
      :kind="pendingConflict.kind"
      noun="contact"
      :server-version="serverVersion"
      :attempted-summary="pendingConflict.kind === 'update' ? attemptedName(pendingConflict.input) : ''"
      @discard="conflicts.discard"
      @reapply="conflicts.reapply"
    />
  </div>
</template>

<style scoped>
/* Top-level layout: Exactly matching CalendarView.vue */
.layout {
  display: flex;
  height: 100vh;
  background: var(--color-bg);
}

/* Main & Card: Exactly matching CalendarView.vue framing */
.main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
}

.contacts-card {
  flex: 1;
  min-height: 0;
  background: var(--color-surface);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  border: 1px solid var(--color-border);
  display: flex;
  overflow: hidden;
}

/* Contact Details Pane (Right of Card) */
.contact-detail-pane {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 1.5rem 2rem;
  background: var(--color-surface);
}
</style>
