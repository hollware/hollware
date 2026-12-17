import { describe, expect, it } from 'vite-plus/test'

import { ConfigError } from '../../src/config/config-error.ts'
import { referenceTarget } from '../../src/contracts/rules.ts'
import type { ResolvedSite } from '../../src/config/types.ts'
import { compileSites } from '../../src/structure/compile.ts'

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    related: { type: 'string', 'x-hollware': { reference: { collection: 'docs' } } },
  },
}

const DOCS = {
  schema: SCHEMA,
  routes: { en: '/docs/:contentVersion/:slug/', es: '/es/docs/:contentVersion/:slug/' },
  nesting: { maxDepth: 3 },
}

function siteWith(family: Record<string, unknown>, rules: readonly unknown[] = []): ResolvedSite {
  const site = compileSites({
    web: {
      locales: ['en', 'es'],
      defaultLocale: 'en',
      collections: {
        docs: DOCS,
        'docs@2': DOCS,
        'docs@3': DOCS,
        pages: { schema: SCHEMA, routes: { en: '/:slug/', es: '/es/:slug/' }, rules },
      },
      contentVersions: { docs: family },
    },
  }).sites.get('web')
  if (site === undefined) throw new Error('no site web')
  return site
}

const FAMILY = {
  next: 4,
  aliases: { stable: '2.x', next: '3.x' },
  versions: {
    'docs@3': { key: '3.x', order: 3, maintenance: 'prerelease', copiedFrom: '2.x' },
    docs: { key: '1.x', order: 1, label: { en: 'Version 1' }, maintenance: 'deprecated' },
    'docs@2': { key: '2.x', order: 2, copiedFrom: '1.x' },
  },
}

function servedBy(site: ResolvedSite) {
  return [...site.collections.values()].map(({ name, routes, alternateRoutes }) => [
    name,
    routes,
    alternateRoutes,
  ])
}

describe('the content versions of a definition', () => {
  it('serves the default version at the clean routes and the others with their key', () => {
    expect(servedBy(siteWith(FAMILY))).toEqual([
      ['docs', { en: '/docs/1.x/:slug/', es: '/es/docs/1.x/:slug/' }, {}],
      [
        'docs@2',
        { en: '/docs/:slug/', es: '/es/docs/:slug/' },
        { en: ['/docs/2.x/:slug/'], es: ['/es/docs/2.x/:slug/'] },
      ],
      ['docs@3', { en: '/docs/3.x/:slug/', es: '/es/docs/3.x/:slug/' }, {}],
      ['pages', { en: '/:slug/', es: '/es/:slug/' }, {}],
    ])
  })

  it('serves every version with its key when prefixed, and the clean routes as alternates of the default', () => {
    expect(servedBy(siteWith({ ...FAMILY, urlStrategy: 'prefixed' })).slice(0, 3)).toEqual([
      ['docs', { en: '/docs/1.x/:slug/', es: '/es/docs/1.x/:slug/' }, {}],
      [
        'docs@2',
        { en: '/docs/2.x/:slug/', es: '/es/docs/2.x/:slug/' },
        { en: ['/docs/:slug/'], es: ['/es/docs/:slug/'] },
      ],
      ['docs@3', { en: '/docs/3.x/:slug/', es: '/es/docs/3.x/:slug/' }, {}],
    ])
  })

  it('resolves each version with stable as the default, and the family with its versions in order', () => {
    const site = siteWith(FAMILY)
    expect(site.collections.get('docs')?.edition).toEqual({
      family: 'docs',
      key: '1.x',
      label: { en: 'Version 1' },
      order: 1,
      copiedFrom: null,
      maintenance: 'deprecated',
      visibility: 'public',
      indexing: 'noindex',
      state: 'ready',
      default: false,
    })
    expect(site.collections.get('docs@2')?.edition).toEqual({
      family: 'docs',
      key: '2.x',
      label: {},
      order: 2,
      copiedFrom: '1.x',
      maintenance: 'supported',
      visibility: 'public',
      indexing: 'index',
      state: 'ready',
      default: true,
    })
    expect(site.collections.get('pages')?.edition).toBeNull()
    expect(site.families).toEqual(
      new Map([
        [
          'docs',
          {
            urlStrategy: 'clean',
            next: 4,
            versions: ['docs', 'docs@2', 'docs@3'],
            aliases: new Map([
              ['stable', 'docs@2'],
              ['next', 'docs@3'],
            ]),
          },
        ],
      ]),
    )
  })

  it('indexes the default version and the supported ones unless a version says otherwise', () => {
    const site = siteWith({
      next: 4,
      aliases: { stable: '3.x' },
      versions: {
        docs: { key: '1.x', order: 1, maintenance: 'deprecated', indexing: 'index' },
        'docs@2': { key: '2.x', order: 2, indexing: 'noindex' },
        'docs@3': { key: '3.x', order: 3, maintenance: 'prerelease' },
      },
    })
    expect(
      ['docs', 'docs@2', 'docs@3'].map((name) => site.collections.get(name)?.edition?.indexing),
    ).toEqual(['index', 'noindex', 'index'])
    expect(siteWith(FAMILY).collections.get('docs@3')?.edition?.indexing).toBe('noindex')
  })

  it('points a reference to its own family at the same version, and the others at the default one', () => {
    const site = siteWith(FAMILY)
    expect(
      ['docs', 'docs@2', 'docs@3', 'pages'].map(
        (name) => site.collections.get(name)?.fields['related']?.reference?.collection,
      ),
    ).toEqual(['docs', 'docs@2', 'docs@3', 'docs@2'])
  })

  it('keeps the name a reference rule was written with, and aims it at the default version of each site', () => {
    const rule = { rule: 'reference', params: { field: 'related', collection: 'docs' } }
    const told = (site: ResolvedSite) =>
      (site.collections.get('pages')?.contracts ?? [])
        .filter((contract) => referenceTarget(contract) !== null)
        .map((contract) => [contract.rule, referenceTarget(contract)])

    const first = siteWith(FAMILY, [rule])
    const written = told(first)
    const again = siteWith({ ...FAMILY, aliases: { stable: '3.x' } }, [
      {
        rule: 'reference',
        params: {
          ...first.collections.get('pages')?.contracts.find((one) => referenceTarget(one) !== null)
            ?.rule?.params,
        },
      },
    ])

    const kept = { name: 'reference', params: { field: 'related', collection: 'docs' } }
    expect([written, told(again)]).toEqual([[[kept, 'docs@2']], [[kept, 'docs@3']]])
  })

  it('refuses versions of the wrong shape, each at its path', () => {
    const thrown = (() => {
      try {
        siteWith({
          urlStrategy: 'subdomain',
          aliases: { stable: '2.x', Latest: '3.x' },
          versions: { ...FAMILY.versions, 'docs@2': { key: 'V2', order: 2.5 } },
        })
      } catch (error) {
        return error
      }
      return undefined
    })()
    const at = 'sites.web.contentVersions.docs'
    const fix = 'Write the definition as describe_site shows one.'
    expect(thrown instanceof ConfigError ? thrown.problems : thrown).toEqual([
      {
        path: `${at}.urlStrategy`,
        message: 'Invalid option: expected one of "clean"|"prefixed"',
        fix,
      },
      { path: `${at}.next`, message: 'Invalid input: expected number, received undefined', fix },
      { path: `${at}.aliases.Latest`, message: 'Invalid key in record', fix },
      {
        path: `${at}.versions.docs@2.key`,
        message: 'Invalid string: must match pattern /^[a-z0-9][a-z0-9.-]{0,31}$/',
        fix,
      },
      {
        path: `${at}.versions.docs@2.order`,
        message: 'Invalid input: expected int, received number',
        fix,
      },
    ])
  })
})
