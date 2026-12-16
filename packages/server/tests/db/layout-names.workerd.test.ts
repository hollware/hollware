import { describe, expect, it } from 'vitest'

import {
  idFactory,
  insertEntries,
  placeholders,
  recordStatements,
  seedOwner,
  siteKey,
} from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const NOW = '2026-12-16T10:00:00.000Z'

const pad = (n: number) => String(n).padStart(2, '0')

describe('layoutNames', () => {
  it('reads 60 collections, 50 recipes or pairs of both in one statement of 7 bound values, 8 in the view of a ChangeSet', async () => {
    const owner = await seedOwner(content, siteKey('layout-names'))
    const id = idFactory()
    const collections = Array.from({ length: 60 }, (_, n) => `pages@${pad(n + 1)}`)
    const recipes = Array.from({ length: 50 }, (_, n) => `recipe-${pad(n + 1)}`)
    await insertEntries(content, owner, [
      {
        id: id('ent_known'),
        collection: 'pages@60',
        slug: 'known',
        updatedAt: NOW,
        revisions: [{ id: id('rev_known'), frontmatter: { layout: 'recipe-50' } }],
      },
      {
        id: id('ent_gone'),
        collection: 'pages@60',
        slug: 'gone',
        updatedAt: NOW,
        revisions: [{ id: id('rev_gone'), frontmatter: { layout: 'gone' } }],
      },
      {
        id: id('ent_other'),
        collection: 'posts',
        slug: 'other',
        updatedAt: NOW,
        revisions: [{ id: id('rev_other'), frontmatter: { layout: 'recipe-50' } }],
      },
    ])
    const { db, prepared } = recordStatements(content)
    const store = sqlStore(db)

    const named = await store.layoutNames(
      owner.site,
      { collections, field: 'layout', named: 'recipe-50', limit: 10 },
      'head',
    )
    const unknown = await store.layoutNames(
      owner.site,
      { collections, field: 'layout', except: recipes, limit: 10 },
      'head',
    )

    const paired = await store.layoutNames(
      owner.site,
      {
        collections: ['pages@60', 'posts'],
        field: 'layout',
        pairs: [
          ['pages@60', 'gone'],
          ['posts', 'recipe-49'],
        ],
        limit: 10,
      },
      'head',
    )
    const proposed = await store.layoutNames(
      owner.site,
      { collections, field: 'layout', except: recipes, limit: 10 },
      { changeset: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
    )

    expect([named, unknown, paired, proposed]).toEqual([
      [{ id: id('ent_known'), collection: 'pages@60', recipe: 'recipe-50' }],
      [{ id: id('ent_gone'), collection: 'pages@60', recipe: 'gone' }],
      [{ id: id('ent_gone'), collection: 'pages@60', recipe: 'gone' }],
      [],
    ])
    expect(prepared.map(placeholders)).toEqual([7, 7, 7, 8])
  })
})
