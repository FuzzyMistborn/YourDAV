import { describe, expect, it } from 'vitest'
import { LANGUAGE_REGISTRY } from '../languages.js'

// Every catalog must mirror en.json: a key missing from one silently falls
// back to English at runtime, and a mismatched {placeholder} or plural count
// breaks the message.
const files = import.meta.glob<Record<string, unknown>>('./*.json', { eager: true, import: 'default' })
const catalogs = Object.fromEntries(
  Object.entries(files).map(([path, messages]) => [path.replace(/^\.\/(.*)\.json$/, '$1'), messages]),
)

type Flat = Record<string, string>

function flatten(node: Record<string, unknown>, prefix = ''): Flat {
  const out: Flat = {}
  for (const [key, value] of Object.entries(node)) {
    const path = prefix + key
    if (typeof value === 'string') out[path] = value
    else if (value && typeof value === 'object') Object.assign(out, flatten(value as Record<string, unknown>, `${path}.`))
    else throw new Error(`${path}: messages must be strings or objects`)
  }
  return out
}

const placeholders = (message: string) => [...new Set([...message.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort()
const pluralForms = (message: string) => message.split('|').length

const english = flatten(catalogs.en!)
const others = Object.keys(catalogs).filter((code) => code !== 'en')

describe('locale catalogs', () => {
  it('has a catalog for every registered language and no unregistered ones', () => {
    expect(Object.keys(catalogs).sort()).toEqual(Object.keys(LANGUAGE_REGISTRY).sort())
  })

  it.each(others)('%s has exactly the keys of en.json', (code) => {
    const keys = Object.keys(flatten(catalogs[code]!))
    expect(keys.filter((k) => !(k in english)), 'keys not in en.json').toEqual([])
    expect(Object.keys(english).filter((k) => !keys.includes(k)), 'keys missing').toEqual([])
  })

  it.each(others)('%s keeps the {placeholders} of en.json', (code) => {
    const catalog = flatten(catalogs[code]!)
    const mismatched = Object.keys(english).filter(
      (k) => k in catalog && placeholders(catalog[k]!).join() !== placeholders(english[k]!).join(),
    )
    expect(mismatched).toEqual([])
  })

  it.each(others)('%s has the same number of plural forms as en.json', (code) => {
    const catalog = flatten(catalogs[code]!)
    const mismatched = Object.keys(english).filter((k) => k in catalog && pluralForms(catalog[k]!) !== pluralForms(english[k]!))
    expect(mismatched).toEqual([])
  })
})
