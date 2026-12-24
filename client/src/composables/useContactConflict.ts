import type { Contact, ContactInput } from '@yourdav/shared'
import { computed, ref, shallowRef } from 'vue'
import { ApiRequestError } from '../api.js'
import { t } from '../i18n.js'
import { useContactsStore } from '../stores/contacts.js'

export type PendingConflict =
  // `session` is the editing session the save came from.
  | { kind: 'update'; contact: Contact; input: ContactInput; session: number }
  | { kind: 'delete'; contact: Contact }

// A save or delete that loses the etag race (412) reloads the book and asks
// whether to discard or reapply against the fresh etag -- last-write-wins, the
// same as the calendar side, rather than leaving a stale etag in the cache that
// would make every retry fail. Owned by the view: the reply can arrive after
// the editor or detail pane that sent the request has gone.
export function useContactConflict(closeSession: (session: number) => void) {
  const contactsStore = useContactsStore()
  const pendingConflict = shallowRef<PendingConflict | null>(null)
  const serverContact = ref<Contact | null>(null)
  const reapplying = ref(false)
  const serverVersion = computed(() => {
    const c = serverContact.value
    if (!c) return null
    return { title: c.fullName || t('contacts.noName'), detail: c.org || c.emails[0]?.value || c.phones[0]?.value || '' }
  })

  async function openConflict(conflict: PendingConflict): Promise<void> {
    await contactsStore.loadContacts(conflict.contact.addressBookId, true)
    // Its own book may no longer be the one on screen.
    serverContact.value = contactsStore.findContact(conflict.contact.addressBookId, conflict.contact.id) ?? null
    pendingConflict.value = conflict
  }

  /** Closes the dialog, handing back what it was about. */
  function takeConflict(): { conflict: PendingConflict | null; fresh: Contact | null } {
    const taken = { conflict: pendingConflict.value, fresh: serverContact.value }
    pendingConflict.value = null
    serverContact.value = null
    return taken
  }

  async function deleteContact(contact: Contact): Promise<void> {
    try {
      await contactsStore.deleteContact(contact)
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 412) {
        await openConflict({ kind: 'delete', contact })
        return
      }
      contactsStore.error = err instanceof ApiRequestError ? err.message : t('contacts.deleteFailed')
    }
  }

  // Edits are dropped: the form would otherwise keep showing a version that no
  // longer exists (or, if it was deleted elsewhere, has nothing to save onto).
  function discard(): void {
    const { conflict } = takeConflict()
    if (conflict?.kind === 'update') closeSession(conflict.session)
  }

  async function reapply(): Promise<void> {
    const { conflict, fresh } = takeConflict()
    if (!conflict || !fresh) return
    if (conflict.kind === 'delete') return deleteContact(fresh)

    reapplying.value = true
    try {
      await contactsStore.updateContact(fresh, conflict.input)
      closeSession(conflict.session)
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 412) {
        await openConflict({ ...conflict, contact: fresh })
        return
      }
      contactsStore.error = err instanceof ApiRequestError ? err.message : t('contacts.saveFailed')
    } finally {
      reapplying.value = false
    }
  }

  return { pendingConflict, serverVersion, reapplying, openConflict, deleteContact, discard, reapply }
}

export type ContactConflicts = ReturnType<typeof useContactConflict>
