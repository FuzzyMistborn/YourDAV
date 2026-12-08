import type { Contact } from '@yourdav/shared'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiRequestError } from '../api.js'
import { useContactsStore } from './contacts.js'

// The real settings store needs a DOM; the contacts store only reads the sort order.
vi.mock('./settings.js', () => ({ useSettingsStore: () => ({ contactSortOrder: 'first' }) }))

const card = (id: string, etag: string) => ({ id, addressBookId: 'a', href: `${id}.vcf`, etag, categories: [] }) as unknown as Contact
const conflict = () => new ApiRequestError(412, { error: 'conflict', message: 'stale' })

// The cache holds etag "old"; the server has moved on to "new".
describe('contact conflicts reload the address book', () => {
  let store: ReturnType<typeof useContactsStore>
  const etags = () => store.contacts.map((c) => c.etag)

  beforeEach(async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
    setActivePinia(createPinia())
    store = useContactsStore()
    const getContacts = vi.spyOn(api, 'getContacts').mockResolvedValue([card('1', 'old'), card('2', 'old')])
    await store.selectAddressBook('a')
    getContacts.mockClear().mockResolvedValue([card('1', 'new'), card('2', 'new')])
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('on move', async () => {
    vi.spyOn(api, 'transferContact').mockRejectedValue(conflict())
    await expect(store.transferContact(card('1', 'old'), 'b', 'move')).rejects.toThrow('reloaded')
    expect(etags()).toEqual(['new', 'new'])
  })

  it('on merge', async () => {
    vi.spyOn(api, 'updateContact').mockRejectedValue(conflict())
    await expect(store.mergeContacts(card('1', 'old'), card('2', 'old'), {} as never)).rejects.toThrow('reloaded')
    expect(etags()).toEqual(['new', 'new'])
  })

  it('once per book for a batch', async () => {
    vi.spyOn(api, 'deleteContact').mockRejectedValue(conflict())
    expect(await store.deleteContacts([card('1', 'old'), card('2', 'old')])).toEqual({ done: 0, failed: 2 })
    expect(api.getContacts).toHaveBeenCalledTimes(1)
    expect(etags()).toEqual(['new', 'new'])
  })

  it('but not for other failures', async () => {
    vi.spyOn(api, 'transferContact').mockRejectedValue(new Error('offline'))
    await expect(store.transferContact(card('1', 'old'), 'b', 'move')).rejects.toThrow('offline')
    expect(api.getContacts).not.toHaveBeenCalled()
  })
})
