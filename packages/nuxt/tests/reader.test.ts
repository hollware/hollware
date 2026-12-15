import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent, type H3Event } from 'h3'
import { describe, expect, it, vi } from 'vite-plus/test'

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({
    hollware: { site: 'blog', binding: 'HOLLWARE', url: '', token: '' },
  }),
}))

const { useHollware } = await import('../src/runtime/server/reader.ts')
const { tagsOf } = await import('../src/runtime/tags.ts')

class Binding {
  getEntry(_site: string, _collection: string, _slug: string, locale: string) {
    return Promise.resolve(
      locale === 'pt'
        ? { outcome: 'ok', entry: { id: 'ent_1' }, fallbackFor: 'pt' }
        : { outcome: 'ok', entry: { id: 'ent_1' } },
    )
  }
  listEntries() {
    return Promise.resolve({
      outcome: 'ok',
      entries: [{ id: 'ent_3' }],
      nextCursor: null,
      locales: ['pt', 'es'],
    })
  }
  getNavigation(_site: string, collection: string) {
    return Promise.resolve({
      outcome: 'ok',
      collection,
      locale: 'pt',
      locales: ['pt', 'es'],
      groups: [],
    })
  }
  search(site: string, query: string) {
    return Promise.resolve({ outcome: 'ok', results: [{ site, query }] })
  }
  listRedirects(site: string) {
    return Promise.resolve({ outcome: 'ok', redirects: [{ site }], nextCursor: null })
  }
  getMenu(_site: string, name: string) {
    return Promise.resolve(
      name === 'main'
        ? { outcome: 'ok', name, items: [], tags: ['site', 'entry:ent_2', 'group:help:pagos'] }
        : { outcome: 'not_found' },
    )
  }
  resolvePath(_site: string, path: string) {
    return Promise.resolve(
      path === '/nothing/'
        ? { outcome: 'not_found' }
        : path.startsWith('/pt/')
          ? {
              outcome: 'ok',
              collection: 'help',
              locale: 'es',
              slug: 'pagos',
              path,
              fallbackFor: 'pt',
            }
          : { outcome: 'ok', collection: 'help', locale: 'es', slug: 'pagos', path },
    )
  }
}

function eventWith(binding: unknown): H3Event {
  const request = new IncomingMessage(new Socket())
  const event = createEvent(request, new ServerResponse(request))
  event.context['cloudflare'] = { env: { HOLLWARE: binding } }
  return event
}

describe('useHollware over a service binding', () => {
  it('answers every method of a binding whose methods live on its prototype, as an RPC stub', async () => {
    const event = eventWith(new Binding())
    const { site, reader } = useHollware(event)

    expect(
      await Promise.all([
        reader.search(site, 'workers'),
        reader.listRedirects(site),
        reader.getEntry(site, 'blog', 'hello', 'en'),
      ]),
    ).toEqual([
      { outcome: 'ok', results: [{ site: 'blog', query: 'workers' }] },
      { outcome: 'ok', redirects: [{ site: 'blog' }], nextCursor: null },
      { outcome: 'ok', entry: { id: 'ent_1' } },
    ])
    expect(tagsOf(event)).toEqual(['entry:ent_1'])
  })
})

describe('resolvePath over a service binding', () => {
  it('tags the page with the navigation of the collection it resolves in, and nothing for a path no entry has', async () => {
    const found = eventWith(new Binding())
    const missing = eventWith(new Binding())

    await useHollware(found).reader.resolvePath('blog', '/ayuda/facturacion/pagos/')
    await useHollware(missing).reader.resolvePath('blog', '/nothing/')

    expect(tagsOf(found)).toEqual(['list:help:es'])
    expect(tagsOf(missing)).toEqual([])
  })
})

describe('a read that falls back to another locale', () => {
  it('tags the page with the list of the locale asked for too, which a publication in it purges', async () => {
    const entry = eventWith(new Binding())
    const page = eventWith(new Binding())
    const listing = eventWith(new Binding())
    const sidebar = eventWith(new Binding())

    await useHollware(entry).reader.getEntry('blog', 'help', 'pagos', 'pt')
    await useHollware(page).reader.resolvePath('blog', '/pt/ajuda/pagos/')
    await useHollware(listing).reader.listEntries('blog', 'help', { locale: 'pt' })
    await useHollware(sidebar).reader.getNavigation('blog', 'help', { locale: 'pt' })

    expect([tagsOf(entry), tagsOf(page), tagsOf(listing), tagsOf(sidebar)]).toEqual([
      ['entry:ent_1', 'list:help:pt'],
      ['list:help:es', 'list:help:pt'],
      ['list:help:pt', 'entry:ent_3', 'list:help:es'],
      ['list:help:pt', 'list:help:es'],
    ])
  })
})

describe('getMenu over a service binding', () => {
  it('tags the page with the tags of the menu, and with the site for a menu it has not', async () => {
    const found = eventWith(new Binding())
    const missing = eventWith(new Binding())

    await useHollware(found).reader.getMenu('blog', 'main', { locale: 'es' })
    await useHollware(missing).reader.getMenu('blog', 'footer')

    expect(tagsOf(found)).toEqual(['site', 'entry:ent_2', 'group:help:pagos'])
    expect(tagsOf(missing)).toEqual(['site'])
  })
})
