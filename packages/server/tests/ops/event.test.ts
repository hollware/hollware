import { compileSites } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { eventFor } from '../../src/ops/event.ts'

const docs = {
  schema: { type: 'object', properties: { title: { type: 'string' } } },
  routes: { en: '/docs/:contentVersion/:slug/' },
}

const site = compileSites({
  docs: {
    locales: ['en'],
    defaultLocale: 'en',
    url: 'https://example.com',
    collections: { docs, 'docs@2': docs },
    contentVersions: {
      docs: {
        next: 3,
        aliases: { stable: '1.x' },
        versions: { docs: { key: '1.x', order: 1 }, 'docs@2': { key: '2.x', order: 2 } },
      },
    },
  },
}).sites.get('docs')

describe('the event of an entry of a version of the content', () => {
  it('names its family and its version, and the tags of that version', () => {
    const collection = site?.collections.get('docs@2')
    if (site === undefined || collection === undefined) throw new Error('no docs@2')

    const event = eventFor({
      kind: 'entry.published',
      site,
      collection,
      entry: {
        id: 'ent_1',
        collection: 'docs@2',
        locale: 'en',
        slug: 'guide',
        translationGroup: null,
        publishedGroup: 'guides',
      },
      slugPath: 'guide',
      at: '2026-12-13T10:00:00.000Z',
    })
    const { entry, path, url, cacheTags } = JSON.parse(event.payload)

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
})
