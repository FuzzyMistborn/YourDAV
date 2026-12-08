import type { LocaleInput } from '@fullcalendar/vue3'
import { Settings } from 'luxon'
import { shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'
import { type CatalogMessages, LANGUAGE_REGISTRY, type LanguageDefinition, type Locale, type RegionalDefaults } from './languages.js'

// Languages are registered in languages.ts; this file is the runtime around it.
export type { Locale, RegionalDefaults } from './languages.js'

// 'auto' follows the browser's language (navigator.languages) and falls back
// to English when none of them is supported.
export type LanguageSetting = 'auto' | Locale

export const LANGUAGE_STORAGE_KEY = 'app.language'

const FALLBACK: Locale = 'en'

// Widened so entries can be read without caring which optional fields each one sets.
const REGISTRY: Record<string, LanguageDefinition> = LANGUAGE_REGISTRY

/** Languages offered in Settings. Each is shown in its own name. */
export const LANGUAGES: { value: Locale; label: string }[] = (Object.keys(LANGUAGE_REGISTRY) as Locale[]).map((value) => ({
  value,
  label: REGISTRY[value]!.name,
}))

function isLocale(code: string): code is Locale {
  return Object.hasOwn(LANGUAGE_REGISTRY, code)
}

/** First supported language in the browser's preference list, else English. */
export function detectLocale(): Locale {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const base = tag.toLowerCase().split('-')[0]!
    if (isLocale(base)) return base
  }
  return FALLBACK
}

export function resolveLocale(setting: LanguageSetting): Locale {
  return setting === 'auto' ? detectLocale() : setting
}

export function loadLanguageSetting(): LanguageSetting {
  const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY)
  return stored !== null && isLocale(stored) ? stored : 'auto'
}

const english = LANGUAGE_REGISTRY[FALLBACK].catalog
const pluralRules: Record<string, NonNullable<LanguageDefinition['pluralRule']>> = {}
for (const [code, def] of Object.entries(REGISTRY)) if (def.pluralRule) pluralRules[code] = def.pluralRule

const messages: Record<string, CatalogMessages> = { [FALLBACK]: english }

export const i18n = createI18n({
  legacy: false,
  locale: FALLBACK as string,
  fallbackLocale: FALLBACK,
  // English is bundled; every other catalog is fetched the first time its language is used.
  messages,
  pluralRules,
})

/**
 * FullCalendar locale objects loaded so far. The array is replaced (never
 * mutated) when one arrives, so it is safe to hand to FullCalendar as an option.
 */
export const calendarLocales = shallowRef<LocaleInput[]>([])

const loaded = new Set<Locale>([FALLBACK])

async function ensureLoaded(locale: Locale): Promise<void> {
  if (loaded.has(locale)) return
  const def = REGISTRY[locale]!
  const [catalog, calendar] = await Promise.all([
    typeof def.catalog === 'function' ? def.catalog() : { default: def.catalog },
    def.calendarLocale?.(),
  ])
  i18n.global.setLocaleMessage(locale, catalog.default)
  if (calendar) calendarLocales.value = [...calendarLocales.value, calendar.default]
  loaded.add(locale)
}

/** Switches the UI language, fetching its catalog first if needed. */
export async function setLocale(locale: Locale): Promise<void> {
  await ensureLoaded(locale)
  i18n.global.locale.value = locale
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale
    document.documentElement.dir = REGISTRY[locale]!.dir ?? 'ltr'
  }
  // Luxon's toFormat month/weekday names follow this.
  Settings.defaultLocale = locale
}

/** Applies the saved language setting. Await it before mounting the app. */
export async function initLocale(): Promise<void> {
  await setLocale(resolveLocale(loadLanguageSetting()))
}

/** Translate outside a component (stores, lib/). Reactive: reads the live locale. */
export const t = i18n.global.t

/** The active locale, for Intl / toLocaleDateString / localeCompare (instead of `undefined`, which means "browser default"). */
export function currentLocale(): Locale {
  return i18n.global.locale.value as Locale
}

/** Week start, clock and address layout used until the user picks their own. */
export function regionalDefaults(locale: Locale = currentLocale()): RegionalDefaults {
  return REGISTRY[locale]?.regional ?? LANGUAGE_REGISTRY[FALLBACK].regional
}

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

/**
 * Compact weekday label ("Su", "Di") for 0 = Sunday .. 6 = Saturday. From the
 * catalog: cutting an Intl name short is ambiguous or meaningless in many languages.
 */
export function weekdayAbbrev(index: number): string {
  return t(`weekdayAbbrev.${WEEKDAY_KEYS[index]}`)
}

/** Weekday name for 0 = Sunday .. 6 = Saturday, in the active language (`style` as in Intl.DateTimeFormat). */
export function weekdayName(index: number, style: 'long' | 'short' | 'narrow' = 'short'): string {
  // 2023-01-01 was a Sunday.
  return new Intl.DateTimeFormat(currentLocale(), { weekday: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2023, 0, 1 + index)))
}
