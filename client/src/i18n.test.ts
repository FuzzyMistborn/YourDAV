import { afterEach, describe, expect, it } from 'vitest'
import { currentLocale, i18n, LANGUAGES, regionalDefaults, setLocale, t, weekdayAbbrev } from './i18n.js'
import { LANGUAGE_REGISTRY } from './languages.js'

afterEach(async () => {
  await setLocale('en')
})

describe('language registry', () => {
  it('offers every registered language under its own name', () => {
    expect(LANGUAGES.map((l) => l.value)).toEqual(Object.keys(LANGUAGE_REGISTRY))
  })

  it('gives each language week start, clock and address defaults', () => {
    for (const code of Object.keys(LANGUAGE_REGISTRY) as (keyof typeof LANGUAGE_REGISTRY)[]) {
      expect(regionalDefaults(code)).toEqual(LANGUAGE_REGISTRY[code].regional)
    }
  })
})

describe('setLocale', () => {
  it('switches the active locale and the translations', async () => {
    const [other] = LANGUAGES.map((l) => l.value).filter((v) => v !== 'en')
    if (!other) return
    await setLocale(other)
    expect(currentLocale()).toBe(other)
    expect(i18n.global.t('common.cancel')).not.toBe('')
    expect(t('common.cancel')).toBe(i18n.global.t('common.cancel'))
  })
})

describe('weekdayAbbrev', () => {
  it('follows the active language, starting at Sunday', async () => {
    const week = () => Array.from({ length: 7 }, (_, i) => weekdayAbbrev(i))
    expect(week()).toEqual(['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'])
    await setLocale('fr')
    expect(week()).toEqual(['Di', 'Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa'])
  })
})
