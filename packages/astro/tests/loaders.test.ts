import {
  HollwareClientError,
  type HollwarePreviewReader,
  type HollwareReader,
} from '@hollware/client'
import { describe, expect, it } from 'vite-plus/test'

import {
  contentNodes,
  hollwareBinding,
  hollwareLiveLoader,
  hollwareMenu,
  hollwareNavigation,
  hollwareOutline,
  hollwareTranslations,
  loadInto,
  type LoadContext,
} from '../src/index.ts'
import { createSource } from '../src/source.ts'

type Listed = Awaited<ReturnType<HollwareReader['listEntries']>>['entries'][number]
type Found = NonNullable<Awaited<ReturnType<HollwareReader['getEntry']>>['entry']>
type Published = Found & { html: string }

const AT = '2026-10-01T00:00:00.000Z'

function post(slug: string, title: string): Published {
  return {
    id: 'ent_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
    collection: 'blog',
    locale: 'en',
    slug,
    parent: null,
    slugPath: slug,
    path: `/blog/${slug}/`,
    position: null,
    translationGroup: null,
    status: 'published',
    version: 1,
    frontmatter: { title },
    tags: [],
    hasUnpublishedChanges: false,
    publishedAt: AT,
    scheduledAt: null,
    deletedAt: null,
    updatedAt: AT,
    revision: 'rev_01J9ZQ3X5V7K2M4N6P8R0T1W3Y',
    unpublishAt: null,
    verdict: { ok: true, phase: 'publish', errors: [], warnings: [], contractsHash: 'h' },
    lastPublication: null,
    html: `<h1>${title}</h1>`,
  }
}

const BLOCKS = [
  { id: 'blk_pricing', name: 'pricing', parent: null, slot: null, path: [1], hash: 'h' },
]

const SECTIONS = [
  { id: 'sec_0000000000000001', heading: null, level: 0, anchor: null, hash: 'a' },
  {
    id: 'sec_0000000000000002',
    heading: 'Why it matters',
    level: 2,
    anchor: 'why-it-matters',
    hash: 'b',
  },
]

function fakeReader(
  published: readonly Published[],
  answered: { readonly blocks?: typeof BLOCKS; readonly unasked?: boolean } = {},
) {
  const calls: string[] = []
  const reader: HollwareReader = {
    async listEntries(site, collection, options) {
      calls.push(
        `list ${site} ${collection} ${options?.locale} ${options?.tag} ${options?.limit} ${options?.cursor}`,
      )
      const start = options?.cursor === undefined ? 0 : Number(options.cursor)
      const entries: Listed[] = published.slice(start, start + 2)
      return {
        outcome: 'ok',
        entries,
        nextCursor: start + 2 < published.length ? String(start + 2) : null,
      }
    },
    async getEntry(site, collection, slug, locale, options) {
      const parts = [
        options?.fields === undefined ? '' : ` fields=${options.fields.join(',')}`,
        options?.sections === undefined ? '' : ` sections=${options.sections.join(',')}`,
        options?.outline === true ? ' outline' : '',
        options?.blocks === true ? ' blocks' : '',
      ].join('')
      calls.push(
        `get ${site} ${collection} ${locale} ${slug} ${options?.formats?.join(',')}${parts}`,
      )
      const found = published.find((entry) => entry.slug === slug)
      if (found === undefined) return { outcome: 'not_found' }
      if (options?.outline === true) {
        const { html: _html, ...rest } = found
        return { outcome: 'ok', entry: { ...rest, sections: SECTIONS } }
      }
      if (options?.sections !== undefined) {
        return {
          outcome: 'ok',
          entry: {
            ...found,
            frontmatter: options.fields === undefined ? found.frontmatter : {},
            html: options.sections.map((id) => `<h2>${id}</h2>`).join(''),
          },
        }
      }
      return {
        outcome: 'ok',
        entry: found,
        ...(options?.blocks === true || answered.unasked === true
          ? { blocks: answered.blocks ?? BLOCKS }
          : {}),
      }
    },
    async getTranslations(site, collection, group) {
      calls.push(`translations ${site} ${collection} ${group}`)
      return {
        outcome: 'ok',
        entries: [
          { ...post('hello', 'Hello'), locale: 'en' },
          { ...post('hola', 'Hola'), locale: 'es' },
        ],
      }
    },
    async getNavigation(site, collection, options) {
      calls.push(`navigation ${site} ${collection} ${options?.locale}`)
      return {
        outcome: 'ok',
        collection,
        locale: options?.locale ?? 'en',
        groups: [
          {
            name: null,
            entries: [
              {
                slug: 'hello',
                title: 'Hello',
                description: null,
                path: '/hello/',
                order: null,
                parent: null,
                children: [],
              },
            ],
          },
        ],
      }
    },
    async getMenu(site, name, options) {
      calls.push(`menu ${site} ${name} ${options?.locale}`)
      return name === 'main'
        ? {
            outcome: 'ok',
            name,
            locale: options?.locale ?? 'en',
            revision: 1,
            label: null,
            items: [
              {
                id: 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
                label: 'Hello',
                href: '/hello/',
                external: false,
                children: [],
              },
            ],
            tags: ['site'],
          }
        : { outcome: 'not_found' }
    },
    async describeSite() {
      throw new Error('not read')
    },
    async search() {
      throw new Error('not read')
    },
    async listRedirects() {
      throw new Error('not read')
    },
    async resolvePath() {
      throw new Error('not read')
    },
  }
  return { reader, calls }
}

const POSTS = [post('hello', 'Hello'), post('second', 'Second'), post('third', 'Third')]

const base = { site: 'playground', collection: 'blog', locale: 'en' }

describe('hollwareLiveLoader', () => {
  it('gives an entry its slug as id, its frontmatter as data and the HTML of Hollware as rendered.html', async () => {
    const { reader, calls } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({ ...base, reader })

    const entry = await loader.loadEntry({ collection: 'blog', filter: { id: 'hello' } })

    expect(entry).toEqual({
      id: 'hello',
      data: { title: 'Hello' },
      rendered: { html: '<h1>Hello</h1>' },
      cacheHint: { lastModified: new Date(AT) },
    })
    expect(calls).toEqual(['get playground blog en hello html,document'])
  })

  it('keeps the ids of the blocks it was asked for, which HollwareContent.astro renders', async () => {
    const document = {
      nodes: [
        ['h2', {}, 'Plans'],
        ['pricing', { plan: 'pro' }, 'Ten'],
      ],
      frontmatter: {},
      meta: {},
    }
    const { reader, calls } = fakeReader([{ ...post('prices', 'Prices'), document }])
    const loader = hollwareLiveLoader({ ...base, reader, blocks: true })

    const entry = await loader.loadEntry({ collection: 'blog', filter: { id: 'prices' } })

    expect(calls).toEqual(['get playground blog en prices html,document blocks'])
    expect(contentNodes({ rendered: Object(entry).rendered })).toEqual([
      ['h2', {}, 'Plans'],
      ['pricing', { plan: 'pro', 'data-hw-block': 'blk_pricing' }, 'Ten'],
    ])
  })

  it('keeps no ids of blocks it was not asked for, even when the reader answers them', async () => {
    const document = {
      nodes: [
        ['h2', {}, 'Plans'],
        ['pricing', { plan: 'pro' }, 'Ten'],
      ],
      frontmatter: {},
      meta: {},
    }
    const { reader } = fakeReader([{ ...post('prices', 'Prices'), document }], { unasked: true })
    const loader = hollwareLiveLoader({ ...base, reader })

    const entry = await loader.loadEntry({ collection: 'blog', filter: { id: 'prices' } })

    expect(contentNodes({ rendered: Object(entry).rendered })).toEqual(document.nodes)
  })

  it('reads the entry in the preview of the filter, and lets nothing keep it', async () => {
    const { reader } = fakeReader(POSTS)
    const scopes: unknown[] = []
    const unread = () => Promise.reject(new Error('not read'))
    const preview: HollwarePreviewReader = {
      redeem: unread,
      getEntry: (scope, ...rest) => {
        scopes.push(scope)
        return reader.getEntry(scope.site, ...rest)
      },
      listEntries: unread,
      getTranslations: unread,
      getNavigation: unread,
      resolvePath: unread,
      getMenu: unread,
      describeSite: unread,
      search: unread,
      listRedirects: unread,
    }
    const loader = hollwareLiveLoader({ ...base, reader, preview })

    const previewed = await loader.loadEntry({
      collection: 'blog',
      filter: {
        id: 'hello',
        changeset: { session: 'hw_pvs_a.b', origin: 'https://blog.example' },
      },
    })

    expect(previewed).toEqual({
      id: 'hello',
      data: { title: 'Hello' },
      rendered: { html: '<h1>Hello</h1>' },
    })
    expect(scopes).toEqual([
      { site: 'playground', session: 'hw_pvs_a.b', origin: 'https://blog.example' },
    ])
  })

  it('hands Astro the error of Hollware, not an entry', async () => {
    const { reader } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({
      ...base,
      reader: {
        ...reader,
        getEntry: async () => {
          throw new HollwareClientError(
            400,
            'invalid_input',
            'This preview link has expired.',
            'Ask for a new preview link.',
          )
        },
      },
    })

    const result = await loader.loadEntry({ collection: 'blog', filter: { id: 'hello' } })

    expect(result).toMatchObject({
      error: {
        message: 'Hollware answered 400 (invalid_input): This preview link has expired.',
      },
    })
  })

  it('answers undefined for an entry that is not published', async () => {
    const { reader } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({ ...base, reader })

    expect(await loader.loadEntry({ collection: 'blog', filter: { id: 'draft' } })).toBeUndefined()
  })

  it('lists the entries of the locale through every page, without their HTML', async () => {
    const { reader, calls } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({ ...base, reader })

    const result = await loader.loadCollection({ collection: 'blog' })

    expect(result).toEqual({
      entries: [
        { id: 'hello', data: { title: 'Hello' }, cacheHint: { lastModified: new Date(AT) } },
        { id: 'second', data: { title: 'Second' }, cacheHint: { lastModified: new Date(AT) } },
        { id: 'third', data: { title: 'Third' }, cacheHint: { lastModified: new Date(AT) } },
      ],
    })
    expect(calls).toEqual([
      'list playground blog en undefined 100 undefined',
      'list playground blog en undefined 100 2',
    ])
  })

  it('stops at the limit and passes the tag', async () => {
    const { reader, calls } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({ ...base, reader })

    const result = await loader.loadCollection({
      collection: 'blog',
      filter: { tag: 'agents', limit: 1 },
    })

    expect(result).toMatchObject({ entries: [{ id: 'hello' }, { id: 'second' }] })
    expect(calls).toEqual(['list playground blog en agents 1 undefined'])
  })

  it('hands Astro an error when Hollware refuses, instead of throwing', async () => {
    const { reader } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({
      ...base,
      reader: {
        ...reader,
        getEntry: async () => {
          throw new HollwareClientError(401, 'unauthorized', 'The token is not valid.', null)
        },
      },
    })

    const result = await loader.loadEntry({ collection: 'blog', filter: { id: 'hello' } })

    expect(result).toMatchObject({
      error: { message: 'Hollware answered 401 (unauthorized): The token is not valid.' },
    })
  })

  it('takes its reader on each call: a binding exists only while a request runs', async () => {
    const { reader, calls } = fakeReader(POSTS)
    let available = false
    const loader = hollwareLiveLoader({
      ...base,
      reader: () => {
        if (!available) throw new Error('no binding yet')
        return reader
      },
    })
    available = true

    await loader.loadEntry({ collection: 'blog', filter: { id: 'hello' } })

    expect(calls).toEqual(['get playground blog en hello html,document'])
  })
})

describe('a nested collection', () => {
  const NESTED = [
    { ...post('billing', 'Billing'), slugPath: 'billing' },
    { ...post('refunds', 'Refunds'), parent: 'billing', slugPath: 'billing/refunds' },
  ]

  it('gives each entry the path of its slugs as id, for a [...path] route', async () => {
    const { reader } = fakeReader(NESTED)

    const listed = await createSource({ ...base, reader }).list()

    expect(listed.map((entry) => [entry.id, entry.parent])).toEqual([
      ['billing', null],
      ['billing/refunds', 'billing'],
    ])
  })

  it('reads an entry by its path, by its last slug, and answers the path it has now', async () => {
    const { reader, calls } = fakeReader(NESTED)
    const loader = hollwareLiveLoader({ ...base, reader })

    const entry = await loader.loadEntry({ collection: 'blog', filter: { id: 'old/refunds' } })

    expect(entry && 'id' in entry ? entry.id : entry).toBe('billing/refunds')
    expect(calls).toEqual(['get playground blog en refunds html,document'])
  })
})

interface DataStoreModule {
  readonly MutableDataStore: new () => {
    scopedStore(collection: string): LoadContext['store']
    get(collection: string, id: string): unknown
  }
}

function isDataStoreModule(value: unknown): value is DataStoreModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'MutableDataStore') === 'function'
  )
}

describe('loadInto', () => {
  function fakeContext(initial: string[] = []) {
    const entries = new Map<
      string,
      { data: Record<string, unknown>; html: string; digest: string }
    >()
    const gone = new Set(initial)
    const validated: Array<Record<string, unknown>> = []
    const context: LoadContext = {
      store: {
        set: ({ id, data, rendered, digest }) => {
          entries.set(id, { data, html: rendered?.html ?? '', digest: String(digest) })
          return true
        },
        keys: () => [...entries.keys(), ...gone],
        delete: (id) => {
          gone.delete(id)
        },
      },
      parseData: async ({ data }) => {
        validated.push(data)
        return { ...data, parsed: true }
      },
      generateDigest: (value) => JSON.stringify(value),
      logger: { info: () => undefined },
    }
    return { entries, gone, validated, context }
  }

  it('stores each published entry with its HTML, validated, and drops what is no longer published', async () => {
    const { reader } = fakeReader(POSTS.slice(0, 2))
    const { entries, gone, validated, context } = fakeContext(['unpublished'])

    await loadInto(createSource({ ...base, reader }), context)

    expect([...entries.keys()]).toEqual(['hello', 'second'])
    expect(entries.get('hello')).toEqual({
      data: { title: 'Hello', parsed: true },
      html: '<h1>Hello</h1>',
      digest: '{"data":{"title":"Hello","parsed":true},"html":"<h1>Hello</h1>"}',
    })
    expect(validated).toEqual([{ title: 'Hello' }, { title: 'Second' }])
    expect([...gone]).toEqual([])
  })

  it("stores an entry again in Astro's data store when only the ids of its blocks change", async () => {
    const module: unknown = await import(
      new URL('dist/content/mutable-data-store.js', import.meta.resolve('astro/package.json')).href
    )
    if (!isDataStoreModule(module)) throw new Error('astro has no MutableDataStore')
    const store = new module.MutableDataStore()
    const document = {
      nodes: [
        ['h2', {}, 'Plans'],
        ['pricing', { plan: 'pro' }, 'Ten'],
      ],
      frontmatter: {},
      meta: {},
    }
    const load = async (blocks: typeof BLOCKS) => {
      const { reader } = fakeReader([{ ...post('prices', 'Prices'), document }], { blocks })
      await loadInto(createSource({ ...base, reader, blocks: true }), {
        store: store.scopedStore('blog'),
        parseData: async ({ data }) => data,
        generateDigest: (value) => JSON.stringify(value),
        logger: { info: () => undefined },
      })
    }

    await load(BLOCKS)
    await load([
      { id: 'blk_renamed', name: 'pricing', parent: null, slot: null, path: [1], hash: 'h' },
    ])

    expect(contentNodes(Object(store.get('blog', 'prices')))).toEqual([
      ['h2', {}, 'Plans'],
      ['pricing', { plan: 'pro', 'data-hw-block': 'blk_renamed' }, 'Ten'],
    ])
  })

  it('reads over HTTP with the read token when it has a URL instead of a reader', async () => {
    const requests: Array<{ url: string; authorization: string | null }> = []
    const source = createSource({
      ...base,
      url: 'https://cms.example.com/',
      token: 'hw_read_abc',
      fetch: async (request) => {
        requests.push({ url: request.url, authorization: request.headers.get('authorization') })
        const body = request.url.includes('/v1/blog/en/hello')
          ? { outcome: 'ok', entry: POSTS[0] }
          : { outcome: 'ok', entries: [POSTS[0]], nextCursor: null }
        return new Response(JSON.stringify(body), { status: 200 })
      },
    })
    const { entries, context } = fakeContext()

    await loadInto(source, context)

    expect([...entries.keys()]).toEqual(['hello'])
    expect(requests).toEqual([
      {
        url: 'https://cms.example.com/v1/blog?locale=en&limit=100',
        authorization: 'Bearer hw_read_abc',
      },
      {
        url: 'https://cms.example.com/v1/blog/en/hello?formats=html%2Cdocument',
        authorization: 'Bearer hw_read_abc',
      },
    ])
  })
})

describe('hollwareTranslations', () => {
  it('gives the locale and slug of each entry of the group', async () => {
    const { reader, calls } = fakeReader(POSTS)

    const found = await hollwareTranslations({ ...base, reader }, 'greeting')

    expect(found).toEqual([
      { locale: 'en', slug: 'hello', path: '/blog/hello/' },
      { locale: 'es', slug: 'hola', path: '/blog/hola/' },
    ])
    expect(calls).toEqual(['translations playground blog greeting'])
  })
})

describe('hollwareNavigation', () => {
  it('reads the navigation of the collection in the locale of the loader', async () => {
    const { reader, calls } = fakeReader(POSTS)

    const navigation = await hollwareNavigation({ ...base, locale: 'es', reader })

    expect(navigation).toEqual({
      collection: 'blog',
      locale: 'es',
      groups: [
        {
          name: null,
          entries: [
            {
              slug: 'hello',
              title: 'Hello',
              description: null,
              path: '/hello/',
              order: null,
              parent: null,
              children: [],
            },
          ],
        },
      ],
    })
    expect(calls).toEqual(['navigation playground blog es'])
  })
})

describe('hollwareMenu', () => {
  it('reads a menu in the locale of the options, and undefined for one the site has not', async () => {
    const { reader, calls } = fakeReader(POSTS)

    const menu = await hollwareMenu({ site: 'playground', locale: 'es', reader }, 'main')
    const none = await hollwareMenu({ site: 'playground', locale: 'es', reader }, 'footer')

    expect([menu?.items.map((item) => item.href), none]).toEqual([['/hello/'], undefined])
    expect(calls).toEqual(['menu playground main es', 'menu playground footer es'])
  })

  it('reads the menu the preview of a ChangeSet shows', async () => {
    const { reader } = fakeReader(POSTS)
    const scopes: unknown[] = []
    const unread = () => Promise.reject(new Error('not read'))
    const preview: HollwarePreviewReader = {
      redeem: unread,
      getEntry: unread,
      listEntries: unread,
      getTranslations: unread,
      getNavigation: unread,
      resolvePath: unread,
      getMenu: (scope, ...rest) => {
        scopes.push(scope)
        return reader.getMenu(scope.site, ...rest)
      },
      describeSite: unread,
      search: unread,
      listRedirects: unread,
    }
    const published = () => {
      throw new Error('read the published menu')
    }

    const menu = await hollwareMenu(
      { site: 'playground', locale: 'en', reader: published, preview },
      'main',
      { session: 'hw_pvs_a.b', origin: 'https://blog.example' },
    )

    expect([menu?.name, scopes]).toEqual([
      'main',
      [{ site: 'playground', session: 'hw_pvs_a.b', origin: 'https://blog.example' }],
    ])
  })
})

describe('a part of an entry', () => {
  it('reads the sections and fields of the filter, so rendered.html holds them alone', async () => {
    const { reader, calls } = fakeReader(POSTS)
    const loader = hollwareLiveLoader({ ...base, reader })

    const entry = await loader.loadEntry({
      collection: 'blog',
      filter: { id: 'hello', sections: ['sec_0000000000000002'], fields: ['date'] },
    })

    expect(entry).toEqual({
      id: 'hello',
      data: {},
      rendered: { html: '<h2>sec_0000000000000002</h2>' },
      cacheHint: { lastModified: new Date(AT) },
    })
    expect(calls).toEqual([
      'get playground blog en hello html,document fields=date sections=sec_0000000000000002',
    ])
  })

  it('gives the outline of an entry by its id, and undefined when it is not published', async () => {
    const { reader, calls } = fakeReader(POSTS)

    const outline = await hollwareOutline({ ...base, reader }, 'guides/hello')
    const missing = await hollwareOutline({ ...base, reader }, 'draft')

    expect([outline, missing]).toEqual([
      [
        { id: 'sec_0000000000000001', heading: null, level: 0, anchor: null },
        {
          id: 'sec_0000000000000002',
          heading: 'Why it matters',
          level: 2,
          anchor: 'why-it-matters',
        },
      ],
      undefined,
    ])
    expect(calls).toEqual([
      'get playground blog en hello document outline',
      'get playground blog en draft document outline',
    ])
  })

  it('reads the outline of what the preview of a ChangeSet shows', async () => {
    const { reader } = fakeReader(POSTS)
    const scopes: unknown[] = []
    const unread = () => Promise.reject(new Error('not read'))
    const preview: HollwarePreviewReader = {
      redeem: unread,
      getEntry: (scope, ...rest) => {
        scopes.push(scope)
        return reader.getEntry(scope.site, ...rest)
      },
      listEntries: unread,
      getTranslations: unread,
      getNavigation: unread,
      resolvePath: unread,
      getMenu: unread,
      describeSite: unread,
      search: unread,
      listRedirects: unread,
    }

    const published = () => {
      throw new Error('read the published entry')
    }
    const outline = await hollwareOutline({ ...base, reader: published, preview }, 'hello', {
      session: 'hw_pvs_a.b',
      origin: 'https://blog.example',
    })

    expect([outline?.length, scopes]).toEqual([
      2,
      [{ site: 'playground', session: 'hw_pvs_a.b', origin: 'https://blog.example' }],
    ])
  })
})

describe('hollwareBinding', () => {
  it('gives the binding back when it reads, and names the missing one when it does not', () => {
    const { reader } = fakeReader(POSTS)

    expect(hollwareBinding(reader)).toBe(reader)
    expect(() => hollwareBinding(undefined, 'CMS')).toThrow(
      'Hollware: the Worker has no service binding CMS to the Hollware entrypoint: add it to the env of cloudflare.config.ts as bindings.worker() (to services in a wrangler.jsonc).',
    )
  })
})

describe('a version of the content', () => {
  const ALTERNATES = [{ contentVersion: '2.x', label: 'Version 2', path: '/docs/a/', url: null }]

  function versionedReader() {
    const calls: unknown[][] = []
    const { reader } = fakeReader(POSTS)
    const versioned: HollwareReader = {
      ...reader,
      async listEntries(...args) {
        calls.push(['list', ...args])
        return { outcome: 'ok', entries: [], nextCursor: null }
      },
      async getEntry(...args) {
        calls.push(['get', ...args])
        return {
          outcome: 'ok',
          entry: { ...post('hello', 'Hello'), contentVersion: '1.x' },
          alternates: ALTERNATES,
          indexing: 'noindex',
        }
      },
      async getTranslations(...args) {
        calls.push(['translations', ...args])
        return { outcome: 'ok', entries: [] }
      },
      async getNavigation(...args) {
        calls.push(['navigation', ...args])
        return {
          outcome: 'ok',
          collection: 'docs',
          contentVersion: '1.x',
          locale: 'en',
          groups: [],
        }
      },
    }
    return { reader: versioned, calls }
  }

  it('reads every part in the version of the loader, and hands a page the other versions', async () => {
    const { reader, calls } = versionedReader()
    const options = { ...base, collection: 'docs', contentVersion: '1.x', reader }
    const loader = hollwareLiveLoader(options)

    await loader.loadCollection({ collection: 'docs', filter: {} })
    const entry = await loader.loadEntry({ collection: 'docs', filter: { id: 'hello' } })
    await hollwareOutline(options, 'hello')
    await hollwareTranslations(options, 'g1')
    const navigation = await hollwareNavigation(options)

    expect(calls).toEqual([
      [
        'list',
        'playground',
        'docs',
        { contentVersion: '1.x', locale: 'en', tag: undefined, limit: 100, cursor: undefined },
      ],
      [
        'get',
        'playground',
        'docs',
        'hello',
        'en',
        { contentVersion: '1.x', formats: ['html', 'document'] },
      ],
      [
        'get',
        'playground',
        'docs',
        'hello',
        'en',
        { contentVersion: '1.x', formats: ['document'], outline: true },
      ],
      ['translations', 'playground', 'docs', 'g1', { contentVersion: '1.x' }],
      ['navigation', 'playground', 'docs', { contentVersion: '1.x', locale: 'en' }],
    ])
    expect(Object(entry).rendered.metadata).toEqual({ alternates: ALTERNATES, indexing: 'noindex' })
    expect(navigation.contentVersion).toBe('1.x')
  })

  it('passes fallback to every read of a locale, and hands a page the locale it fell back from', async () => {
    const { reader, calls } = versionedReader()
    const fallingBack: HollwareReader = {
      ...reader,
      async getEntry(...args) {
        calls.push(['get', ...args])
        return {
          outcome: 'ok',
          entry: { ...post('hello', 'Hello'), locale: 'en' },
          fallbackFor: 'es',
        }
      },
    }
    const options = {
      ...base,
      collection: 'docs',
      locale: 'es',
      fallback: false,
      reader: fallingBack,
    }
    const loader = hollwareLiveLoader(options)

    await loader.loadCollection({ collection: 'docs', filter: {} })
    const entry = await loader.loadEntry({ collection: 'docs', filter: { id: 'hello' } })
    await hollwareOutline(options, 'hello')
    await hollwareTranslations(options, 'g1')
    await hollwareNavigation(options)

    expect(calls.map((call) => call.at(-1))).toEqual([
      { fallback: false, locale: 'es', tag: undefined, limit: 100, cursor: undefined },
      { fallback: false, formats: ['html', 'document'] },
      { fallback: false, formats: ['document'], outline: true },
      {},
      { fallback: false, locale: 'es' },
    ])
    expect(Object(entry).rendered.metadata).toEqual({ fallbackFor: 'es' })
  })
})
