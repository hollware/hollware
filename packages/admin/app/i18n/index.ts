import { en as uiEn, es as uiEs } from '@nuxt/ui/locale'
import { computed, ref, shallowRef } from 'vue'
import { latestOf } from '../lib/latest.ts'
import { filesGone, orLoadAgain, sessionStore } from '../lib/stale.ts'
import type { Messages } from './en.ts'

export type Locale = 'en' | 'es'

export const LANGUAGES: readonly { readonly locale: Locale; readonly name: string }[] = [
  { locale: 'en', name: 'English' },
  { locale: 'es', name: 'Español' },
]

const KEY = 'hollware.locale'

async function catalogOf(locale: Locale): Promise<Messages> {
  return locale === 'es' ? (await import('./es.ts')).es : (await import('./en.ts')).en
}

function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'es'
}

export function initialLocale(stored: string | null, languages: readonly string[]): Locale {
  if (isLocale(stored)) return stored
  for (const language of languages) {
    const base = language.toLowerCase().split('-')[0]
    if (isLocale(base)) return base
  }
  return 'en'
}

function stored(): string | null {
  try {
    return globalThis.localStorage?.getItem(KEY) ?? null
  } catch {
    return null
  }
}

const locale = ref<Locale>(
  initialLocale(
    stored(),
    globalThis.navigator?.languages ?? [globalThis.navigator?.language ?? ''],
  ),
)

function mark(next: Locale): void {
  if (typeof document !== 'undefined') document.documentElement.lang = next
}
mark(locale.value)

const messages = shallowRef(
  await orLoadAgain(catalogOf(locale.value), sessionStore(), () =>
    globalThis.location.reload(),
  ).catch(() => {
    locale.value = locale.value === 'es' ? 'en' : 'es'
    mark(locale.value)
    filesGone.value += 1
    return catalogOf(locale.value)
  }),
)

export function useMessages() {
  return messages
}

export const currentLocale = computed(() => locale.value)

export const uiLocale = computed(() => (locale.value === 'es' ? uiEs : uiEn))

export const setLocale = latestOf(catalogOf, (next, catalog) => {
  messages.value = catalog
  locale.value = next
  try {
    globalThis.localStorage?.setItem(KEY, next)
  } catch {}
  mark(next)
})

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  )
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(locale.value).format(new Date(iso))
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(locale.value).format(value)
}
