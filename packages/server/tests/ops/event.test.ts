import { compileSites } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { eventFor, siteEventFor } from '../../src/ops/event.ts'

const docs = {
  schema: { type: 'object', properties: { title: { type: 'string' } } },
  routes: { en: '/docs/:contentVersion/:slug/' },
}

const site = compileSites({
  docs: {
    locales: ['en'],
    defaultLocale: 'en',
    url: 'https://example.com',
    collections: {
      docs,
      'docs@2': docs,
      'docs@3': docs,
      'docs@4': docs,
      'docs@5': docs,
      'docs@6': docs,
    },
    contentVersions: {
      docs: {
        next: 7,
        aliases: { stable: '1.x' },
        versions: {
          docs: { key: '1.x', order: 1 },
          'docs@2': { key: '2.x', order: 2 },
          'docs@3': { key: '3.x', order: 3, visibility: 'unlisted' },
          'docs@4': { key: '4.x', order: 4, visibility: 'private' },
          'docs@5': { key: '5.x', order: 5, state: 'preparing' },
          'docs@6': { key: '6.x', order: 6, state: 'deleted' },
        },
      },
    },
  },
}).sites.get('docs')

function told(name: string, locale = 'en') {
  const collection = site?.collections.get(name)
  if (site === undefined || collection === undefined) throw new Error(`no ${name}`)
  const event = eventFor({
    kind: 'entry.published',
    site,
    collection,
    entry: {
      id: 'ent_1',
      collection: name,
      locale,
      slug: 'guide',
      translationGroup: null,
      publishedGroup: 'guides',
    },
    slugPath: 'guide',
    at: '2026-12-13T10:00:00.000Z',
  })
  return JSON.parse(event.payload)
}

describe('the event of an entry of a version of the content', () => {
  it('names its family and its version, and the tags of that version', () => {
    const { entry, path, url, cacheTags } = told('docs@2')

    expect({ entry, path, url, cacheTags }).toEqual({
      entry: {
        id: 'ent_1',
        collection: 'docs',
        locale: 'en',
        slug: 'guide',
        translationGroup: null,
        contentVersion: '2.x',
      },
      path: '/docs/2.x/guide/',
      url: 'https://example.com/docs/2.x/guide/',
      cacheTags: ['entry:ent_1', 'list:docs:en:2.x', 'list:docs:*:2.x', 'group:docs:guides:2.x'],
    })
  })

  it('gives the address to what readers can open only, and says what is listed', () => {
    const urls = ['docs@2', 'docs@3', 'docs@4', 'docs@5', 'docs@6'].map((name) => {
      const { url, listed } = told(name)
      return [url, listed]
    })

    expect(urls).toEqual([
      ['https://example.com/docs/2.x/guide/', true],
      ['https://example.com/docs/3.x/guide/', false],
      [null, false],
      [null, false],
      [null, false],
    ])
  })

  it('lists nothing of a locale the site no longer has', () => {
    expect([told('docs@2').listed, told('docs@2', 'fr').listed]).toEqual([true, false])
  })
})

describe('the event of a change of the site', () => {
  it('names the lists of every version and locale, before and after, as readers know them', () => {
    const versions = (...keys: string[]) => ({
      docs: {
        versions: Object.fromEntries(
          keys.map((key, at) => [at === 0 ? 'docs' : `docs@${at + 1}`, { key }]),
        ),
      },
    })
    const event = siteEventFor({
      site: 'docs',
      at: '2026-12-13T10:00:00.000Z',
      definitions: [
        { locales: ['en'], collections: { docs: {}, notes: {} }, contentVersions: versions('1.x') },
        {
          locales: ['fr'],
          collections: { docs: {}, 'docs@2': {} },
          contentVersions: versions('1.x', '2.x'),
        },
      ],
    })

    expect(JSON.parse(event.payload).cacheTags).toEqual([
      'site',
      'list:docs:en',
      'list:docs:fr',
      'list:docs:*',
      'list:notes:en',
      'list:notes:fr',
      'list:notes:*',
      'list:docs:en:1.x',
      'list:docs:fr:1.x',
      'list:docs:*:1.x',
      'list:docs:en:2.x',
      'list:docs:fr:2.x',
      'list:docs:*:2.x',
    ])
  })
})
