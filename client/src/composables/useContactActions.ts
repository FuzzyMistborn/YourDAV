import { ref } from 'vue'
import { t } from '../i18n.js'
import { useContactsStore } from '../stores/contacts.js'

/** What the list and detail panes share: one busy flag and one status line. */
export function useContactActions() {
  const contactsStore = useContactsStore()
  const working = ref(false)
  const status = ref<{ text: string; error: boolean } | null>(null)
  let statusTimer: ReturnType<typeof setTimeout> | undefined

  function flash(text: string, error = false): void {
    status.value = { text, error }
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => (status.value = null), error ? 8000 : 4000)
  }

  function contactCount(n: number): string {
    return t('contacts.count', { n }, n)
  }

  type BatchKind = 'moved' | 'copied' | 'added' | 'removed' | 'deleted'

  /** Summarises a batch result as a status line. */
  function report(kind: BatchKind, r: { done: number; failed: number }, params: { book?: string; group?: string } = {}): void {
    if (r.failed === 0) flash(t(`contacts.batch.${kind}`, { n: r.done, ...params }, r.done))
    else flash(t(`contacts.batch.${kind}Partial`, { done: r.done, failed: r.failed, ...params }), true)
  }

  async function guarded(fn: () => Promise<void>): Promise<void> {
    if (working.value) return
    working.value = true
    try {
      await fn()
    } catch (err) {
      flash(err instanceof Error ? err.message : t('common.somethingWrong'), true)
    } finally {
      working.value = false
    }
  }

  function bookName(id: string): string {
    return contactsStore.booksById.get(id)?.displayName ?? t('contacts.theBook')
  }

  return { status, working, flash, guarded, report, bookName, contactCount }
}

export type ContactActions = ReturnType<typeof useContactActions>
