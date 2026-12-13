import { describe, expect, it } from 'vite-plus/test'

import { createHollware, hollwareBinding, type HollwareReader } from '../src/index.ts'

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
      return { outcome: 'ok', entry: entry(args[2]) }
    },
    async listEntries(...args) {
      calls.push(['list', ...args])
      return { outcome: 'ok', entries: [{ ...entry('one'), images: COVER }], nextCursor: 'c2' }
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
      return { outcome: 'not_found' }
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

    expect(calls).toEqual([['translations', 's', 'blog', 'g1']])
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
      'Hollware: the Worker has no service binding HOLLWARE to the Hollware entrypoint: add it to services in wrangler.jsonc.',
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
