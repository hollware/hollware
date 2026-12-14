import { describe, expect, it } from 'vite-plus/test'

import type { ConfigProblem } from '../../src/config/config-error.ts'
import { BLOG, blogConfig, collectionWith, configWith, problemsOf } from './support.ts'

const DOCS = 'sites.demo.contentVersions.docs'
const COLLECTIONS = 'sites.demo.collections'
const SHAPE_FIX = 'Change versions with the operations that manage them.'
const SEGMENT_FIX =
  'Write :contentVersion once between two slashes, such as "/docs/:contentVersion/:slug/".'
const UNDECLARED_FIX = 'Create versions with create_content_version.'
const UNVERSIONED_FIX = 'Remove :contentVersion: only a collection with versions has it.'
const DUPLICATE_FIX =
  'Give every route of the site its own path: internal links are matched against them.'

const docs = collectionWith({
  routes: { es: '/docs/:contentVersion/:slug/', en: '/en/docs/:contentVersion/:slug/' },
})

const VERSIONS = { docs: { key: '1.x', order: 1 }, 'docs@2': { key: '2.x', order: 2 } }

function versionsConfig(
  family: Record<string, unknown> = {},
  collections: Record<string, unknown> = {},
): Record<string, unknown> {
  return configWith({
    collections: { docs, 'docs@2': docs, ...collections },
    contentVersions: {
      docs: { next: 3, aliases: { stable: '1.x' }, versions: VERSIONS, ...family },
    },
  })
}

function withVersion(name: string, version: Record<string, unknown>): Record<string, unknown> {
  return { versions: { ...VERSIONS, [name]: { ...Reflect.get(VERSIONS, name), ...version } } }
}

interface Case {
  readonly name: string
  readonly config: unknown
  readonly problems: readonly ConfigProblem[]
}

const cases: readonly Case[] = [
  {
    name: 'a collection named as a version that the site does not declare',
    config: configWith({
      collections: {
        blog: collectionWith(),
        'blog@2': collectionWith({ routes: { es: '/b2/:slug/', en: '/en/b2/:slug/' } }),
      },
    }),
    problems: [
      {
        path: `${COLLECTIONS}["blog@2"]`,
        message: '"blog@2" is not a version the site declares',
        fix: UNDECLARED_FIX,
      },
    ],
  },
  {
    name: ':contentVersion in the route of a collection without versions',
    config: blogConfig({ routes: { es: '/blog/:contentVersion/:slug/', en: '/en/blog/:slug/' } }),
    problems: [
      {
        path: `${BLOG}.routes.es`,
        message:
          '"/blog/:contentVersion/:slug/" has :contentVersion, but the collection has no versions',
        fix: UNVERSIONED_FIX,
      },
    ],
  },
  {
    name: ':contentVersion in the fixed route of a singleton',
    config: configWith({
      collections: {
        blog: collectionWith(),
        home: collectionWith({ singleton: true, routes: { es: '/:contentVersion/', en: '/en/' } }),
      },
    }),
    problems: [
      {
        path: `${COLLECTIONS}.home.routes.es`,
        message: '"/:contentVersion/" has :contentVersion, but the collection has no versions',
        fix: UNVERSIONED_FIX,
      },
    ],
  },
  {
    name: 'a route of a version without :contentVersion',
    config: versionsConfig(
      {},
      {
        'docs@2': collectionWith({
          routes: { es: '/docs/:slug/', en: '/en/docs/:contentVersion/:slug/' },
        }),
      },
    ),
    problems: [
      {
        path: `${COLLECTIONS}["docs@2"].routes.es`,
        message: '"/docs/:slug/" must have :contentVersion once, as a whole segment',
        fix: SEGMENT_FIX,
      },
    ],
  },
  {
    name: 'a route of a version with :contentVersion twice',
    config: versionsConfig(
      {},
      {
        'docs@2': collectionWith({
          routes: {
            es: '/docs/:contentVersion/:contentVersion/:slug/',
            en: '/en/docs/:contentVersion/:slug/',
          },
        }),
      },
    ),
    problems: [
      {
        path: `${COLLECTIONS}["docs@2"].routes.es`,
        message:
          '"/docs/:contentVersion/:contentVersion/:slug/" must have :contentVersion once, as a whole segment',
        fix: SEGMENT_FIX,
      },
    ],
  },
  {
    name: 'a route of a version with :contentVersion inside a segment',
    config: versionsConfig(
      {},
      {
        'docs@2': collectionWith({
          routes: { es: '/docs/v:contentVersion/:slug/', en: '/en/docs/:contentVersion/:slug/' },
        }),
      },
    ),
    problems: [
      {
        path: `${COLLECTIONS}["docs@2"].routes.es`,
        message:
          '"/docs/v:contentVersion/:slug/" must have :contentVersion once, as a whole segment',
        fix: SEGMENT_FIX,
      },
    ],
  },
  {
    name: 'a singleton with versions',
    config: versionsConfig(
      {},
      { 'docs@2': collectionWith({ singleton: true, routes: { es: '/v2/', en: '/en/v2/' } }) },
    ),
    problems: [
      {
        path: `${COLLECTIONS}["docs@2"].singleton`,
        message: 'is true, but the collection has versions',
        fix: 'Remove singleton.',
      },
    ],
  },
  {
    name: 'a route that takes the clean route of the default version',
    config: versionsConfig(
      {},
      { pages: collectionWith({ routes: { es: '/docs/:slug/', en: '/en/pages/:slug/' } }) },
    ),
    problems: [
      {
        path: `${COLLECTIONS}.pages.routes.es`,
        message: `"/docs/:slug/" is the same pattern as the route at ${COLLECTIONS}.docs.routes.es`,
        fix: DUPLICATE_FIX,
      },
    ],
  },
  {
    name: 'a route that takes the route of a version with its key',
    config: versionsConfig(
      {},
      { pages: collectionWith({ routes: { es: '/docs/2.x/:slug/', en: '/en/pages/:slug/' } }) },
    ),
    problems: [
      {
        path: `${COLLECTIONS}.pages.routes.es`,
        message: `"/docs/2.x/:slug/" is the same pattern as the route at ${COLLECTIONS}["docs@2"].routes.es`,
        fix: DUPLICATE_FIX,
      },
    ],
  },
  {
    name: 'content versions that are an array',
    config: configWith({ contentVersions: [] }),
    problems: [
      {
        path: 'sites.demo.contentVersions',
        message: 'Invalid input: expected record, received array',
        fix: SHAPE_FIX,
      },
    ],
  },
  {
    name: 'a family named as a route of the read API',
    config: configWith({
      collections: {
        search: collectionWith({
          routes: { es: '/s/:contentVersion/:slug/', en: '/en/s/:contentVersion/:slug/' },
        }),
      },
      contentVersions: {
        search: { next: 2, aliases: { stable: '1.x' }, versions: { search: VERSIONS.docs } },
      },
    }),
    problems: [
      {
        path: `${COLLECTIONS}.search`,
        message: '"search" is a route of the read API (/v1/search), so no collection may take it',
        fix: 'Name the collection otherwise, such as "search-pages".',
      },
    ],
  },
  {
    name: 'a version numbered from next on',
    config: versionsConfig({ next: 2 }),
    problems: [
      {
        path: `${DOCS}.versions["docs@2"]`,
        message: '"docs@2" is not a collection of the family "docs"',
        fix: 'Name it "docs" or "docs@<n>", n from 2 to below next.',
      },
      {
        path: `${COLLECTIONS}["docs@2"]`,
        message: '"docs@2" is not a version the site declares',
        fix: UNDECLARED_FIX,
      },
      {
        path: `${COLLECTIONS}["docs@2"].routes.es`,
        message:
          '"/docs/:contentVersion/:slug/" has :contentVersion, but the collection has no versions',
        fix: UNVERSIONED_FIX,
      },
      {
        path: `${COLLECTIONS}["docs@2"].routes.en`,
        message:
          '"/en/docs/:contentVersion/:slug/" has :contentVersion, but the collection has no versions',
        fix: UNVERSIONED_FIX,
      },
    ],
  },
  {
    name: 'a version of another family',
    config: versionsConfig({ versions: { ...VERSIONS, guide: { key: '3.x', order: 3 } } }),
    problems: [
      {
        path: `${DOCS}.versions.guide`,
        message: '"guide" is not a collection of the family "docs"',
        fix: 'Name it "docs" or "docs@<n>", n from 2 to below next.',
      },
    ],
  },
  {
    name: 'a family without its first collection among its versions',
    config: versionsConfig(
      { aliases: { stable: '2.x' }, versions: { 'docs@2': VERSIONS['docs@2'] } },
      { docs: collectionWith({ routes: { es: '/d/:slug/', en: '/en/d/:slug/' } }) },
    ),
    problems: [
      {
        path: `${DOCS}.versions`,
        message: 'has no version "docs"',
        fix: 'Keep "docs" among the versions.',
      },
    ],
  },
  {
    name: 'a version whose collection the site does not have',
    config: versionsConfig({
      next: 4,
      versions: { ...VERSIONS, 'docs@3': { key: '3.x', order: 3 } },
    }),
    problems: [
      {
        path: `${DOCS}.versions["docs@3"]`,
        message: 'names the collection "docs@3", which the site does not have',
        fix: 'Remove the version, or add its collection.',
      },
    ],
  },
  {
    name: 'two versions with one key',
    config: versionsConfig(withVersion('docs@2', { key: '1.x' })),
    problems: [
      {
        path: `${DOCS}.versions["docs@2"].key`,
        message: `"1.x" is already the key of the version at ${DOCS}.versions.docs`,
        fix: 'Give each version its own key.',
      },
      {
        path: `${COLLECTIONS}["docs@2"].routes.es`,
        message: `"/docs/1.x/:slug/" is the same pattern as the route at ${COLLECTIONS}.docs.routes.es`,
        fix: DUPLICATE_FIX,
      },
      {
        path: `${COLLECTIONS}["docs@2"].routes.en`,
        message: `"/en/docs/1.x/:slug/" is the same pattern as the route at ${COLLECTIONS}.docs.routes.en`,
        fix: DUPLICATE_FIX,
      },
    ],
  },
  {
    name: 'a version copied from a key the family does not have',
    config: versionsConfig(withVersion('docs@2', { copiedFrom: '0.x' })),
    problems: [
      {
        path: `${DOCS}.versions["docs@2"].copiedFrom`,
        message: 'is "0.x", which no version of the family has',
        fix: 'Set it to a key of the family, or null.',
      },
    ],
  },
  {
    name: 'a family without stable',
    config: versionsConfig({ aliases: { latest: '2.x' } }),
    problems: [
      {
        path: `${DOCS}.aliases`,
        message: 'has no "stable"',
        fix: 'Add stable, the key of the default version, such as { stable: "1.x" }.',
      },
    ],
  },
  {
    name: 'stable on a version that is not ready',
    config: versionsConfig({
      aliases: { stable: '2.x' },
      ...withVersion('docs@2', { state: 'preparing' }),
    }),
    problems: [
      {
        path: `${DOCS}.aliases.stable`,
        message: 'points to "2.x", which is not ready',
        fix: 'Point stable to a ready version.',
      },
    ],
  },
  {
    name: 'an alias on a key the family does not have',
    config: versionsConfig({ aliases: { stable: '1.x', next: '9.x' } }),
    problems: [
      {
        path: `${DOCS}.aliases.next`,
        message: 'points to "9.x", which no version of the family has',
        fix: 'Point it to one of "1.x", "2.x".',
      },
    ],
  },
  {
    name: 'an alias on a deleted version',
    config: versionsConfig({
      aliases: { stable: '1.x', next: '2.x' },
      ...withVersion('docs@2', { state: 'deleted' }),
    }),
    problems: [
      {
        path: `${DOCS}.aliases.next`,
        message: 'points to "2.x", a deleted version',
        fix: 'Point it to a version that is not deleted.',
      },
    ],
  },
  {
    name: 'an alias named as a key',
    config: versionsConfig({ aliases: { stable: '1.x', '2.x': '1.x' } }),
    problems: [
      {
        path: `${DOCS}.aliases["2.x"]`,
        message: '"2.x" is also the key of a version',
        fix: 'Rename the alias or the key.',
      },
    ],
  },
]

describe('a config with problems in its content versions', () => {
  it.each(cases)('reports $name', ({ config, problems }) => {
    expect(problemsOf(config)).toEqual(problems)
  })
})
