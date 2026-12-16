import type {
  ContentVersionAlternate,
  EntryBlock,
  HollwareReader,
  SiteMenu,
} from '@hollware/client'
import { appendResponseHeader, getResponseHeader, type H3Event } from 'h3'
import { useFetch, useRequestEvent } from 'nuxt/app'
import {
  entryTags,
  fallbackTags,
  groupTags,
  listTags,
  menuTags,
  navigationTags,
  recordTags,
  siteTags,
} from './tags.ts'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { entryQuery, type EntryReadOptions } from './entry-options.ts'
import type { PageEntry, PageSection } from './types.ts'

export type { EntryReadOptions } from './entry-options.ts'
export type { PageEntry, PageSection } from './types.ts'

type Answer<Method extends keyof HollwareReader> = Awaited<ReturnType<HollwareReader[Method]>>

export interface HollwareFetching {
  readonly lazy?: boolean
  readonly server?: boolean
}

function pageRequest() {
  return useRequestEvent()
}

function carryCookies(event: ReturnType<typeof pageRequest>, response: Response): void {
  if (event === undefined) return
  const h3 = event as unknown as H3Event
  const sent = [getResponseHeader(h3, 'set-cookie') ?? []].flat().map(String)
  for (const cookie of response.headers.getSetCookie()) {
    if (!sent.includes(cookie)) appendResponseHeader(h3, 'set-cookie', cookie)
  }
}

export const hollwareTags = {
  entry: entryTags,
  list: listTags,
  group: groupTags,
  navigation: navigationTags,
  site: siteTags,
}

export function useHollwareTags(tags: readonly string[]): void {
  recordTags(pageRequest(), tags)
}

export interface EntryParts {
  readonly sections?: PageSection[]
  readonly blocks?: EntryBlock[]
  readonly release?: string | null
  readonly schemaVersion?: string
  readonly alternates?: ContentVersionAlternate[]
  readonly indexing?: 'index' | 'noindex'
  readonly fallbackFor?: string
}

export function useHollwareEntry(
  collection: MaybeRefOrGetter<string>,
  locale: MaybeRefOrGetter<string>,
  slug: MaybeRefOrGetter<string>,
  options: MaybeRefOrGetter<EntryReadOptions> = {},
  fetching: HollwareFetching = {},
) {
  const path = computed(
    () =>
      `/_hollware/entry/${encodeURIComponent(toValue(collection))}/${encodeURIComponent(toValue(locale))}/${encodeURIComponent(toValue(slug))}`,
  )
  const event = pageRequest()
  return useFetch<{ outcome: 'ok'; entry: PageEntry } & EntryParts>(path, {
    query: computed(() => entryQuery(toValue(options))),
    ...fetching,
    transform: (answer) => {
      recordTags(event, [
        ...entryTags(answer.entry),
        ...fallbackTags(toValue(collection), answer.fallbackFor, answer.entry.contentVersion),
      ])
      return answer
    },
    onResponseError: ({ response }) => carryCookies(event, response),
  })
}

export function useHollwareEntries(
  collection: MaybeRefOrGetter<string>,
  options: MaybeRefOrGetter<{
    contentVersion?: string
    locale?: string
    tag?: string
    limit?: number
    cursor?: string
    fallback?: boolean
  }> = {},
  fetching: HollwareFetching = {},
) {
  const path = computed(() => `/_hollware/entries/${encodeURIComponent(toValue(collection))}`)
  const event = pageRequest()
  return useFetch<{
    outcome: 'ok'
    contentVersion?: string
    locales?: string[]
    entries: PageEntry[]
    nextCursor: string | null
  }>(path, {
    query: computed(() => toValue(options)),
    ...fetching,
    transform: (answer) => {
      const { locale } = toValue(options)
      recordTags(
        event,
        listTags(toValue(collection), locale, answer.entries, answer.contentVersion),
      )
      for (const one of answer.locales ?? []) {
        recordTags(event, navigationTags(toValue(collection), one, answer.contentVersion))
      }
      return answer
    },
  })
}

export function useHollwareTranslations(
  collection: MaybeRefOrGetter<string>,
  group: MaybeRefOrGetter<string>,
  options: MaybeRefOrGetter<{ contentVersion?: string }> = {},
  fetching: HollwareFetching = {},
) {
  const path = computed(
    () =>
      `/_hollware/translations/${encodeURIComponent(toValue(collection))}/${encodeURIComponent(toValue(group))}`,
  )
  const event = pageRequest()
  return useFetch<{ outcome: 'ok'; entries: PageEntry[] }>(path, {
    query: computed(() => toValue(options)),
    ...fetching,
    transform: (answer) => {
      recordTags(
        event,
        groupTags(
          toValue(collection),
          toValue(group),
          answer.entries,
          toValue(options).contentVersion,
        ),
      )
      return answer
    },
  })
}

export function useHollwareNavigation(
  collection: MaybeRefOrGetter<string>,
  options: MaybeRefOrGetter<{ contentVersion?: string; locale?: string; fallback?: boolean }> = {},
  fetching: HollwareFetching = {},
) {
  const path = computed(() => `/_hollware/navigation/${encodeURIComponent(toValue(collection))}`)
  const event = pageRequest()
  return useFetch<Answer<'getNavigation'>>(path, {
    query: computed(() => toValue(options)),
    ...fetching,
    transform: (answer) => {
      for (const locale of answer.locales ?? [answer.locale]) {
        recordTags(event, navigationTags(toValue(collection), locale, answer.contentVersion))
      }
      return answer
    },
  })
}

export function useHollwareMenu(
  name: MaybeRefOrGetter<string>,
  options: MaybeRefOrGetter<{ contentVersion?: string; locale?: string }> = {},
  fetching: HollwareFetching = {},
) {
  const path = computed(() => `/_hollware/menu/${encodeURIComponent(toValue(name))}`)
  const event = pageRequest()
  return useFetch<SiteMenu>(path, {
    query: computed(() => toValue(options)),
    ...fetching,
    transform: (answer) => {
      recordTags(event, menuTags(answer))
      return answer
    },
  })
}

export interface PageAncestor {
  readonly slug: string
  readonly title: string
  readonly path: string | null
}

export function useHollwarePage(
  path: MaybeRefOrGetter<string>,
  options: MaybeRefOrGetter<EntryReadOptions> = {},
  fetching: HollwareFetching = {},
) {
  const event = pageRequest()
  return useFetch<
    | ({ outcome: 'ok'; entry: PageEntry; ancestors: PageAncestor[] } & EntryParts)
    | { outcome: 'redirect'; path: string; permanent?: false }
  >('/_hollware/page', {
    query: computed(() => ({ path: toValue(path), ...entryQuery(toValue(options)) })),
    ...fetching,
    transform: (answer) => {
      if (answer.outcome === 'ok') {
        recordTags(event, [
          ...entryTags(answer.entry),
          ...fallbackTags(answer.entry.collection, answer.fallbackFor, answer.entry.contentVersion),
        ])
      }
      return answer
    },
    onResponseError: ({ response }) => carryCookies(event, response),
  })
}

export function useHollwareSite(fetching: HollwareFetching = {}) {
  const event = pageRequest()
  return useFetch<Answer<'describeSite'>>('/_hollware/site', {
    ...fetching,
    transform: (answer) => {
      recordTags(event, siteTags())
      return answer
    },
  })
}
