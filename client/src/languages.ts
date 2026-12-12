import type { LocaleInput } from '@fullcalendar/vue3'
import en from './locales/en.json'

// The one place a language is registered. To add one:
//   1. create locales/<code>.json with the same keys as en.json
//      (locales/catalogs.test.ts checks keys, {placeholders} and plural forms);
//   2. add an entry below.
// Nothing else needs to change.

export type CatalogMessages = { [key: string]: string | CatalogMessages }

export interface RegionalDefaults {
  /** First day of the week. */
  weekStart: 'sunday' | 'monday'
  /** Clock style used until the user picks one. */
  timeFormat: '12h' | '24h'
  /** Field order of the contact address form. */
  addressFormat: 'us' | 'intl'
}

export interface LanguageDefinition {
  /** The language's own name, shown in Settings. */
  name: string
  /** Text direction. Defaults to 'ltr'. */
  dir?: 'ltr' | 'rtl'
  /** The message catalog: bundled (English, the fallback) or loaded on demand. */
  catalog: CatalogMessages | (() => Promise<{ default: CatalogMessages }>)
  /** FullCalendar's locale (month/day names, buttons). Omit for English, which is built in. */
  calendarLocale?: () => Promise<{ default: LocaleInput }>
  /**
   * vue-i18n plural rule: which "a | b | c" form a count selects. Omit for
   * the default (one form for 1, another for everything else).
   */
  pluralRule?: (choice: number, choicesLength: number) => number
  /** Week start, clock and address layout used until the user chooses. */
  regional: RegionalDefaults
}

export const LANGUAGE_REGISTRY = {
  en: {
    name: 'English',
    catalog: en,
    regional: { weekStart: 'sunday', timeFormat: '12h', addressFormat: 'us' },
  },
  fr: {
    name: 'Français',
    catalog: () => import('./locales/fr.json'),
    calendarLocale: () => import('@fullcalendar/vue3/locales/fr'),
    // French uses the singular for 0 as well as 1.
    pluralRule: (choice) => (choice === 0 || choice === 1 ? 0 : 1),
    regional: { weekStart: 'monday', timeFormat: '24h', addressFormat: 'intl' },
  },
  es: {
    name: 'Español',
    catalog: () => import('./locales/es.json'),
    calendarLocale: () => import('@fullcalendar/vue3/locales/es'),
    regional: { weekStart: 'monday', timeFormat: '24h', addressFormat: 'intl' },
  },
  eu: {
    name: 'Euskara',
    catalog: () => import('./locales/eu.json'),
    calendarLocale: () => import('@fullcalendar/vue3/locales/eu'),
    regional: { weekStart: 'monday', timeFormat: '24h', addressFormat: 'intl' },
  },
} as const satisfies Record<string, LanguageDefinition>

export type Locale = keyof typeof LANGUAGE_REGISTRY
