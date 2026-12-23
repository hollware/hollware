import {
  compileSites,
  createDraft,
  describeSite,
  getEntry,
  HollwareError,
  type ResolvedEdition,
  type ResolvedSite,
} from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import { asReader } from '../../src/ops/readers.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { toInternal, toPublic } from '../../src/ops/versions.ts'
import { ENTRY, fakeHandlers } from '../mcp/support.ts'
import { blogSite, contextFor, UNTOUCHED } from './support.ts'

const handlers = allHandlers()

const TITLE = { type: 'object', properties: { title: { type: 'string' } } }
const ROUTES = { en: '/docs/:contentVersion/:slug/' }

function versionedSite(): ResolvedSite {
  const docs = { schema: TITLE, routes: ROUTES }
  const site = compileSites({
    web: {
      locales: ['en'],
      defaultLocale: 'en',
      collections: {
        docs,
        'docs@2': {
          schema: { ...TITLE, properties: { ...TITLE.properties, since: { type: 'string' } } },
          routes: ROUTES,
        },
        'docs@3': docs,
        'docs@4': docs,
        pages: { schema: TITLE, routes: { en: '/:slug/' } },
      },
      contentVersions: {
        docs: {
          next: 5,
          aliases: { stable: '2.x', next: '3.x' },
          versions: {
            docs: { key: '1.x', order: 1, maintenance: 'deprecated' },
            'docs@2': { key: '2.x', order: 2, label: { en: 'Two' } },
            'docs@3': { key: '3.x', order: 3, visibility: 'private' },
            'docs@4': { key: '4.x', order: 4, state: 'preparing' },
          },
        },
      },
    },
  }).sites.get('web')
  if (site === undefined) throw new Error('no site web')
  return site
}

const SITE = versionedSite()
const CLOCK = { now: () => new Date('2026-12-13T10:00:00.000Z') }
const TENANT = {
  key: 'web',
  site: SITE,
  userId: 'usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
  tokenId: 'tok_01JAB3XQ8ZK4M6N2P5R7S9T0VB',
}
const AGENT = contextFor(TENANT, UNTOUCHED, { clock: CLOCK })
const READER = asReader({ ...AGENT, view: 'published' })
const PREVIEW = asReader({ ...AGENT, view: { changeset: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX' } })

const READ = { name: 'get_entry', effect: 'read' } as const
const WRITE = { name: 'create_draft', effect: 'write' } as const

function refusal(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (error instanceof HollwareError) {
      return { code: error.code, message: error.message, fix: error.fix }
    }
    throw error
  }
  throw new Error('it was not refused')
}

describe('toInternal', () => {
  it('reads the version stable names when none is given, an alias or a key otherwise', () => {
    expect([
      toInternal(AGENT, READ, { collection: 'docs', slug: 'intro' }),
      toInternal(AGENT, READ, { collection: 'docs', contentVersion: 'next', slug: 'intro' }),
      toInternal(AGENT, READ, { collection: 'docs', contentVersion: '1.x', slug: 'intro' }),
    ]).toEqual([
      { collection: 'docs@2', slug: 'intro' },
      { collection: 'docs@3', slug: 'intro' },
      { collection: 'docs', slug: 'intro' },
    ])
  })

  it('writes only to a version named by its key, and lists the keys otherwise', () => {
    expect(toInternal(AGENT, WRITE, { collection: 'docs', contentVersion: '1.x' })).toEqual({
      collection: 'docs',
    })
    expect(refusal(() => toInternal(AGENT, WRITE, { collection: 'docs', slug: 'intro' }))).toEqual({
      code: 'invalid_input',
      message: 'The collection "docs" has versions, and create_draft writes to one of them.',
      fix: 'Pass contentVersion, the key of a version: "1.x", "2.x", "3.x".',
    })
    expect(
      refusal(() => toInternal(AGENT, WRITE, { collection: 'docs', contentVersion: 'stable' })),
    ).toEqual({
      code: 'invalid_input',
      message: '"stable" is an alias of a version, and aliases resolve only on reads.',
      fix: 'Pass the key of a version: "1.x", "2.x", "3.x".',
    })
  })

  it('answers unknown_content_version for a key the family lacks or a version still preparing', () => {
    const unknown = (key: string) => ({
      code: 'unknown_content_version',
      message: `The collection "docs" has no version "${key}".`,
      fix: 'Pass one of its versions: "1.x", "2.x", "3.x". describe_site lists them.',
    })

    expect(
      refusal(() => toInternal(AGENT, READ, { collection: 'docs', contentVersion: '9.x' })),
    ).toEqual(unknown('9.x'))
    expect(
      refusal(() => toInternal(AGENT, READ, { collection: 'docs', contentVersion: '4.x' })),
    ).toEqual(unknown('4.x'))
  })

  it('hides a private version from a read of what is published, and shows it to a preview and an agent', () => {
    const private3 = { collection: 'docs', contentVersion: '3.x' }

    expect(refusal(() => toInternal(READER, READ, private3))).toEqual({
      code: 'unknown_content_version',
      message: 'The collection "docs" has no version "3.x".',
      fix: 'Pass one of its versions: "1.x", "2.x". describe_site lists them.',
    })
    expect([toInternal(PREVIEW, READ, private3), toInternal(AGENT, READ, private3)]).toEqual([
      { collection: 'docs@3' },
      { collection: 'docs@3' },
    ])
  })

  it('refuses an internal name, and a version of a collection without versions', () => {
    expect(refusal(() => toInternal(AGENT, READ, { collection: 'docs@2' }))).toEqual({
      code: 'unknown_collection',
      message: 'The site has no collection "docs@2".',
      fix: 'Name the collection "docs" and its version by contentVersion.',
    })
    expect(
      refusal(() => toInternal(AGENT, READ, { collection: 'pages', contentVersion: '1.x' })),
    ).toEqual({
      code: 'unknown_content_version',
      message: 'The collection "pages" has no versions.',
      fix: 'Leave contentVersion out for it.',
    })
    expect(toInternal(AGENT, WRITE, { collection: 'pages', slug: 'about' })).toEqual({
      collection: 'pages',
      slug: 'about',
    })
  })

  it('leaves the family name and the key of the operations on versions as they are', () => {
    const input = { collection: 'docs', key: '1.x', contentVersion: '2.x', alias: 'stable' }

    expect(
      [
        'enable_content_versions',
        'create_content_version',
        'update_content_version',
        'set_content_version_alias',
        'delete_content_version',
        'restore_content_version',
        'compare_content_versions',
      ].map((name) => toInternal(AGENT, { name, effect: 'write' }, input)),
    ).toEqual([input, input, input, input, input, input, input])
  })
})

describe('toPublic', () => {
  it('names the family and the version of every internal collection, but inside what content holds', () => {
    expect(
      toPublic(SITE, {
        outcome: 'ok',
        entry: { collection: 'docs@2', frontmatter: { collection: 'docs@2' } },
        entries: [{ collection: 'docs' }, { collection: 'pages' }],
        schema: { collection: 'docs' },
        contentVersions: { aliases: { collection: 'docs' }, label: { collection: 'docs' } },
        references: {
          aliases: [{ collection: 'docs@2' }],
          contentVersions: [{ collection: 'docs@2' }],
          fields: [{ collection: 'docs@2' }],
        },
      }),
    ).toEqual({
      outcome: 'ok',
      entry: { collection: 'docs', contentVersion: '2.x', frontmatter: { collection: 'docs@2' } },
      entries: [{ collection: 'docs', contentVersion: '1.x' }, { collection: 'pages' }],
      schema: { collection: 'docs' },
      contentVersions: { aliases: { collection: 'docs' }, label: { collection: 'docs' } },
      references: {
        aliases: [{ collection: 'docs', contentVersion: '2.x' }],
        contentVersions: [{ collection: 'docs', contentVersion: '2.x' }],
        fields: [{ collection: 'docs', contentVersion: '2.x' }],
      },
    })
  })

  it('answers the output itself for a site without versions', () => {
    const output = { outcome: 'ok', entry: { collection: 'blog' } }

    expect(toPublic(blogSite('plain'), output)).toBe(output)
  })
})

describe('invoke on a site with versions', () => {
  it('hands the handler the internal collection and answers the family and the version', async () => {
    const { handlers: fake, seen } = fakeHandlers({
      get_entry: async () => ({ outcome: 'ok', entry: { ...ENTRY, collection: 'docs@3' } }),
    })

    const answer = await invoke(
      fake,
      getEntry,
      getEntry.input.parse({ collection: 'docs', contentVersion: 'next', locale: 'en', slug: 'a' }),
      AGENT,
    )

    expect(seen.map((one) => Reflect.get(Object(one.input), 'collection'))).toEqual(['docs@3'])
    expect(Reflect.get(Object(Reflect.get(Object(answer), 'entry')), 'collection')).toBe('docs')
    expect(Reflect.get(Object(Reflect.get(Object(answer), 'entry')), 'contentVersion')).toBe('3.x')
  })

  it('refuses a write that names no version before its handler runs', async () => {
    const { handlers: fake, seen } = fakeHandlers()

    await expect(
      invoke(
        fake,
        createDraft,
        createDraft.input.parse({ collection: 'docs', locale: 'en', slug: 'a', markdown: '# A' }),
        AGENT,
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(seen).toEqual([])
  })
})

describe('describe_site on a site with versions', () => {
  async function described(context: OperationContext, input: Record<string, unknown>) {
    const answer = await invoke(handlers, describeSite, describeSite.input.parse(input), context)
    return describeSite.output.parse(answer).site.collections.map((collection) => ({
      name: collection.name,
      fields: Object.keys(Object(collection.schema['properties'])),
      routes: collection.routes,
      contentVersions: collection.contentVersions,
    }))
  }

  const VERSIONS = [
    {
      key: '1.x',
      label: {},
      order: 1,
      copiedFrom: null,
      maintenance: 'deprecated',
      visibility: 'public',
      indexing: 'noindex',
      state: 'ready',
    },
    {
      key: '2.x',
      label: { en: 'Two' },
      order: 2,
      copiedFrom: null,
      maintenance: 'supported',
      visibility: 'public',
      indexing: 'index',
      state: 'ready',
    },
  ]
  const HIDDEN = [
    {
      key: '3.x',
      label: {},
      order: 3,
      copiedFrom: null,
      maintenance: 'supported',
      visibility: 'private',
      indexing: 'index',
      state: 'ready',
    },
    {
      key: '4.x',
      label: {},
      order: 4,
      copiedFrom: null,
      maintenance: 'supported',
      visibility: 'public',
      indexing: 'index',
      state: 'preparing',
    },
  ]

  it('shows a family once, under its name, with the schema of stable and every version', async () => {
    expect(await described(AGENT, {})).toEqual([
      {
        name: 'docs',
        fields: ['title', 'since'],
        routes: { en: '/docs/:slug/' },
        contentVersions: {
          urlStrategy: 'clean',
          versions: [...VERSIONS, ...HIDDEN],
          aliases: { stable: '2.x', next: '3.x' },
        },
      },
      { name: 'pages', fields: ['title'], routes: { en: '/:slug/' }, contentVersions: undefined },
    ])
  })

  it('describes the version asked for, and leaves out of a reader what is not public or not ready', async () => {
    expect(await described(READER, { collection: 'docs', contentVersion: '1.x' })).toEqual([
      {
        name: 'docs',
        fields: ['title'],
        routes: { en: '/docs/1.x/:slug/' },
        contentVersions: {
          urlStrategy: 'clean',
          versions: VERSIONS,
          aliases: { stable: '2.x' },
        },
      },
    ])
  })

  it('shows a preview the private versions too, and none that is not ready', async () => {
    const [docs] = await described(PREVIEW, { collection: 'docs' })

    expect(docs?.contentVersions?.versions.map(({ key }) => key)).toEqual(['1.x', '2.x', '3.x'])
  })

  it('tells a reader the layouts of what it lists only', async () => {
    const layout = { revision: 1, default: null, field: 'layout' }
    const LAYOUTS = { docs: layout, 'docs@2': layout, pages: layout }
    const told = async (
      [first, others]: readonly ResolvedEdition['visibility'][],
      reads: typeof asReader,
    ) => {
      const collections = new Map(
        [...SITE.collections].map(([name, collection]) => [
          name,
          collection.edition === null || first === undefined || others === undefined
            ? collection
            : {
                ...collection,
                edition: { ...collection.edition, visibility: name === 'docs' ? first : others },
              },
        ]),
      )
      const answer = await invoke(
        handlers,
        describeSite,
        describeSite.input.parse({}),
        reads({ ...AGENT, site: { ...SITE, collections, layouts: LAYOUTS }, view: 'published' }),
      )
      return Object.keys(describeSite.output.parse(answer).site.layouts ?? {})
    }

    expect([
      await told(['public', 'public'], asReader),
      await told(['private', 'public'], asReader),
      await told(['unlisted', 'unlisted'], asReader),
      await told(['private', 'private'], asReader),
      await told(['private', 'private'], (context) => context),
    ]).toEqual([
      ['docs', 'pages'],
      ['docs', 'pages'],
      ['pages'],
      ['pages'],
      ['docs', 'docs@2', 'pages'],
    ])
  })
})
