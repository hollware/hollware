import { describe, expect, it, vi } from 'vite-plus/test'

const calls: { path: string; server: unknown; lazy: unknown; query?: unknown }[] = []
const page: { context: Record<string, unknown> } = { context: {} }
const transforms: ((answer: Record<string, unknown>) => unknown)[] = []

vi.mock('nuxt/app', () => ({
  useRequestEvent: () => page,
  useFetch: (
    path: string | { value: string },
    options: {
      server?: unknown
      lazy?: unknown
      query?: { value: unknown }
      transform?: (answer: Record<string, unknown>) => unknown
    },
  ) => {
    if (options.transform !== undefined) transforms.push(options.transform)
    calls.push({
      path: typeof path === 'string' ? path : path.value,
      server: options.server,
      lazy: options.lazy,
      ...(options.query === undefined ? {} : { query: options.query.value }),
    })
    return {}
  },
}))

const composables = await import('../src/runtime/composables.ts')
const { tagsOf } = await import('../src/runtime/tags.ts')

describe('the composables of pages', () => {
  it('pass lazy and server to useFetch, so a prerendered page can read only in the browser', async () => {
    const fetching = { server: false, lazy: true }
    await composables.useHollwareEntry('blog', 'en', 'hello', {}, fetching)
    await composables.useHollwareEntries('blog', {}, fetching)
    await composables.useHollwareTranslations('blog', 'hello', {}, fetching)
    await composables.useHollwareNavigation('docs', {}, fetching)
    await composables.useHollwareSite(fetching)

    expect(calls.splice(0).map(({ query: _query, ...call }) => call)).toEqual([
      { path: '/_hollware/entry/blog/en/hello', server: false, lazy: true },
      { path: '/_hollware/entries/blog', server: false, lazy: true },
      { path: '/_hollware/translations/blog/hello', server: false, lazy: true },
      { path: '/_hollware/navigation/docs', server: false, lazy: true },
      { path: '/_hollware/site', server: false, lazy: true },
    ])
  })

  it('ask their route for some fields, some sections or the outline of an entry', async () => {
    await composables.useHollwareEntry('blog', 'en', 'hello', {
      sections: ['sec_1', 'sec_2'],
      fields: ['title'],
    })
    await composables.useHollwarePage('/en/blog/hello/', { outline: true }, { lazy: true })

    expect(calls.splice(0)).toEqual([
      {
        path: '/_hollware/entry/blog/en/hello',
        server: undefined,
        lazy: undefined,
        query: { fields: 'title', sections: 'sec_1,sec_2' },
      },
      {
        path: '/_hollware/page',
        server: undefined,
        lazy: true,
        query: { path: '/en/blog/hello/', outline: 'true' },
      },
    ])
  })

  it('give the page the tags of what a route of its own read, for the edge to purge it', () => {
    const { hollwareTags, useHollwareTags } = composables
    useHollwareTags(hollwareTags.list('jobs', 'es', [{ id: 'ent_1' }, { id: 'ent_2' }]))

    expect(tagsOf(page)).toEqual(['list:jobs:es', 'entry:ent_1', 'entry:ent_2'])
  })
})

describe('a version of the content', () => {
  it('goes to the routes of translations and lists, and ends the tags of what they answered', async () => {
    page.context = {}
    transforms.length = 0
    await composables.useHollwareTranslations('docs', 'g1', { contentVersion: '1.x' })
    await composables.useHollwareEntries('docs', { contentVersion: 'stable', locale: 'en' })
    await composables.useHollwareNavigation('docs', { contentVersion: '1.x' })

    expect(calls.splice(0).map(({ path, query }) => [path, query])).toEqual([
      ['/_hollware/translations/docs/g1', { contentVersion: '1.x' }],
      ['/_hollware/entries/docs', { contentVersion: 'stable', locale: 'en' }],
      ['/_hollware/navigation/docs', { contentVersion: '1.x' }],
    ])
    const [translations, entries, navigation] = transforms.splice(0)
    translations?.({ entries: [] })
    entries?.({ contentVersion: '1.x', entries: [] })
    navigation?.({ locale: 'en', contentVersion: '2.x' })
    expect(tagsOf(page)).toEqual(['group:docs:g1:1.x', 'list:docs:en:1.x', 'list:docs:en:2.x'])
  })
})

describe('a locale that falls back to another', () => {
  it('tags the page with the lists of the locales its entries, lists and navigation came from', async () => {
    page.context = {}
    transforms.length = 0
    await composables.useHollwareEntry('docs', 'pt', 'a')
    await composables.useHollwarePage('/pt/docs/a/')
    await composables.useHollwareEntries('docs', { locale: 'pt' })
    await composables.useHollwareNavigation('docs', { locale: 'pt', fallback: true })

    expect(calls.splice(0).map(({ query }) => query)[3]).toEqual({ locale: 'pt', fallback: true })
    const entry = { id: 'ent_1', collection: 'docs', locale: 'en' }
    const [one, path, list, navigation] = transforms.splice(0)
    one?.({ entry, fallbackFor: 'pt' })
    path?.({ outcome: 'ok', entry: { ...entry, id: 'ent_2' }, fallbackFor: 'es' })
    list?.({ entries: [], locales: ['pt', 'fr'] })
    navigation?.({ locale: 'pt', locales: ['pt', 'it'] })
    expect(tagsOf(page)).toEqual([
      'entry:ent_1',
      'list:docs:pt',
      'entry:ent_2',
      'list:docs:es',
      'list:docs:fr',
      'list:docs:it',
    ])
  })
})

describe('a menu', () => {
  it('goes to its route in the locale asked, and tags the page with the tags it answered', async () => {
    page.context = {}
    transforms.length = 0
    await composables.useHollwareMenu('main', { locale: 'es' })

    expect(calls.splice(0).map(({ path, query }) => [path, query])).toEqual([
      ['/_hollware/menu/main', { locale: 'es' }],
    ])
    transforms.splice(0)[0]?.({ outcome: 'ok', tags: ['site', 'entry:ent_1'] })
    expect(tagsOf(page)).toEqual(['site', 'entry:ent_1'])
  })
})
