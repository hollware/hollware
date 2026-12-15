import { createClient, type HollwareReader } from '@hollware/client'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../../../tests/fixtures/content.ts'
import {
  agentWith,
  changesetPreviewOf,
  createDraft,
  migrate,
  publishNew,
  seedOwnerToken,
  SITE_KEY,
} from './support.ts'
import { createPlaygroundHarness, HOLLWARE_URL, HOLLWARE_WORKER, SITE_WORKER } from './workers.ts'

interface Sites {
  idFromName(name: string): unknown
  get(id: unknown): {
    run(
      site: string,
      statements: { query: string; params: unknown[] }[],
    ): Promise<{ rows: unknown[][] }[]>
  }
}

const server = createPlaygroundHarness()
let token = ''

const corpus = (locale: 'en' | 'es', slug: string) => ({
  locale,
  slug,
  markdown: contentFixture(`blog/${locale}/${slug}.md`),
})

async function viaHttp(request: Request): Promise<Response> {
  const answer = await server.fetch(request.url, {
    method: request.method,
    headers: Object.fromEntries(request.headers),
  })
  return new Response(answer.status === 304 ? null : await answer.text(), {
    status: answer.status,
    headers: Object.fromEntries(answer.headers),
  })
}

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  token = await seedOwnerToken(server)
  const agent = agentWith(server, token)
  await publishNew(agent, corpus('en', 'edge-caching-basics'))
  await publishNew(agent, corpus('es', 'cache-en-el-borde'))
  await createDraft(agent, corpus('en', 'markdown-as-source-of-truth'))
})

afterAll(async () => {
  await server.close()
})

async function readers(): Promise<[string, HollwareReader][]> {
  const { HOLLWARE } = await server.getWorker<{ HOLLWARE: HollwareReader }>(SITE_WORKER).getEnv()
  return [
    ['a service binding', createClient({ binding: HOLLWARE })],
    ['HTTP', createClient({ url: HOLLWARE_URL, token, fetch: viaHttp })],
  ]
}

describe('@hollware/client', () => {
  it('reads the same published content over a binding and over HTTP', async () => {
    for (const [transport, client] of await readers()) {
      const entry = await client.getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en', {
        formats: ['html'],
      })
      const draft = await client.getEntry(SITE_KEY, 'blog', 'markdown-as-source-of-truth', 'en')
      const listed = await client.listEntries(SITE_KEY, 'blog', { locale: 'en' })
      const group = await client.getTranslations(SITE_KEY, 'blog', 'edge-caching')
      const site = await client.describeSite(SITE_KEY)
      const found = await client.search(SITE_KEY, 'cache borde', { locale: 'es' })
      const unpublished = await client.search(SITE_KEY, 'source truth')
      const meaning = await client.search(SITE_KEY, 'cache borde', { mode: 'semantic' })
      const related = await client.getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en', {
        related: true,
      })
      let unknownMode = 'answered'
      try {
        await client.search(SITE_KEY, 'cache', JSON.parse('{"mode":"vibes"}'))
      } catch (error) {
        unknownMode = error instanceof Error ? error.message : String(error)
      }

      expect(
        [
          entry.outcome,
          entry.entry?.slug,
          entry.entry?.html?.startsWith('<h1'),
          draft.outcome,
          listed.entries?.map(({ slug }) => slug),
          group.entries?.map(({ locale }) => locale).sort(),
          site.site.key,
          found.results.map(({ entry: { slug } }) => slug),
          found.results[0]?.snippet.includes('['),
          unpublished.results,
          meaning.mode,
          meaning.results.map(({ entry: { slug } }) => slug),
          related.related,
          unknownMode.includes('mode'),
        ],
        transport,
      ).toEqual([
        'ok',
        'edge-caching-basics',
        true,
        'not_found',
        ['edge-caching-basics'],
        ['en', 'es'],
        'playground',
        ['cache-en-el-borde'],
        true,
        [],
        'fulltext',
        ['cache-en-el-borde'],
        [],
        true,
      ])
    }
  })
})

const HOW_IT_WORKS =
  '## How it works\n\n1. The writer saves a draft.\n2. The contracts check it and return a verdict.\n3. A publish makes the page public.\n\n```ts\nconst verdict = await validate(markdown)\n```\n\n![A diagram of the flow](/images/edge-caching-basics.png)\n'

async function codeOf(read: () => Promise<unknown>): Promise<unknown> {
  try {
    await read()
    return 'answered'
  } catch (error) {
    return Reflect.get(Object(error), 'code')
  }
}

describe('a read of parts of an entry', () => {
  it('gives the outline, one section and some fields the same over a binding and over HTTP', async () => {
    for (const [transport, client] of await readers()) {
      const read = (options: Parameters<HollwareReader['getEntry']>[4]) =>
        client.getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en', options)
      const outline = await read({ outline: true })
      const ids = outline.entry?.sections?.map(({ id }) => id) ?? []
      const section = await read({ sections: [ids[3] ?? ''], formats: ['markdown', 'document'] })
      const fields = await read({ fields: ['title'], formats: ['markdown'] })

      expect(
        [
          outline.entry?.sections?.map(({ heading, level, anchor }) => [heading, level, anchor]),
          outline.entry?.markdown,
          outline.release,
          outline.entry?.schemaVersion?.length,
          section.entry?.markdown,
          section.entry?.document?.nodes.map((node) => (Array.isArray(node) ? node[0] : node)),
          fields.entry?.frontmatter,
          fields.entry?.markdown?.startsWith('\n# Edge caching basics\n'),
          fields.entry?.fieldHashes,
          await codeOf(() => read({ sections: ['sec_00000000000000ff'] })),
        ],
        transport,
      ).toEqual([
        [
          [null, 0, null],
          ['Edge caching basics', 1, 'edge-caching-basics'],
          ['Why it matters', 2, 'why-it-matters'],
          ['How it works', 2, 'how-it-works'],
        ],
        undefined,
        null,
        64,
        HOW_IT_WORKS,
        ['h2', 'ol', 'pre', 'p'],
        { title: 'Edge caching basics' },
        true,
        undefined,
        'unknown_section',
      ])
    }
  })

  it('reads a section of what a preview shows over HTTP, and no release', async () => {
    const agent = agentWith(server, token)
    const markdown = contentFixture('blog/en/edge-caching-basics.md').replace(
      '## How it works',
      '## How it works in the preview',
    )
    const { url } = await changesetPreviewOf(agent, {
      slug: 'edge-caching-basics',
      markdown,
      path: '/en/blog/edge-caching-basics/',
    })
    const redeemed = await server.fetch(`${HOLLWARE_URL}/v1/preview/redeem`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ticket: url.searchParams.get('hollware-preview'),
        origin: url.origin,
      }),
    })
    const { session } = Object(await redeemed.json())
    const preview = { 'hollware-preview-session': session, 'hollware-preview-origin': url.origin }
    const read = async (query: string) =>
      Object(
        await (
          await server.fetch(`${HOLLWARE_URL}/v1/blog/en/edge-caching-basics?${query}`, {
            headers: { authorization: `Bearer ${token}`, ...preview },
          })
        ).json(),
      )
    const outline = await read('outline=true')
    const ids: string[] = outline.entry.sections.map(({ id }: { id: string }) => id)
    const section = await read(`sections=${ids[3]}&formats=markdown`)

    expect([
      outline.entry.sections[3].heading,
      'release' in outline,
      section.entry.markdown,
    ]).toEqual([
      'How it works in the preview',
      false,
      HOW_IT_WORKS.replace('## How it works', '## How it works in the preview'),
    ])
  })
})

describe('the read API', () => {
  const get = (path: string, headers: Record<string, string> = {}) =>
    server.fetch(`${HOLLWARE_URL}${path}`, {
      headers: { authorization: `Bearer ${token}`, ...headers },
    })

  it('says how long the read took on the server', async () => {
    const answer = await get('/v1/blog/en/edge-caching-basics')

    expect(answer.headers.get('server-timing')).toMatch(/^read;dur=\d+$/)
  })

  it('answers 304 to its own ETag, and 200 to another', async () => {
    const first = await get('/v1/blog/en/edge-caching-basics')
    const etag = first.headers.get('etag') ?? ''
    const again = await get('/v1/blog/en/edge-caching-basics', { 'if-none-match': etag })
    const other = await get('/v1/blog/en/edge-caching-basics', { 'if-none-match': 'W/"other"' })

    expect([first.status, etag.startsWith('W/"'), again.status, other.status]).toEqual([
      200,
      true,
      304,
      200,
    ])
  })

  it('answers what the caller got wrong with its code and status, never as a failure of its own', async () => {
    const statuses: [string, number, unknown][] = []
    for (const path of [
      '/v1/nope',
      '/v1/blog?limit=0',
      '/v1/blog/xx/edge-caching-basics',
      '/v1/search?q=cache&mode=vibes',
      '/v1/blog/en/edge-caching-basics?sections=sec_00000000000000ff',
    ]) {
      const response = await get(path)
      const body: unknown = await response.json()
      statuses.push([
        path,
        response.status,
        typeof body === 'object' && body !== null && 'code' in body ? body.code : null,
      ])
    }

    expect(statuses).toEqual([
      ['/v1/nope', 404, 'unknown_collection'],
      ['/v1/blog?limit=0', 400, 'invalid_input'],
      ['/v1/blog/xx/edge-caching-basics', 404, 'unknown_locale'],
      ['/v1/search?q=cache&mode=vibes', 400, 'invalid_input'],
      ['/v1/blog/en/edge-caching-basics?sections=sec_00000000000000ff', 404, 'unknown_section'],
    ])
  })

  it('answers 503 unavailable to a read of the outline of a revision not sectioned yet', async () => {
    const { SITES } = await server.getWorker<{ SITES: Sites }>(HOLLWARE_WORKER).getEnv()
    const store = SITES.get(SITES.idFromName(SITE_KEY))
    const revisions = `SELECT r.id FROM revisions AS r JOIN entries AS e ON e.id = r.entry_id
      WHERE e.slug = 'cache-en-el-borde'`
    const [kept] = await store.run(SITE_KEY, [
      { query: `SELECT schema_version FROM revisions WHERE id IN (${revisions})`, params: [] },
    ])
    await store.run(SITE_KEY, [
      {
        query: `UPDATE revisions SET schema_version = NULL WHERE id IN (${revisions})`,
        params: [],
      },
    ])
    const answer = await get('/v1/blog/es/cache-en-el-borde?outline=true')
    await store.run(SITE_KEY, [
      {
        query: `UPDATE revisions SET schema_version = ?1 WHERE id IN (${revisions})`,
        params: [kept?.rows[0]?.[0] ?? null],
      },
    ])

    expect([answer.status, Object(await answer.json()).code]).toEqual([503, 'unavailable'])
  })

  it('refuses a request without a token, and one that writes', async () => {
    const anonymous = await server.fetch(`${HOLLWARE_URL}/v1/site`)
    const write = await server.fetch(`${HOLLWARE_URL}/v1/blog`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })

    expect([anonymous.status, write.status]).toEqual([401, 405])
  })

  it('describes its ten routes in OpenAPI 3.1', async () => {
    const document: unknown = await (await get('/v1/openapi.json')).json()

    expect(document).toMatchObject({ openapi: '3.1.0' })
    expect(
      typeof document === 'object' && document !== null && 'paths' in document
        ? Object.keys(Object(document.paths))
        : [],
    ).toEqual([
      '/v1/site',
      '/v1/site/menus/{name}',
      '/v1/preview/redeem',
      '/v1/redirects',
      '/v1/resolve',
      '/v1/search',
      '/v1/{collection}',
      '/v1/{collection}/navigation',
      '/v1/{collection}/translations/{group}',
      '/v1/{collection}/{locale}/{slug}',
    ])
  })
})

describe('what the site publishes, by its indexed fields', () => {
  const where = (tags: string) => ({ tags: { contains: tags } })
  const slugsOf = (page: { readonly entries?: readonly { readonly slug: string }[] }) =>
    page.entries?.map(({ slug }) => slug)

  it('answers unavailable until the cron fills the index, then filters and orders it the same over a binding and over HTTP', async () => {
    const binding = (await readers())[0]?.[1]
    if (binding === undefined) throw new Error('no reader over a binding')
    const before = await codeOf(() =>
      binding.listEntries(SITE_KEY, 'blog', { where: where('cms') }),
    )
    const http = await server.fetch(
      `${HOLLWARE_URL}/v1/blog?where=${encodeURIComponent(JSON.stringify(where('cms')))}`,
      { headers: { authorization: `Bearer ${token}` } },
    )
    await server
      .getWorker(HOLLWARE_WORKER)
      .scheduled({ cron: '* * * * *', scheduledTime: new Date() })
    const deadline = Date.now() + 10_000
    while (
      (await codeOf(() => binding.listEntries(SITE_KEY, 'blog', { where: where('cms') }))) !==
        'answered' &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await publishNew(agentWith(server, token), corpus('en', 'agents-write-with-contracts'))

    expect([before, http.status, Object(await http.json()).code]).toEqual([
      'unavailable',
      503,
      'unavailable',
    ])
    for (const [transport, client] of await readers()) {
      const tagged = await client.listEntries(SITE_KEY, 'blog', { where: where('cms') })
      const agents = await client.listEntries(SITE_KEY, 'blog', {
        where: { ...where('cms'), date: { gt: '2026-09-01' } },
      })
      const oldest = await client.listEntries(SITE_KEY, 'blog', {
        locale: 'en',
        orderBy: { field: 'date', direction: 'asc' },
        limit: 1,
      })
      const next = await client.listEntries(SITE_KEY, 'blog', {
        locale: 'en',
        orderBy: { field: 'date', direction: 'asc' },
        limit: 1,
        cursor: oldest.nextCursor ?? '',
      })

      expect(
        [
          [...(slugsOf(tagged) ?? [])].sort(),
          slugsOf(agents),
          slugsOf(oldest),
          slugsOf(next),
          next.nextCursor,
          await codeOf(() =>
            client.listEntries(SITE_KEY, 'blog', { where: { title: { eq: 'x' } } }),
          ),
          await codeOf(() =>
            client.listEntries(SITE_KEY, 'blog', { where: { date: { contains: 'x' } } }),
          ),
        ],
        transport,
      ).toEqual([
        ['agents-write-with-contracts', 'cache-en-el-borde', 'edge-caching-basics'],
        ['agents-write-with-contracts'],
        ['edge-caching-basics'],
        ['agents-write-with-contracts'],
        null,
        'invalid_input',
        'invalid_input',
      ])
    }
  })

  it('refuses over HTTP a where that is no JSON and a direction that is neither asc nor desc', async () => {
    const statusOf = async (query: string) => {
      const response = await server.fetch(`${HOLLWARE_URL}/v1/blog?${query}`, {
        headers: { authorization: `Bearer ${token}` },
      })
      const body: unknown = await response.json()
      return [response.status, Object(body).message]
    }

    expect([
      await statusOf('where=%7Bnot-json'),
      await statusOf('orderBy=date&direction=up'),
    ]).toEqual([
      [400, 'where is not JSON.'],
      [400, 'The direction up is not asc or desc.'],
    ])
  })
})
