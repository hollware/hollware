import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { HollwareClientError } from '@hollware/client'
import { createEvent, type H3Event } from 'h3'
import { describe, expect, it, vi } from 'vite-plus/test'

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({
    hollware: { site: 'blog', binding: 'HOLLWARE', previewBinding: 'NONE', url: '', token: '' },
  }),
}))

const { entryOptionsOf, entryQuery } = await import('../src/runtime/entry-options.ts')
const { answer } = await import('../src/runtime/server/answer.ts')
const entryRoute = (await import('../src/runtime/server/routes/entry.ts')).default
const pageRoute = (await import('../src/runtime/server/routes/page.ts')).default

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

const BLOCKS = [{ id: 'blk_1', name: 'pricing', parent: null, slot: null, path: [0], hash: 'h' }]

const ENTRY = {
  id: 'ent_1',
  collection: 'blog',
  locale: 'en',
  slug: 'hello',
  parent: null,
  slugPath: 'hello',
  path: '/en/blog/hello/',
  translationGroup: null,
  frontmatter: { title: 'Hello' },
  tags: [],
  publishedAt: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
  verdict: { ok: true },
  schemaVersion: 'v1',
}

class Binding {
  readonly calls: unknown[][] = []

  getEntry(...args: unknown[]) {
    this.calls.push(['get', ...args])
    const options = Object(args[4])
    if (options.sections?.includes('sec_00000000000000ff')) {
      return Promise.reject(Object.assign(new Error('no section'), { code: 'unknown_section' }))
    }
    return Promise.resolve({
      outcome: 'ok',
      release: 'rel_1',
      ...(options.blocks === true ? { blocks: BLOCKS } : {}),
      entry: {
        ...ENTRY,
        ...(options.outline === true
          ? { sections: SECTIONS }
          : { document: { nodes: [['h2', {}, 'Why it matters']], frontmatter: {}, meta: {} } }),
      },
    })
  }

  resolvePath(_site: string, path: string) {
    this.calls.push(['resolve', path])
    return Promise.resolve({ outcome: 'ok', collection: 'blog', locale: 'en', slug: 'hello', path })
  }
}

function eventAt(url: string, binding: Binding, params: Record<string, string> = {}): H3Event {
  const request = new IncomingMessage(new Socket())
  request.url = url
  request.method = 'GET'
  const event = createEvent(request, new ServerResponse(request))
  event.context['cloudflare'] = { env: { HOLLWARE: binding } }
  event.context.params = params
  return event
}

const PARAMS = { collection: 'blog', locale: 'en', slug: 'hello' }

describe('the options of a read of part of an entry', () => {
  it('go from a page to its route in the query, and back', () => {
    const options = {
      fields: ['title', 'date'],
      sections: ['sec_1', 'sec_2'],
      outline: true,
      blocks: true,
      fallback: false,
    }

    expect(entryQuery(options)).toEqual({
      fields: 'title,date',
      sections: 'sec_1,sec_2',
      outline: 'true',
      blocks: 'true',
      fallback: 'false',
    })
    expect(entryOptionsOf(entryQuery(options))).toEqual(options)
    expect(entryQuery({})).toEqual({})
    expect(
      entryOptionsOf({
        outline: 'yes',
        blocks: 'yes',
        sections: ['a'],
        fields: 'a,,b',
        fallback: 'no',
      }),
    ).toEqual({
      fields: ['a', 'b'],
    })
    expect(entryOptionsOf({ fallback: 'true' })).toEqual({ fallback: true })
  })
})

describe('the entry route', () => {
  it('reads the sections asked for, and answers the entry for a page with its release', async () => {
    const binding = new Binding()
    const read = await entryRoute(
      eventAt('/_hollware/entry/blog/en/hello?sections=sec_0000000000000002', binding, PARAMS),
    )

    expect(binding.calls).toEqual([
      [
        'get',
        'blog',
        'blog',
        'hello',
        'en',
        { formats: ['document'], sections: ['sec_0000000000000002'] },
      ],
    ])
    expect(read).toEqual({
      outcome: 'ok',
      entry: {
        id: 'ent_1',
        collection: 'blog',
        locale: 'en',
        slug: 'hello',
        parent: null,
        slugPath: 'hello',
        path: '/en/blog/hello/',
        translationGroup: null,
        frontmatter: { title: 'Hello' },
        tags: [],
        publishedAt: null,
        updatedAt: '2026-12-01T00:00:00.000Z',
        document: { nodes: [['h2', {}, 'Why it matters']], frontmatter: {}, meta: {} },
      },
      release: 'rel_1',
      schemaVersion: 'v1',
    })
  })

  it('answers the outline: the id, heading and level of each section', async () => {
    const read = await entryRoute(
      eventAt('/_hollware/entry/blog/en/hello?outline=true', new Binding(), PARAMS),
    )

    expect(Object(read).sections).toEqual([
      { id: 'sec_0000000000000001', heading: null, level: 0, anchor: null },
      { id: 'sec_0000000000000002', heading: 'Why it matters', level: 2, anchor: 'why-it-matters' },
    ])
  })

  it('answers the blocks of the entry with their ids when asked for them', async () => {
    const binding = new Binding()
    const read = await entryRoute(
      eventAt('/_hollware/entry/blog/en/hello?blocks=true', binding, PARAMS),
    )

    expect(binding.calls).toEqual([
      ['get', 'blog', 'blog', 'hello', 'en', { formats: ['document'], blocks: true }],
    ])
    expect(Object(read).blocks).toEqual(BLOCKS)
  })

  it('answers 404 to a section the entry has not, over the binding as over HTTP', async () => {
    const statusOf = (read: () => Promise<unknown>) =>
      read().then(
        () => 'answered',
        (error: unknown) => [Object(error).statusCode, Object(error).statusMessage],
      )
    const event = eventAt('/', new Binding())

    expect(
      await Promise.all([
        statusOf(() =>
          entryRoute(
            eventAt(
              '/_hollware/entry/blog/en/hello?sections=sec_00000000000000ff',
              new Binding(),
              PARAMS,
            ),
          ),
        ),
        statusOf(() =>
          answer(event, () =>
            Promise.reject(new HollwareClientError(404, 'unknown_section', 'no section', null)),
          ),
        ),
      ]),
    ).toEqual([
      [404, 'No such section in Hollware'],
      [404, 'No such section in Hollware'],
    ])
  })
})

describe('the page route', () => {
  it('reads the entry of a path with the options, and answers its sections and ancestors', async () => {
    const binding = new Binding()
    const read = await pageRoute(
      eventAt('/_hollware/page?path=/en/blog/hello/&outline=true&fields=title', binding),
    )

    expect(binding.calls).toEqual([
      ['resolve', '/en/blog/hello/'],
      [
        'get',
        'blog',
        'blog',
        'hello',
        'en',
        { formats: ['document'], fields: ['title'], outline: true },
      ],
    ])
    expect([Object(read).outcome, Object(read).sections?.length, Object(read).ancestors]).toEqual([
      'ok',
      2,
      [],
    ])
  })
})
