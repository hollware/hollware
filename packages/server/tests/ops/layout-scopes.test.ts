import { compileSites, type ResolvedSite } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { scopeChunks } from '../../src/db/layout-scopes.ts'
import { layoutScopes, layoutWarningsOf } from '../../src/ops/layout-breaks.ts'
import { VERSIONED_PAGES } from './recipe-world.ts'

const FIELDS = Array.from({ length: 150 }, (_, n) => `f${n}`)

function recipe(revision: number, fields: readonly string[]) {
  return {
    revision,
    label: {},
    nodes: [
      { id: 'rcn_01JAB3XQ8ZK4M6N2P5R7S90000', depth: 0, kind: 'stack', props: {} },
      ...fields.map((field, n) => ({
        id: `rcn_01JAB3XQ8ZK4M6N2P5R7S9${String(n + 1).padStart(4, '0')}`,
        depth: 1,
        kind: 'heading',
        props: { level: 2 },
        bind: { field },
      })),
    ],
  }
}

function definition(recipes: Record<string, unknown>) {
  const names = Array.from({ length: 100 }, (_, n) => `c${n}`)
  return {
    locales: ['en'],
    defaultLocale: 'en',
    collections: Object.fromEntries(
      names.map((name) => [
        name,
        {
          schema: {
            type: 'object',
            properties: Object.fromEntries(
              [...FIELDS, 'layout'].map((field) => [field, { type: 'string' }]),
            ),
          },
          routes: { en: `/${name}/:slug/` },
        },
      ]),
    ),
    recipes,
    layouts: Object.fromEntries(
      names.map((name) => [name, { revision: 1, default: 'r0', field: 'layout' }]),
    ),
  }
}

const TEN = Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`r${n}`, recipe(1, FIELDS)]))

function compiled(raw: unknown): ResolvedSite {
  const site = compileSites({ big: raw }).sites.get('big')
  if (site === undefined) throw new Error('no site')
  return site
}

describe('the layouts a change touches', () => {
  it('are none for a definition of 100 collections and 10 recipes of 150 bindings compared with itself', () => {
    const raw = definition(TEN)

    const scopes = layoutScopes(compiled(raw), compiled(raw))

    expect([new TextEncoder().encode(JSON.stringify(raw)).length > 160_000, scopes]).toEqual([
      true,
      [],
    ])
  })

  it('are none when every collection gains a field no recipe binds', () => {
    const raw = definition(TEN)
    const wider = {
      ...raw,
      collections: Object.fromEntries(
        Object.entries(raw.collections).map(([name, collection]) => [
          name,
          {
            ...collection,
            schema: {
              ...collection.schema,
              properties: { ...collection.schema.properties, extra: { type: 'string' } },
            },
          },
        ]),
      ),
    }

    expect(layoutScopes(compiled(raw), compiled(wider))).toEqual([])
  })

  it('are one small scope a collection when a recipe changes, bound in statements of 32 KiB at most', () => {
    const changed = definition({ ...TEN, r9: recipe(2, [...FIELDS.slice(0, 149), 'gone']) })

    const scopes = layoutScopes(compiled(definition(TEN)), compiled(changed))
    const chunks = scopeChunks(scopes)
    const sizes = chunks.map((chunk) => new TextEncoder().encode(chunk).length)

    expect(scopes[0]).toEqual({
      collection: 'c0',
      field: 'layout',
      default: 'r0',
      was: { field: 'layout', default: 'r0' },
      ok: ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'],
      fresh: ['r9'],
    })
    expect([scopes.length, chunks.length, sizes.every((size) => size <= 32_768)]).toEqual([
      100,
      1,
      true,
    ])
    expect(sizes[0]).toBeLessThan(16_000)
  })
})

describe('the warnings of entries left broken', () => {
  it('name the collection and the version of an entry of a later version', () => {
    const site = compiled(VERSIONED_PAGES)
    const violation = {
      contract: 'layout-exists',
      severity: 'error' as const,
      path: '/frontmatter/layout',
      message: 'm',
      fix: 'f',
    }
    const held = (collection: string) => ({
      entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      collection,
      recipe: 'landing',
      field: 'cover',
      violation,
    })

    const warnings = layoutWarningsOf(site, {
      scopes: [],
      broken: null,
      held: [held('pages@2'), held('pages')],
      truncated: false,
    })

    expect(warnings).toEqual({
      layoutWarnings: [
        {
          entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
          collection: 'pages',
          contentVersion: '2.x',
          recipe: 'landing',
          field: 'cover',
        },
        {
          entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
          collection: 'pages',
          contentVersion: '1.x',
          recipe: 'landing',
          field: 'cover',
        },
      ],
    })
  })
})
