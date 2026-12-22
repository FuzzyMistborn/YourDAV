// A very small stand-in for a component testing library: mounts into the
// happy-dom document with a real pinia and the real translations.
import type { Contact } from '@yourdav/shared'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { createApp, nextTick, type App, type Component } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { i18n } from '../i18n.js'

let pinia: Pinia
let mounted: App[] = []

/** Call in beforeEach: stores set up by a test are the ones its components see. */
export function setup(): void {
  localStorage.clear()
  pinia = createPinia()
  setActivePinia(pinia)
}

/** Call in afterEach. */
export function cleanup(): void {
  for (const app of mounted) app.unmount()
  mounted = []
  document.body.innerHTML = ''
}

/** Listeners go in `props` as `onClose`, `onSelect` and so on. `vm` holds what the component exposes. */
export function mount(component: Component, props: Record<string, unknown> = {}): { root: HTMLElement; vm: unknown } {
  const root = document.body.appendChild(document.createElement('div'))
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:any(.*)*', component: {} }] })
  const app = createApp(component, props).use(pinia).use(i18n).use(router)
  const vm: unknown = app.mount(root)
  mounted.push(app)
  return { root, vm }
}

export function find<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string, text?: string): T {
  const match = [...root.querySelectorAll<T>(selector)].find((el) => !text || el.textContent.includes(text))
  if (!match) throw new Error(`No ${selector}${text ? ` containing "${text}"` : ''}`)
  return match
}

export async function click(root: ParentNode, selector: string, text?: string): Promise<void> {
  find(root, selector, text).click()
  await nextTick()
}

export async function type(input: HTMLElement, value: string): Promise<void> {
  ;(input as HTMLInputElement).value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

export function submit(form: HTMLElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

export function contact(given: string, extra: Partial<Contact> = {}): Contact {
  return {
    id: given.toLowerCase(),
    addressBookId: 'book',
    href: `/book/${given}.vcf`,
    etag: '"1"',
    uid: given,
    version: '3.0',
    fullName: given,
    name: { prefix: '', given, additional: '', family: '', suffix: '' },
    nickname: '',
    emails: [],
    phones: [],
    addresses: [],
    urls: [],
    categories: [],
    org: '',
    title: '',
    notes: '',
    birthday: '',
    anniversary: '',
    hasPhoto: false,
    ...extra,
  } as Contact
}
