import * as z from 'zod'
import { describe, expect, it } from 'vite-plus/test'
import { ConfigError } from '../../src/config/config-error.ts'
import { resolveConfig } from '../../src/config/resolve.ts'
import type { HollwareConfig, ResolvedConfig } from '../../src/config/types.ts'
import { contracts, runContracts, type Phase } from '../../src/contracts/index.ts'
import { compileSites } from '../../src/structure/compile.ts'
import { definitionsFromConfig } from '../../src/structure/from-config.ts'
import { markdownOf, NO_LOOKUPS } from '../contracts/support.ts'

const CONFIG: HollwareConfig = {
  sites: {
    blog: {
      locales: ['es', 'en'],
      defaultLocale: 'es',
      url: 'https://blog.example.com',
      backups: { enabled: false, retentionDays: 7 },
      collections: {
        posts: {
          schema: z.object({
            title: z.string().min(1),
            seoTitle: z.string().max(60).optional(),
            description: z.string().min(1).max(160),
            tags: z.array(z.string().min(1)).min(1),
            translationGroup: z.string().min(1),
          }),
          routes: { es: '/blog/:slug/', en: '/en/blog/:slug/' },
          translations: { groupBy: 'translationGroup' },
          tags: 'tags',
          contracts: [
            contracts.translationPair({ severity: 'warning' }),
            contracts.imagesHaveAlt(),
            contracts.fieldLength(
              { field: 'title', max: 60, unless: 'seoTitle' },
              { severity: 'warning', id: 'seo-title-length' },
            ),
          ],
          styleGuide: 'Short.',
        },
      },
    },
  },
}

function verdictOf(config: ResolvedConfig, title: string, phase: Phase) {
  const site = config.sites.get('blog')
  const collection = site?.collections.get('posts')
  if (site === undefined || collection === undefined) throw new Error('no blog/posts')
  return runContracts({
    site,
    collection,
    locale: 'es',
    slug: 'hola',
    entryId: null,
    phase,
    markdown: markdownOf({
      frontmatter: { title, description: 'D', tags: ['a'], translationGroup: 'hola' },
      images: [{ src: '/a.png', alt: '', line: 3 }],
    }),
    entries: { ...NO_LOOKUPS, translations: () => Promise.resolve([]) },
  })
}

describe('a 0.x config moved to a definition', () => {
  const definitions = definitionsFromConfig(CONFIG)

  it('keeps the backup setting of the site', () => {
    const compiled = compileSites(JSON.parse(JSON.stringify(definitions)))
    expect(compiled.sites.get('blog')?.backups).toEqual({ enabled: false, retentionDays: 7 })
    expect(resolveConfig(CONFIG).sites.get('blog')?.backups).toEqual({
      enabled: false,
      retentionDays: 7,
    })
  })

  it('keeps the rules with their parameters, and the id given to one', () => {
    expect(definitions['blog']?.collections['posts']?.rules).toEqual([
      { rule: 'translation-pair', severity: 'warning', params: {} },
      { rule: 'images-have-alt', severity: 'error', params: {} },
      {
        rule: 'field-length',
        severity: 'warning',
        params: { field: 'title', max: 60, unless: 'seoTitle' },
        id: 'seo-title-length',
      },
    ])
  })

  it('gives the same verdict and hash as the config, once stored as JSON and compiled', async () => {
    const stored: Record<string, unknown> = JSON.parse(JSON.stringify(definitions))
    const compiled = compileSites(stored)
    const resolved = resolveConfig(CONFIG)
    const long = 'A title that runs on and on, well past what a search engine shows'
    for (const phase of ['write', 'publish'] as const) {
      expect(await verdictOf(compiled, long, phase)).toEqual(await verdictOf(resolved, long, phase))
    }
    const verdict = await verdictOf(compiled, long, 'publish')
    expect([...verdict.errors, ...verdict.warnings].map((v) => v.contract).sort()).toEqual([
      'images-have-alt',
      'seo-title-length',
      'translation-pair',
    ])
  })

  it('keeps the navigation of a collection, as the config resolves it', () => {
    const withNavigation: HollwareConfig = {
      sites: {
        docs: {
          locales: ['en'],
          defaultLocale: 'en',
          collections: {
            pages: {
              schema: z.object({ section: z.enum(['start', 'guides']), order: z.number() }),
              routes: { en: '/docs/:slug/' },
              navigation: { groupBy: 'section', groups: ['guides'], orderBy: 'order' },
            },
          },
        },
      },
    }
    const stored: Record<string, unknown> = JSON.parse(
      JSON.stringify(definitionsFromConfig(withNavigation)),
    )

    expect(compileSites(stored).sites.get('docs')?.collections.get('pages')?.navigation).toEqual({
      groupBy: 'section',
      groups: ['guides', 'start'],
      orderBy: 'order',
    })
  })

  it('keeps the body of a collection, and splits one without it at level 2', () => {
    const withBody: HollwareConfig = {
      sites: {
        docs: {
          locales: ['en'],
          defaultLocale: 'en',
          collections: {
            guides: {
              schema: z.object({ title: z.string() }),
              routes: { en: '/:slug/' },
              body: { split: 3, required: ['Summary'] },
            },
            notes: { schema: z.object({ title: z.string() }), routes: { en: '/n/:slug/' } },
            split: {
              schema: z.object({ title: z.string() }),
              routes: { en: '/s/:slug/' },
              body: { split: 1 },
            },
          },
        },
      },
    }
    const stored: Record<string, unknown> = JSON.parse(
      JSON.stringify(definitionsFromConfig(withBody)),
    )
    const collections = compileSites(stored).sites.get('docs')?.collections

    expect(collections?.get('guides')?.body).toEqual({ split: 3, required: ['Summary'] })
    expect(collections?.get('notes')?.body).toEqual({ split: 2, required: [] })
    expect(collections?.get('split')?.body).toEqual({ split: 1, required: [] })
  })

  it('refuses a contract of the config’s own code', () => {
    const custom: HollwareConfig = {
      sites: {
        blog: {
          locales: ['es'],
          defaultLocale: 'es',
          collections: {
            posts: {
              schema: z.object({ title: z.string() }),
              routes: { es: '/:slug/' },
              contracts: [{ id: 'mine', severity: 'error', description: 'Mine.', check: () => [] }],
            },
          },
        },
      },
    }
    let problems: readonly { path: string }[] = []
    try {
      definitionsFromConfig(custom)
    } catch (error) {
      if (error instanceof ConfigError) problems = error.problems
    }
    expect(problems.map((problem) => problem.path)).toEqual([
      'sites.blog.collections.posts.contracts[0]',
    ])
  })
})

describe('compileSites', () => {
  it('hashes the parameters of a rule, so that changing one makes stored verdicts stale', async () => {
    const withMax = (max: number) => {
      const stored: Record<string, unknown> = JSON.parse(
        JSON.stringify(definitionsFromConfig(CONFIG)),
      )
      const blog = stored['blog']
      if (typeof blog !== 'object' || blog === null) throw new Error('no blog')
      const rules = Reflect.get(Reflect.get(Reflect.get(blog, 'collections'), 'posts'), 'rules')
      Reflect.set(Reflect.get(rules, 2), 'params', { field: 'title', max, unless: 'seoTitle' })
      return compileSites(stored)
    }
    const hashOf = async (max: number) =>
      (await verdictOf(withMax(max), 'Hola', 'write')).contractsHash
    expect(await hashOf(60)).toBe(await hashOf(60))
    expect(await hashOf(60)).not.toBe(await hashOf(70))
  })

  it('keeps a singleton with fixed routes or none, and reads a stored collection without the flag as no singleton', () => {
    const definition = (collections: Record<string, unknown>) => ({
      locales: ['en', 'es'],
      defaultLocale: 'en',
      collections,
    })
    const site = compileSites({
      web: definition({
        home: { schema: { type: 'object' }, singleton: true, routes: { en: '/', es: '/es/' } },
        settings: { schema: { type: 'object' }, singleton: true },
        posts: { schema: { type: 'object' }, routes: { en: '/:slug/', es: '/es/:slug/' } },
      }),
    }).sites.get('web')

    expect(
      [...(site?.collections.values() ?? [])].map(({ name, singleton, routes }) => [
        name,
        singleton,
        routes,
      ]),
    ).toEqual([
      ['home', true, { en: '/', es: '/es/' }],
      ['settings', true, {}],
      ['posts', false, { en: '/:slug/', es: '/es/:slug/' }],
    ])
  })

  it('moves the singleton of a config to its definition', () => {
    const definitions = definitionsFromConfig({
      sites: {
        web: {
          locales: ['en'],
          defaultLocale: 'en',
          collections: {
            settings: { schema: z.object({ title: z.string() }), singleton: true },
            posts: { schema: z.object({ title: z.string() }), routes: { en: '/:slug/' } },
          },
        },
      },
    })

    expect(definitions['web']?.collections['settings']?.singleton).toBe(true)
    expect(definitions['web']?.collections['posts']?.singleton).toBeUndefined()
  })

  it('keeps the fallbacks of the locales, once stored as JSON and compiled', () => {
    const definitions = definitionsFromConfig({
      sites: {
        web: {
          locales: ['en', 'es', 'pt'],
          defaultLocale: 'en',
          localeFallbacks: { pt: ['es', 'en'] },
          collections: {
            posts: {
              schema: z.object({ title: z.string() }),
              routes: { en: '/:slug/', es: '/es/:slug/', pt: '/pt/:slug/' },
            },
          },
        },
      },
    })

    expect(definitions['web']?.localeFallbacks).toEqual({ pt: ['es', 'en'] })
    expect([
      ...(compileSites(JSON.parse(JSON.stringify(definitions))).sites.get('web')?.localeFallbacks ??
        []),
    ]).toEqual([['pt', ['es', 'en']]])
  })

  it('compiles no site to none', () => {
    expect(compileSites({}).sites.size).toBe(0)
  })

  it('refuses every problem of a definition at once, each at its path', () => {
    const definition = {
      locales: ['en'],
      defaultLocale: 'en',
      collections: {
        posts: {
          schema: { type: 'string' },
          routes: { en: '/:slug/' },
          rules: [{ rule: 'no-such-rule' }, { rule: 'field-length', params: { field: 'title' } }],
        },
      },
    }
    let problems: readonly { path: string }[] = []
    try {
      compileSites({ blog: definition, broken: { locales: 'en' } })
    } catch (error) {
      if (error instanceof ConfigError) problems = error.problems
    }
    expect(problems.map((problem) => problem.path)).toEqual([
      'sites.blog.collections.posts.schema',
      'sites.blog.collections.posts.rules[0].rule',
      'sites.blog.collections.posts.rules[1].params',
      'sites.broken.locales',
      'sites.broken.defaultLocale',
      'sites.broken.collections',
    ])
  })
})
