// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { api, ApiRequestError } from '../api.js'
import { cleanup, click, contact, find, mount, setup, submit, type } from '../test/mount.js'
import ContactsView from './ContactsView.vue'

const book = { id: 'book', url: 'https://dav/book/', displayName: 'Friends', description: null, readOnly: false, ctag: null }
const items = (root: HTMLElement) => [...root.querySelectorAll('.contact-item__name')].map((el) => el.textContent.trim())

async function render(contacts = [contact('Ada'), contact('Grace')]) {
  vi.spyOn(api, 'getAddressBooks').mockResolvedValue([book])
  vi.spyOn(api, 'getContacts').mockResolvedValue(contacts)
  const { root } = mount(ContactsView)
  await vi.waitFor(() => expect(items(root)).toHaveLength(contacts.length))
  return root
}

beforeEach(setup)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ContactsView', () => {
  it('shows the picked contact, and a fresh form for each editing session', async () => {
    const root = await render()
    await click(root, '.contact-item', 'Ada')
    expect(find(root, '.detail-name').textContent).toContain('Ada')

    await click(root, '.detail-actions button', 'Edit')
    const given = () => find<HTMLInputElement>(root, '.edit-form .form-row input')
    expect(given().value).toBe('Ada')
    await type(given(), 'Changed')

    // Picking someone else closes the editor and drops the draft.
    await click(root, '.contact-item', 'Grace')
    expect(root.querySelector('.edit-form')).toBeNull()
    await click(root, '.detail-actions button', 'Edit')
    expect(given().value).toBe('Grace')

    await click(root, '.sidebar__new')
    expect(given().value).toBe('')
  })

  it('offers to reapply an edit that lost the etag race, against the fresh etag', async () => {
    const root = await render()
    const update = vi
      .spyOn(api, 'updateContact')
      .mockRejectedValueOnce(new ApiRequestError(412, { error: 'conflict', message: 'changed' }))
      .mockImplementation(async (_book, body) => contact('Ada', { notes: body.notes }))
    await click(root, '.contact-item', 'Ada')
    await click(root, '.detail-actions button', 'Edit')
    await type(find(root, '.edit-form textarea'), 'mine')
    vi.mocked(api.getContacts).mockResolvedValue([contact('Ada', { etag: '"2"' }), contact('Grace')])
    submit(find(root, '.edit-form'))

    await vi.waitFor(() => find(root, '.overlay .dialog__version'))
    find(root, '.overlay .btn-primary').click()
    await vi.waitFor(() => expect(find(root, '.detail-notes').textContent).toContain('mine'))
    expect(update).toHaveBeenLastCalledWith('book', expect.objectContaining({ etag: '"2"', notes: 'mine' }))
  })

  it('deletes only after confirmation', async () => {
    const root = await render()
    const remove = vi.spyOn(api, 'deleteContact').mockResolvedValue(undefined)
    await click(root, '.contact-item', 'Ada')
    await click(root, '.detail-actions button', 'Delete')
    expect(remove).not.toHaveBeenCalled()
    await click(root, '.overlay .btn-danger')
    await vi.waitFor(() => expect(items(root)).toEqual(['Grace']))
    expect(remove).toHaveBeenCalledWith('book', '/book/Ada.vcf', '"1"')
  })

  it('batch-deletes the ticked contacts and reports it', async () => {
    const root = await render([contact('Ada'), contact('Alan'), contact('Grace')])
    const remove = vi.spyOn(api, 'deleteContact').mockResolvedValue(undefined)
    await click(root, '.contacts-list-header .btn-text')
    const [ada, , grace] = root.querySelectorAll<HTMLInputElement>('.contact-item__check')
    ada!.click()
    grace!.click()
    await nextTick()
    await click(root, '.batch-bar .btn-danger')
    await click(root, '.overlay .btn-danger')
    await vi.waitFor(() => expect(items(root)).toEqual(['Alan']))
    expect(remove).toHaveBeenCalledTimes(2)
    expect(find(root, '.list-status').textContent).toContain('2')
  })

  it('hides editing and creating in a read-only address book', async () => {
    vi.spyOn(api, 'getAddressBooks').mockResolvedValue([{ ...book, readOnly: true }])
    vi.spyOn(api, 'getContacts').mockResolvedValue([contact('Ada')])
    const { root } = mount(ContactsView)
    await vi.waitFor(() => expect(items(root)).toEqual(['Ada']))
    await click(root, '.contact-item', 'Ada')
    expect(find<HTMLButtonElement>(root, '.sidebar__new').disabled).toBe(true)
    expect([...root.querySelectorAll('.detail-actions button')].map((b) => b.textContent)).not.toContain('Edit')
  })

  it("saves to the contact the editor was opened for, not one re-selected by an earlier save", async () => {
    const root = await render()
    let finish!: () => void
    const update = vi
      .spyOn(api, 'updateContact')
      .mockImplementationOnce(
        (_book, body) => new Promise((resolve) => (finish = () => resolve(contact('Ada', { notes: body.notes })))),
      )
      .mockImplementation(async () => contact('Grace'))
    await click(root, '.contact-item', 'Ada')
    await click(root, '.detail-actions button', 'Edit')
    submit(find(root, '.edit-form'))
    await click(root, '.contact-item', 'Grace')
    await click(root, '.detail-actions button', 'Edit')
    finish()
    await new Promise((resolve) => setTimeout(resolve))
    submit(find(root, '.edit-form'))
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    expect(update.mock.calls[1]![1]).toMatchObject({ href: '/book/Grace.vcf', name: { given: 'Grace' } })
  })

  it('can reapply a conflicting edit after you have switched address books', async () => {
    vi.spyOn(api, 'getAddressBooks').mockResolvedValue([book, { ...book, id: 'other', displayName: 'Work' }])
    vi.spyOn(api, 'getContacts').mockImplementation(async (id) => (id === 'book' ? [contact('Ada')] : []))
    const { root } = mount(ContactsView)
    await vi.waitFor(() => expect(items(root)).toEqual(['Ada']))
    let fail!: () => void
    vi.spyOn(api, 'updateContact').mockImplementation(
      () => new Promise((_, reject) => (fail = () => reject(new ApiRequestError(412, { error: 'conflict', message: 'x' })))),
    )
    await click(root, '.address-books__item', 'Friends')
    await click(root, '.contact-item', 'Ada')
    await click(root, '.detail-actions button', 'Edit')
    submit(find(root, '.edit-form'))
    await click(root, '.address-books__item', 'Work')
    fail()
    await vi.waitFor(() => find(root, '.overlay .dialog__version'))
    expect(find(root, '.overlay .btn-primary')).toBeTruthy()
  })

  it.each(['save', 'delete'])('still reports a %s conflict after you have moved on', async (action) => {
    const root = await render()
    let fail!: () => void
    const lost = () =>
      new Promise<never>((_, reject) => (fail = () => reject(new ApiRequestError(412, { error: 'conflict', message: 'x' }))))
    vi.spyOn(api, 'updateContact').mockImplementation(lost)
    vi.spyOn(api, 'deleteContact').mockImplementation(lost)
    await click(root, '.contact-item', 'Ada')
    if (action === 'save') {
      await click(root, '.detail-actions button', 'Edit')
      submit(find(root, '.edit-form'))
    } else {
      await click(root, '.detail-actions button', 'Delete')
      await click(root, '.overlay .btn-danger')
    }
    await click(root, '.contact-item', 'Grace')
    await click(root, '.detail-actions button', 'Edit')
    fail()
    await vi.waitFor(() => find(root, '.overlay .dialog__version'))
    // Discarding it leaves the other contact's editor alone.
    find(root, '.overlay .btn-ghost').click()
    await nextTick()
    expect(find<HTMLInputElement>(root, '.edit-form .form-row input').value).toBe('Grace')
  })
})
