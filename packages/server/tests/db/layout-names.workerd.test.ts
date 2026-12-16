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
  it('reads 60 collections or 50 recipes in one statement of 7 bound values, 8 in the view of a ChangeSet', async () => {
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
    const proposed = await store.layoutNames(
      owner.site,
      { collections, field: 'layout', except: recipes, limit: 10 },
      { changeset: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
    )

    expect([named, unknown, proposed]).toEqual([
      [{ id: id('ent_known'), collection: 'pages@60', recipe: 'recipe-50' }],
      [{ id: id('ent_gone'), collection: 'pages@60', recipe: 'gone' }],
      [],
    ])
    expect(prepared.map(placeholders)).toEqual([7, 7, 8])
  })

  it('gives each entry the recipe its field names, or the default when it names none, before and after a change', async () => {
    const owner = await seedOwner(content, siteKey('layout-scopes'))
    const id = idFactory()
    const page = (slug: string, frontmatter: Record<string, unknown>, collection = 'pages') => ({
      id: id(`ent_${slug}`),
      collection,
      slug,
      updatedAt: NOW,
      revisions: [{ id: id(`rev_${slug}`), frontmatter }],
    })
    await insertEntries(content, owner, [
      page('named', { layout: 'hero' }),
      page('none', {}),
      page('number', { layout: 7 }),
      page('empty', { layout: '' }),
      page('plain', { layout: 'plain' }),
      page('other', { layout: 'hero' }, 'posts'),
    ])
    const { db, prepared } = recordStatements(content)
    const store = sqlStore(db)
    const unselected = {
      collection: 'pages',
      field: null,
      default: 'broken',
      was: { field: 'layout', default: 'broken' },
      ok: ['hero', 'plain'],
      fresh: [],
    }
    const refreshed = {
      collection: 'pages',
      field: 'layout',
      default: 'plain',
      was: { field: 'layout', default: 'plain' },
      ok: ['plain'],
      fresh: ['hero'],
    }
    const read = (scope: typeof unselected | typeof refreshed, held: boolean) =>
      store.layoutNames(owner.site, { scopes: [scope], held, limit: 10 }, 'head')
    const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id).sort()

    const moved = await read(unselected, false)
    const kept = await read(unselected, true)
    const fresh = await read(refreshed, false)
    const left = await read(refreshed, true)

    expect([ids(moved), ids(kept), fresh, left]).toEqual([
      [id('ent_named'), id('ent_plain')].sort(),
      [id('ent_empty'), id('ent_none'), id('ent_number')].sort(),
      [{ id: id('ent_named'), collection: 'pages', recipe: 'hero', was: 'hero' }],
      [],
    ])
    expect(moved.find((row) => row.id === id('ent_plain'))).toEqual({
      id: id('ent_plain'),
      collection: 'pages',
      recipe: 'broken',
      was: 'plain',
    })
    expect(prepared.map(placeholders)).toEqual([3, 3, 3, 3])
  })
})
