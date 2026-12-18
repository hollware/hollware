import { en as uiEn, es as uiEs } from '@nuxt/ui/locale'
import { computed, ref, shallowRef } from 'vue'
import { latestOf } from '../lib/latest.ts'
import { filesGone, loadAgainOnce, RELOADED, sessionStore } from '../lib/stale.ts'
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

export async function startingCatalog(
  first: Locale,
  load: (locale: Locale) => Promise<Messages>,
  gone: () => void,
): Promise<{ readonly locale: Locale; readonly catalog: Messages }> {
  try {
    return { locale: first, catalog: await load(first) }
  } catch {
    const other = first === 'es' ? 'en' : 'es'
    const catalog = await load(other).catch((error: unknown) => {
      gone()
      throw error
    })
    return { locale: other, catalog }
  }
}

const starting = await startingCatalog(locale.value, catalogOf, () => {
  const session = sessionStore()
  if (session?.getItem(RELOADED) !== null) return
  loadAgainOnce(session, Date.now(), () => globalThis.location.reload())
})
if (starting.locale !== locale.value) {
  locale.value = starting.locale
  mark(starting.locale)
  filesGone.value += 1
}
const messages = shallowRef(starting.catalog)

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
