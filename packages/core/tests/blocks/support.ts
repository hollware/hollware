import type { ResolvedSite } from '../../src/config/types.ts'
import { runContracts } from '../../src/contracts/run.ts'
import { processMarkdown } from '../../src/markdown/process.ts'
import { compileSites } from '../../src/structure/compile.ts'

export const PRICING = {
  revision: 1,
  props: {
    type: 'object',
    properties: { plan: { type: 'string' }, price: { type: 'number' } },
    required: ['plan'],
    additionalProperties: false,
  },
  slots: {
    default: { blocks: ['feature'], markdown: true, max: 2 },
    title: { blocks: [], markdown: true },
  },
  allowedIn: { collections: ['pages'], topLevel: true },
}

export const FEATURE = {
  revision: 1,
  props: {
    type: 'object',
    properties: { name: { type: 'string' } },
    additionalProperties: false,
  },
  slots: { default: { markdown: true } },
  allowedIn: { collections: ['pages'], topLevel: false },
}

export function siteWith(blocks: Readonly<Record<string, unknown>>): ResolvedSite {
  const site = compileSites({
    demo: {
      locales: ['en'],
      defaultLocale: 'en',
      collections: {
        pages: {
          schema: { type: 'object' },
          routes: { en: '/:slug/' },
          components: { note: { props: { type: 'object', additionalProperties: false } } },
        },
        posts: { schema: { type: 'object' }, routes: { en: '/blog/:slug/' } },
      },
      blocks,
    },
  }).sites.get('demo')
  if (site === undefined) throw new Error('no site')
  return site
}

export async function processed(site: ResolvedSite, markdown: string, collection = 'pages') {
  const found = site.collections.get(collection)
  if (found === undefined) throw new Error('no collection')
  const result = await processMarkdown(markdown, {
    components: [...found.components.keys()],
    maxMarkdownBytes: 100_000,
    routes: {},
    depths: {},
  })
  if (!result.ok) throw new Error('not processed')
  return { collection: found, value: result.value }
}

export async function placement(site: ResolvedSite, markdown: string, collection = 'pages') {
  const { collection: found, value } = await processed(site, markdown, collection)
  const verdict = await runContracts({
    site,
    collection: found,
    locale: 'en',
    slug: 'a',
    entryId: null,
    phase: 'write',
    markdown: value,
    entries: {
      lookupMany: async (refs) => refs.map(() => null),
      translations: async () => [],
    },
  })
  return verdict.errors
    .filter((one) => one.contract === 'components' && one.code?.startsWith('block.') === true)
    .map((one) => ({ code: one.code, line: one.line, message: one.message }))
}
