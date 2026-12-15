import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent, type H3Event } from 'h3'
import { describe, expect, it, vi } from 'vite-plus/test'

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({
    hollware: { site: 'site', binding: 'HOLLWARE', previewBinding: 'NONE', url: '', token: '' },
  }),
}))

const { entryOptionsOf, entryQuery } = await import('../src/runtime/entry-options.ts')
const { tagsOf } = await import('../src/runtime/tags.ts')
const routes = {
  entry: (await import('../src/runtime/server/routes/entry.ts')).default,
  entries: (await import('../src/runtime/server/routes/entries.ts')).default,
  menu: (await import('../src/runtime/server/routes/menu.ts')).default,
  navigation: (await import('../src/runtime/server/routes/navigation.ts')).default,
  page: (await import('../src/runtime/server/routes/page.ts')).default,
  translations: (await import('../src/runtime/server/routes/translations.ts')).default,
}

const ALTERNATES = [{ contentVersion: '1.x', label: 'Version 1', path: '/docs/1.x/a/', url: null }]

const ENTRY = {
  id: 'ent_1',
  collection: 'docs',
  contentVersion: '2.x',
  locale: 'en',
  slug: 'a',
  parent: null,
  slugPath: 'a',
  path: '/docs/a/',
  translationGroup: 'g1',
  frontmatter: {},
  tags: [],
  publishedAt: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
}

class Binding {
  readonly calls: unknown[][] = []

  getEntry(...args: unknown[]) {
    this.calls.push(['get', ...args])
    return Promise.resolve({
      outcome: 'ok',
      entry: ENTRY,
      alternates: ALTERNATES,
      indexing: 'noindex',
    })
  }

  listEntries(...args: unknown[]) {
    this.calls.push(['list', ...args])
    return Promise.resolve({
      outcome: 'ok',
      contentVersion: '1.x',
      entries: [],
      nextCursor: null,
      ...(Object(args[2]).locale === 'pt' ? { locales: ['pt', 'en'] } : {}),
    })
  }

  getTranslations(...args: unknown[]) {
    this.calls.push(['translations', ...args])
    return Promise.resolve({ outcome: 'ok', entries: [] })
  }

  getNavigation(...args: unknown[]) {
    this.calls.push(['navigation', ...args])
    return Promise.resolve({
      outcome: 'ok',
      collection: 'docs',
      contentVersion: '2.x',
      locale: 'en',
      groups: [],
    })
  }

  getMenu(...args: unknown[]) {
    this.calls.push(['menu', ...args])
    return Promise.resolve({
      outcome: 'ok',
      name: 'main',
      locale: 'es',
      revision: 1,
      label: null,
      items: [],
      tags: ['site', 'entry:ent_1'],
    })
  }

  resolvePath(_site: string, path: string) {
    this.calls.push(['resolve', path])
    const where = { collection: 'docs', locale: 'en', slug: 'a' }
    if (path === '/docs/stable/a/') {
      return Promise.resolve({ outcome: 'redirect', ...where, path: '/docs/a/', permanent: false })
    }
    if (path === '/pt/docs/a/') {
      return Promise.resolve({ outcome: 'ok', ...where, path: '/docs/a/', fallbackFor: 'pt' })
    }
    if (path === '/docs/2.x/a/') {
      return Promise.resolve({ outcome: 'ok', ...where, contentVersion: '2.x', path: '/docs/a/' })
    }
    return Promise.resolve({ outcome: 'not_found', contentVersion: '2.x', alternates: ALTERNATES })
  }
}

function eventAt(url: string, binding: Binding, params: Record<string, string> = {}): H3Event {
  const request = new IncomingMessage(new Socket())
  request.url = url
  request.method = 'GET'
  const event = createEvent(request, new ServerResponse(request))
  event.context['cloudflare'] = { env: { HOLLWARE: binding } }
  event.context.params = params
  return event
}

describe('a version of the content', () => {
  it('goes from a page to the entry route in the query, and back', () => {
    expect(entryQuery({ contentVersion: '1.x', outline: true })).toEqual({
      contentVersion: '1.x',
      outline: 'true',
    })
    expect(entryOptionsOf({ contentVersion: '1.x' })).toEqual({ contentVersion: '1.x' })
  })

  it('is read by the routes of lists, translations and navigation, and ends their tags', async () => {
    const binding = new Binding()
    const events = [
      eventAt('/_hollware/entries/docs?contentVersion=stable&locale=en', binding, {
        collection: 'docs',
      }),
      eventAt('/_hollware/translations/docs/g1?contentVersion=1.x', binding, {
        collection: 'docs',
        group: 'g1',
      }),
      eventAt('/_hollware/navigation/docs?contentVersion=2.x', binding, { collection: 'docs' }),
    ] as const

    const listed = await routes.entries(events[0])
    await routes.translations(events[1])
    await routes.navigation(events[2])

    expect(binding.calls).toEqual([
      ['list', 'site', 'docs', { contentVersion: 'stable', locale: 'en' }],
      ['translations', 'site', 'docs', 'g1', { contentVersion: '1.x' }],
      ['navigation', 'site', 'docs', { contentVersion: '2.x' }],
    ])
    expect(listed).toEqual({ outcome: 'ok', contentVersion: '1.x', entries: [], nextCursor: null })
    expect(events.map(tagsOf)).toEqual([
      ['list:docs:en:1.x'],
      ['group:docs:g1:1.x'],
      ['list:docs:en:2.x'],
    ])
  })

  it('is read by the route of a menu, in the locale asked, which tags the page with its answer', async () => {
    const binding = new Binding()
    const event = eventAt('/_hollware/menu/main?contentVersion=2.x&locale=es', binding, {
      name: 'main',
    })

    const read = await routes.menu(event)

    expect(binding.calls).toEqual([
      ['menu', 'site', 'main', { contentVersion: '2.x', locale: 'es' }],
    ])
    expect(read).toMatchObject({ outcome: 'ok', name: 'main', locale: 'es' })
    expect(tagsOf(event)).toEqual(['site', 'entry:ent_1'])
  })

  it('reaches a page with the entry, its version, the other versions and its indexing', async () => {
    const binding = new Binding()
    const read = await routes.entry(
      eventAt('/_hollware/entry/docs/en/a?contentVersion=2.x', binding, {
        collection: 'docs',
        locale: 'en',
        slug: 'a',
      }),
    )

    expect(binding.calls).toEqual([
      ['get', 'site', 'docs', 'a', 'en', { contentVersion: '2.x', formats: ['document'] }],
    ])
    expect(read).toEqual({
      outcome: 'ok',
      entry: ENTRY,
      alternates: ALTERNATES,
      indexing: 'noindex',
    })
  })

  it('decides the version of a page by its path, redirects to stable for a while, and names the other versions of a missing page', async () => {
    const binding = new Binding()
    const page = eventAt('/_hollware/page?path=/docs/2.x/a/', binding)

    await routes.page(page)
    const temporary = await routes.page(eventAt('/_hollware/page?path=/docs/stable/a/', binding))
    const missing = await routes
      .page(eventAt('/_hollware/page?path=/docs/2.x/gone/', binding))
      .catch((error: unknown) => [Object(error).statusCode, Object(error).data])

    expect(binding.calls[1]).toEqual([
      'get',
      'site',
      'docs',
      'a',
      'en',
      { contentVersion: '2.x', formats: ['document'] },
    ])
    expect(tagsOf(page)).toEqual(['list:docs:en:2.x', 'entry:ent_1'])
    expect([temporary, missing]).toEqual([
      { outcome: 'redirect', path: '/docs/a/', permanent: false },
      [404, { contentVersion: '2.x', alternates: ALTERNATES }],
    ])
  })

  it('falls back from a locale on the routes of a page, a list and navigation, and says so', async () => {
    const binding = new Binding()
    const listing = eventAt('/_hollware/entries/docs?locale=pt&fallback=false', binding, {
      collection: 'docs',
    })

    const page = await routes.page(eventAt('/_hollware/page?path=/pt/docs/a/', binding))
    const listed = await routes.entries(listing)
    await routes.navigation(
      eventAt('/_hollware/navigation/docs?locale=pt&fallback=false', binding, {
        collection: 'docs',
      }),
    )

    expect(page).toMatchObject({ outcome: 'ok', fallbackFor: 'pt' })
    expect(Object(listed).locales).toEqual(['pt', 'en'])
    expect(binding.calls.slice(2)).toEqual([
      ['list', 'site', 'docs', { locale: 'pt', fallback: false }],
      ['navigation', 'site', 'docs', { locale: 'pt', fallback: false }],
    ])
  })
})
