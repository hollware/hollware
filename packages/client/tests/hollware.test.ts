import { describe, expect, it } from 'vite-plus/test'

import {
  createHollware,
  hollwareBinding,
  type EntryLayout,
  type HollwareReader,
} from '../src/index.ts'

type Found = NonNullable<Awaited<ReturnType<HollwareReader['getEntry']>>['entry']>
const AT = '2026-10-01T00:00:00.000Z'

function entry(slug: string): Found {
  return {
    id: 'ent_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
    collection: 'blog',
    locale: 'en',
    slug,
    parent: null,
    slugPath: slug,
    path: `/blog/${slug}/`,
    position: null,
    translationGroup: 'g1',
    status: 'published',
    version: 3,
    frontmatter: { title: slug },
    tags: ['a'],
    hasUnpublishedChanges: false,
    publishedAt: AT,
    scheduledAt: null,
    deletedAt: null,
    updatedAt: AT,
    revision: 'rev_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
    unpublishAt: null,
    verdict: { ok: true, phase: 'publish', errors: [], warnings: [], contractsHash: 'h' },
    lastPublication: null,
    document: { nodes: [['p', {}, slug]], frontmatter: {}, meta: {} },
  }
}

const COVER = {
  'https://cms.test/assets/s/ast_0123456789abcdef0123456789': {
    width: 1600,
    height: 900,
    srcset: 'https://cms.test/assets/s/ast_0123456789abcdef0123456789/640 640w',
  },
}

type Described = Awaited<ReturnType<HollwareReader['describeSite']>>['site']
const SITE: Described = {
  key: 's',
  locales: ['en'],
  defaultLocale: 'en',
  url: null,
  styleGuide: null,
  contracts: [],
  collections: [],
}

function fakeReader(missing: readonly string[] = []) {
  const calls: unknown[][] = []
  const reader: HollwareReader = {
    async getEntry(...args) {
      calls.push(['get', ...args])
      if (missing.includes(args[2])) return { outcome: 'not_found' }
      if (args[3] === 'pt') return { outcome: 'ok', entry: entry(args[2]), fallbackFor: 'pt' }
      return { outcome: 'ok', entry: entry(args[2]) }
    },
    async listEntries(...args) {
      calls.push(['list', ...args])
      return {
        outcome: 'ok',
        entries: [{ ...entry('one'), images: COVER }],
        nextCursor: 'c2',
        ...(args[2]?.locale === 'pt' ? { locales: ['pt', 'en'] } : {}),
      }
    },
    async getTranslations(...args) {
      calls.push(['translations', ...args])
      return {
        outcome: 'ok',
        entries: [entry('uno'), { ...entry('one'), locale: 'es', path: null }],
      }
    },
    async getNavigation(...args) {
      calls.push(['navigation', ...args])
      return {
        outcome: 'ok',
        collection: args[1],
        locale: args[2]?.locale ?? 'en',
        ...(args[2]?.locale === 'pt' ? { locales: ['pt', 'en'] } : {}),
        groups: [
          {
            name: 'start',
            entries: [
              {
                slug: 'one',
                title: 'One',
                description: null,
                path: '/one/',
                order: 1,
                parent: null,
                children: [],
              },
            ],
          },
        ],
      }
    },
    async resolvePath(...args) {
      calls.push(['resolve', ...args])
      const where = { collection: 'blog', locale: 'en', slug: 'hello', path: '/help/start/hello/' }
      if (args[1] === '/help/start/hello/') return { outcome: 'ok', ...where }
      if (args[1] === '/help/hello/') return { outcome: 'redirect', ...where }
      if (args[1] === '/es/help/hello/') return { outcome: 'ok', ...where, fallbackFor: 'es' }
      return { outcome: 'not_found' }
    },
    async getMenu(...args) {
      calls.push(['menu', ...args])
      if (args[1] !== 'main') return { outcome: 'not_found' }
      return {
        outcome: 'ok',
        name: 'main',
        locale: args[2]?.locale ?? 'en',
        revision: 2,
        label: 'Main',
        items: [],
        tags: ['site'],
      }
    },
    async describeSite(...args) {
      calls.push(['describe', ...args])
      return { outcome: 'ok', site: SITE }
    },
    async listRedirects(...args) {
      calls.push(['redirects', ...args])
      const page = args[1]?.cursor === undefined ? 1 : 2
      return {
        outcome: 'ok',
        redirects:
          page === 1
            ? [
                {
                  collection: 'blog',
                  locale: 'en',
                  from: 'elsewhere',
                  to: 'other',
                  fromPath: '/en/blog/elsewhere/',
                  toPath: '/en/blog/other/',
                  entryId: 'ent_01J9ZQ3X5V7K2M4N6P8R0T1W3Z',
                },
              ]
            : [
                {
                  collection: 'blog',
                  locale: 'en',
                  from: 'old-hello',
                  to: 'hello',
                  fromPath: '/en/blog/old-hello/',
                  toPath: '/en/blog/hello/',
                  entryId: 'ent_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
                },
              ],
        nextCursor: page === 1 ? 'c2' : null,
      }
    },
    async search(...args) {
      calls.push(['search', ...args])
      return {
        outcome: 'ok',
        mode: 'fulltext',
        results: [
          {
            entry: entry('one'),
            snippet: 'the [edge]',
            score: 2.5,
            passage: { heading: 'Edge', text: 'The edge.', url: 'https://example.com/one/' },
          },
        ],
      }
    },
  }
  return { reader, calls }
}

describe('createHollware', () => {
  it('finds where an entry that moved is now, over every page of the redirects', async () => {
    const { reader, calls } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    const moved = await hollware.redirectFor('blog', 'en', 'old-hello')
    const never = await hollware.redirectFor('blog', 'en', 'never-was')

    expect([moved, never]).toEqual([{ slug: 'hello', path: '/en/blog/hello/' }, undefined])
    expect(calls.slice(0, 2)).toEqual([
      ['redirects', 's', { collection: 'blog', locale: 'en', limit: 500 }],
      ['redirects', 's', { collection: 'blog', locale: 'en', limit: 500, cursor: 'c2' }],
    ])
  })

  it('searches the site, and sends the page no more of each entry than a summary', async () => {
    const { reader, calls } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    const found = await hollware.search('edge', { locale: 'en', limit: 5 })
    const described = await hollware.describeSite()

    expect(calls).toEqual([
      ['search', 's', 'edge', { locale: 'en', limit: 5 }],
      ['describe', 's'],
    ])
    expect(found.mode).toBe('fulltext')
    expect(found.results.map((result) => [result.snippet, result.score, result.passage])).toEqual([
      ['the [edge]', 2.5, { heading: 'Edge', text: 'The edge.', url: 'https://example.com/one/' }],
    ])
    expect(Object.keys(found.results[0]?.entry ?? {})).not.toContain('verdict')
    expect(described).toBe(SITE)
  })

  it('reads the document of an entry in its locale, and sends the page no more than it shows', async () => {
    const { reader, calls } = fakeReader()

    const answer = await createHollware({ site: 's', reader }).getEntry('blog', 'en', 'hello')

    expect(calls).toEqual([['get', 's', 'blog', 'hello', 'en', { formats: ['document'] }]])
    expect(answer).toEqual({
      preview: false,
      entry: {
        id: 'ent_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
        collection: 'blog',
        locale: 'en',
        slug: 'hello',
        parent: null,
        slugPath: 'hello',
        path: '/blog/hello/',
        translationGroup: 'g1',
        frontmatter: { title: 'hello' },
        tags: ['a'],
        publishedAt: AT,
        updatedAt: AT,
        document: { nodes: [['p', {}, 'hello']], frontmatter: {}, meta: {} },
      },
    })
  })

  it('reads some fields or sections of an entry, its outline, and the release it is read from', async () => {
    const { reader, calls } = fakeReader()
    const sections = [
      { id: 'sec_a', heading: null, level: 0, anchor: null, hash: 'a'.repeat(64) },
      { id: 'sec_b', heading: 'Install', level: 2, anchor: 'install', hash: 'b'.repeat(64) },
    ]
    const outlined: HollwareReader = {
      ...reader,
      async getEntry(...args) {
        calls.push(['get', ...args])
        const { document: _document, ...found } = entry(args[2])
        return {
          outcome: 'ok',
          entry: { ...found, sections, schemaVersion: 'c'.repeat(64) },
          release: 'rel_01KC0000000000000000000000',
        }
      },
    }
    const hollware = createHollware({ site: 's', reader: outlined })

    const outline = await hollware.getEntry('blog', 'en', 'hello', { outline: true })
    await hollware.getEntry('blog', 'en', 'hello', { fields: ['title'], sections: ['sec_b'] })

    expect(calls).toEqual([
      ['get', 's', 'blog', 'hello', 'en', { formats: ['document'], outline: true }],
      [
        'get',
        's',
        'blog',
        'hello',
        'en',
        { formats: ['document'], fields: ['title'], sections: ['sec_b'] },
      ],
    ])
    expect([outline?.sections, outline?.release, outline?.schemaVersion]).toEqual([
      [
        { id: 'sec_a', heading: null, level: 0, anchor: null },
        { id: 'sec_b', heading: 'Install', level: 2, anchor: 'install' },
      ],
      'rel_01KC0000000000000000000000',
      'c'.repeat(64),
    ])
    expect(outline?.entry.document).toBeUndefined()
  })

  it('reads the layout of an entry when asked, and answers null for a collection with none', async () => {
    const { reader, calls } = fakeReader()
    const layout: EntryLayout = {
      recipe: 'landing',
      revision: 2,
      nodes: [
        {
          id: 'rcn_a',
          depth: 0,
          kind: 'slot',
          props: {},
          slot: { name: null, section: null, nodes: [0, 1] },
        },
      ],
      unresolved: [],
      tags: ['site'],
    }
    const laid: HollwareReader = {
      ...reader,
      async getEntry(...args) {
        calls.push(['get', ...args])
        return { outcome: 'ok', entry: entry(args[2]), layout: args[2] === 'home' ? layout : null }
      },
    }
    const hollware = createHollware({ site: 's', reader: laid })

    const home = await hollware.getEntry('pages', 'en', 'home', { layout: true })
    const plain = await hollware.getEntry('pages', 'en', 'plain', { layout: true })
    const none = await hollware.getEntry('pages', 'en', 'home')

    expect(calls).toEqual([
      ['get', 's', 'pages', 'home', 'en', { formats: ['document'], layout: true }],
      ['get', 's', 'pages', 'plain', 'en', { formats: ['document'], layout: true }],
      ['get', 's', 'pages', 'home', 'en', { formats: ['document'] }],
    ])
    expect([home?.layout, plain?.layout]).toEqual([layout, null])
    expect(none?.layout).toEqual(layout)
  })

  it('reads the blocks of an entry with their ids when asked', async () => {
    const { reader, calls } = fakeReader()
    const blocks = [
      {
        id: 'blk_0123456789abcdef',
        name: 'pricing',
        parent: null,
        slot: null,
        path: [1],
        hash: 'a'.repeat(64),
      },
    ]
    const held: HollwareReader = {
      ...reader,
      async getEntry(...args) {
        calls.push(['get', ...args])
        return { outcome: 'ok', entry: entry(args[2]), blocks }
      },
    }
    const hollware = createHollware({ site: 's', reader: held })

    const read = await hollware.getEntry('pages', 'en', 'home', { blocks: true })

    expect(calls).toEqual([
      ['get', 's', 'pages', 'home', 'en', { formats: ['document'], blocks: true }],
    ])
    expect(read?.blocks).toEqual(blocks)
  })

  it('says the locale an entry and a listing fell back from', async () => {
    const { reader } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    const read = await hollware.getEntry('blog', 'pt', 'hello')
    const listed = await hollware.listEntries('blog', { locale: 'pt' })
    const own = await hollware.listEntries('blog', { locale: 'en' })
    const navigation = await hollware.getNavigation('docs', { locale: 'pt' })

    expect([
      read?.entry.locale,
      read?.fallbackFor,
      listed.locales,
      'locales' in own,
      navigation?.locales,
    ]).toEqual(['en', 'pt', ['pt', 'en'], false, ['pt', 'en']])
  })

  it('answers undefined for an entry that is not found', async () => {
    const { reader } = fakeReader(['gone'])

    expect(
      await createHollware({ site: 's', reader }).getEntry('blog', 'en', 'gone'),
    ).toBeUndefined()
  })

  it('lists a collection with its filters, a summary per entry, and the cursor', async () => {
    const { reader, calls } = fakeReader()

    const page = await createHollware({ site: 's', reader }).listEntries('blog', {
      locale: 'en',
      tag: 'a',
      limit: 5,
      cursor: 'c1',
    })

    expect(calls).toEqual([
      ['list', 's', 'blog', { locale: 'en', tag: 'a', limit: 5, cursor: 'c1' }],
    ])
    expect(page.nextCursor).toBe('c2')
    expect(page.entries).toEqual([
      {
        id: 'ent_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
        collection: 'blog',
        locale: 'en',
        slug: 'one',
        parent: null,
        slugPath: 'one',
        path: '/blog/one/',
        translationGroup: 'g1',
        frontmatter: { title: 'one' },
        tags: ['a'],
        publishedAt: AT,
        updatedAt: AT,
        images: COVER,
      },
    ])
  })

  it('answers the locale and slug of each entry of a translation group', async () => {
    const { reader, calls } = fakeReader()

    const found = await createHollware({ site: 's', reader }).getTranslations('blog', 'g1')

    expect(calls).toEqual([['translations', 's', 'blog', 'g1', {}]])
    expect(found).toEqual([
      { locale: 'en', slug: 'uno', path: '/blog/uno/' },
      { locale: 'es', slug: 'one', path: null },
    ])
  })

  it('reads the navigation of a collection in a locale, without the outcome', async () => {
    const { reader, calls } = fakeReader()

    const navigation = await createHollware({ site: 's', reader }).getNavigation('docs', {
      locale: 'es',
    })

    expect(calls).toEqual([['navigation', 's', 'docs', { locale: 'es' }]])
    expect(navigation).toEqual({
      collection: 'docs',
      locale: 'es',
      groups: [
        {
          name: 'start',
          entries: [
            {
              slug: 'one',
              title: 'One',
              description: null,
              path: '/one/',
              order: 1,
              parent: null,
              children: [],
            },
          ],
        },
      ],
    })
  })

  it('reads a menu in a locale, and undefined for a menu the site has not', async () => {
    const { reader, calls } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    const menu = await hollware.getMenu('main', { locale: 'es' })
    const none = await hollware.getMenu('footer')

    expect([menu, none]).toEqual([
      {
        outcome: 'ok',
        name: 'main',
        locale: 'es',
        revision: 2,
        label: 'Main',
        items: [],
        tags: ['site'],
      },
      undefined,
    ])
    expect(calls).toEqual([
      ['menu', 's', 'main', { locale: 'es' }],
      ['menu', 's', 'footer', {}],
    ])
  })

  it('resolves a reader given as a function on each read, not when it is made', async () => {
    const { reader } = fakeReader()
    let resolved = 0
    const hollware = createHollware({
      site: 's',
      reader: () => {
        resolved += 1
        return reader
      },
    })
    expect(resolved).toBe(0)

    await hollware.getEntry('blog', 'en', 'a')
    await hollware.listEntries('blog')

    expect(resolved).toBe(2)
  })
})

describe('hollwareBinding', () => {
  it('passes a reader through, and names the missing binding otherwise', () => {
    const { reader } = fakeReader()

    expect(hollwareBinding(reader)).toBe(reader)
    expect(() => hollwareBinding(undefined)).toThrow(
      'Hollware: the Worker has no service binding HOLLWARE to the Hollware entrypoint: add it to the env of cloudflare.config.ts as bindings.worker() (to services in a wrangler.jsonc).',
    )
    expect(() => hollwareBinding({}, 'CMS')).toThrow('no service binding CMS')
  })
})

describe('getPage', () => {
  it('reads the entry a path names', async () => {
    const { reader, calls } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    const answer = await hollware.getPage('/help/start/hello/')

    expect(answer.outcome === 'ok' ? [answer.entry.slug, answer.preview] : answer).toEqual([
      'hello',
      false,
    ])
    expect(calls.slice(0, 2)).toEqual([
      ['resolve', 's', '/help/start/hello/'],
      ['get', 's', 'blog', 'hello', 'en', { formats: ['document'] }],
    ])
  })

  it('reads the entry of the locale a path falls back to, and says which locale it was for', async () => {
    const { reader, calls } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    const answer = await hollware.getPage('/es/help/hello/')
    await hollware.getPage('/es/help/hello/', { fallback: false })

    expect(answer.outcome === 'ok' ? [answer.entry.locale, answer.fallbackFor] : answer).toEqual([
      'en',
      'es',
    ])
    expect(calls.filter(([kind]) => kind === 'resolve')).toEqual([
      ['resolve', 's', '/es/help/hello/'],
      ['resolve', 's', '/es/help/hello/', { fallback: false }],
    ])
    expect(calls.at(-1)).toEqual([
      'get',
      's',
      'blog',
      'hello',
      'en',
      { formats: ['document'], fallback: false },
    ])
  })

  it('answers where the entry is now for a path it had, and not_found for one no entry has', async () => {
    const { reader, calls } = fakeReader()
    const hollware = createHollware({ site: 's', reader })

    expect(await hollware.getPage('/help/hello/')).toEqual({
      outcome: 'redirect',
      path: '/help/start/hello/',
    })
    expect(await hollware.getPage('/nothing/')).toEqual({ outcome: 'not_found' })
    expect(calls.map(([kind]) => kind)).toEqual(['resolve', 'resolve'])
  })
})

const DOCS: Described['collections'][number] = {
  name: 'docs',
  schema: {},
  routes: { en: '/docs/:contentVersion/:slug/' },
  translationGroupField: null,
  tagsField: null,
  sortByField: null,
  components: [],
  contracts: [],
  maxMarkdownBytes: 1000,
  styleGuide: null,
}

const VERSION = {
  key: '2.x',
  label: { en: 'Version 2' },
  order: 2,
  copiedFrom: '1.x',
  maintenance: 'active',
  visibility: 'public',
  indexing: 'index',
  state: 'ready',
}

describe('content versions', () => {
  const ALTERNATES = [
    { contentVersion: '1.x', label: 'Version 1', path: '/docs/1.x/hello/', url: null },
  ]

  function versionedReader() {
    const { reader, calls } = fakeReader()
    const versioned: HollwareReader = {
      ...reader,
      async getEntry(...args) {
        calls.push(['get', ...args])
        return {
          outcome: 'ok',
          entry: { ...entry(args[2]), collection: 'docs', contentVersion: '2.x' },
          alternates: ALTERNATES,
          indexing: 'noindex',
        }
      },
      async getNavigation(...args) {
        calls.push(['navigation', ...args])
        return {
          outcome: 'ok',
          collection: 'docs',
          contentVersion: '2.x',
          locale: 'en',
          groups: [],
        }
      },
      async resolvePath(...args) {
        calls.push(['resolve', ...args])
        const where = { collection: 'docs', locale: 'en', slug: 'hello' }
        if (args[1] === '/docs/2.x/hello/') {
          return { outcome: 'ok', ...where, contentVersion: '2.x', path: '/docs/2.x/hello/' }
        }
        if (args[1] === '/docs/stable/hello/') {
          return { outcome: 'redirect', ...where, path: '/docs/hello/', permanent: false }
        }
        return { outcome: 'not_found', contentVersion: '2.x', alternates: ALTERNATES }
      },
      async describeSite(...args) {
        calls.push(['describe', ...args])
        return {
          outcome: 'ok',
          site: {
            ...SITE,
            collections: [
              {
                ...DOCS,
                contentVersions: {
                  urlStrategy: 'clean',
                  versions: [VERSION],
                  aliases: { stable: '2.x' },
                },
              },
            ],
          },
        }
      },
    }
    return { reader: versioned, calls }
  }

  it('reads an entry in a version, with the page in the other versions and its indexing', async () => {
    const { reader, calls } = versionedReader()

    const answer = await createHollware({ site: 's', reader }).getEntry('docs', 'en', 'hello', {
      contentVersion: '2.x',
    })

    expect(calls).toEqual([
      ['get', 's', 'docs', 'hello', 'en', { contentVersion: '2.x', formats: ['document'] }],
    ])
    expect([answer?.entry.contentVersion, answer?.alternates, answer?.indexing]).toEqual([
      '2.x',
      ALTERNATES,
      'noindex',
    ])
  })

  it('reads the page of a path in the version the path names', async () => {
    const { reader, calls } = versionedReader()
    const hollware = createHollware({ site: 's', reader })

    await hollware.getPage('/docs/2.x/hello/')
    const temporary = await hollware.getPage('/docs/stable/hello/')
    const missing = await hollware.getPage('/docs/2.x/gone/')

    expect(calls[1]).toEqual([
      'get',
      's',
      'docs',
      'hello',
      'en',
      { contentVersion: '2.x', formats: ['document'] },
    ])
    expect([temporary, missing]).toEqual([
      { outcome: 'redirect', path: '/docs/hello/', permanent: false },
      { outcome: 'not_found', contentVersion: '2.x', alternates: ALTERNATES },
    ])
  })

  it('reads translations, navigation and redirects of a version', async () => {
    const { reader, calls } = versionedReader()
    const hollware = createHollware({ site: 's', reader })
    const version = { contentVersion: '1.x' }

    await hollware.getTranslations('docs', 'g1', version)
    const navigation = await hollware.getNavigation('docs', version)
    await hollware.redirectFor('docs', 'en', 'old-hello', version)

    expect(calls.slice(0, 3)).toEqual([
      ['translations', 's', 'docs', 'g1', { contentVersion: '1.x' }],
      ['navigation', 's', 'docs', { contentVersion: '1.x' }],
      ['redirects', 's', { collection: 'docs', contentVersion: '1.x', locale: 'en', limit: 500 }],
    ])
    expect(navigation.contentVersion).toBe('2.x')
  })

  it('lists the versions of a collection, and nothing for one without them', async () => {
    const { reader } = versionedReader()
    const hollware = createHollware({ site: 's', reader })

    expect(await hollware.getContentVersions('docs')).toEqual({
      urlStrategy: 'clean',
      versions: [VERSION],
      aliases: { stable: '2.x' },
    })
    expect(await hollware.getContentVersions('blog')).toBeUndefined()
  })
})
