import { describe, expect, it } from 'vite-plus/test'

import {
  changesetPreviewResponse,
  createHollware,
  createPreviewClient,
  isPreviewRefusal,
  hollwarePreviewBinding,
  previewHeaders,
  type HollwarePreviewReader,
  type HollwareReader,
} from '../src/index.ts'

const TICKET = `hw_pvt_${'a'.repeat(52)}`
const SESSION = 'hw_pvs_AAAA.BBBB'
const SITE = 'https://example.com'
const ENTRY = {
  id: 'ent_1',
  collection: 'blog',
  locale: 'en',
  slug: 'a',
  parent: null,
  slugPath: 'a',
  translationGroup: null,
  frontmatter: {},
  tags: [],
  publishedAt: null,
  updatedAt: '2026-12-12T00:00:00.000Z',
}

function refusal(): Error {
  return Object.assign(new Error('This preview is not valid.'), { code: 'invalid_preview' })
}

function fakes(redeem: () => Promise<unknown> = async () => ({})) {
  const calls: unknown[][] = []
  const answer =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      if (name.endsWith('listEntries')) return { outcome: 'ok', entries: [], nextCursor: null }
      return { outcome: 'ok', entry: ENTRY }
    }
  const unused = async () => {
    throw new Error('not read in this test')
  }
  const reader = {
    getEntry: answer('published.getEntry'),
    listEntries: answer('published.listEntries'),
    getTranslations: unused,
    getNavigation: unused,
    resolvePath: unused,
    getMenu: unused,
    describeSite: unused,
    search: unused,
    listRedirects: unused,
  }
  const preview = {
    redeem: async (...args: unknown[]) => {
      calls.push(['redeem', ...args])
      return redeem()
    },
    getEntry: answer('getEntry'),
    listEntries: answer('listEntries'),
    getTranslations: unused,
    getNavigation: unused,
    resolvePath: unused,
    getMenu: answer('getMenu'),
    describeSite: unused,
    search: unused,
    listRedirects: unused,
  }
  return {
    calls,
    reader: typed<HollwareReader>(reader),
    preview: typed<HollwarePreviewReader>(preview),
  }
}

function isFake<T>(value: object): value is object & T {
  return Object.keys(value).length > 0
}

function typed<T>(value: object): T {
  if (!isFake<T>(value)) throw new Error('an empty fake')
  return value
}

const visitor = (url: string, cookie?: string) =>
  new Request(url, cookie === undefined ? {} : { headers: { cookie } })

describe('forRequest', () => {
  it('reads the candidate for a visitor whose cookie holds a session, and the published site for any other', async () => {
    const { calls, reader, preview } = fakes()
    const hollware = createHollware({ site: 's', reader, preview: () => preview })

    await hollware
      .forRequest(visitor(`${SITE}/blog/a`, `x=1; __Host-hollware-changeset=${SESSION}`))
      .listEntries('blog', { locale: 'en' })
    await hollware.forRequest(visitor(`${SITE}/blog/a`)).listEntries('blog')
    await hollware
      .forRequest(visitor(`${SITE}/blog/a`, `hollware-changeset=${SESSION}`))
      .listEntries('blog')
    await hollware
      .forRequest(visitor('http://localhost:5173/', `hollware-changeset=${SESSION}`))
      .listEntries('blog')
    await createHollware({ site: 's', reader })
      .forRequest(visitor(`${SITE}/`, `__Host-hollware-changeset=${SESSION}`))
      .listEntries('blog')

    expect(calls).toEqual([
      ['listEntries', { site: 's', session: SESSION, origin: SITE }, 'blog', { locale: 'en' }],
      ['published.listEntries', 's', 'blog', {}],
      ['published.listEntries', 's', 'blog', {}],
      ['listEntries', { site: 's', session: SESSION, origin: 'http://localhost:5173' }, 'blog', {}],
      ['published.listEntries', 's', 'blog', {}],
    ])
  })

  it('marks each entry it reads in a candidate as a preview, which nothing may keep', async () => {
    const { reader, preview } = fakes()
    const hollware = createHollware({ site: 's', reader, preview })

    const previewed = await hollware
      .forRequest(visitor(`${SITE}/`, `__Host-hollware-changeset=${SESSION}`))
      .getEntry('blog', 'en', 'a')
    const published = await hollware.forRequest(visitor(`${SITE}/`)).getEntry('blog', 'en', 'a')

    expect([previewed?.preview, published?.preview]).toEqual([true, false])
  })

  it('reads the menu of the candidate for a visitor whose cookie holds a session', async () => {
    const { calls, reader, preview } = fakes()
    const hollware = createHollware({ site: 's', reader, preview })

    await hollware
      .forRequest(visitor(`${SITE}/`, `__Host-hollware-changeset=${SESSION}`))
      .getMenu('main', { locale: 'en' })

    expect(calls).toEqual([
      ['getMenu', { site: 's', session: SESSION, origin: SITE }, 'main', { locale: 'en' }],
    ])
  })

  it('ignores a cookie that holds no session', async () => {
    const { calls, reader, preview } = fakes()
    const hollware = createHollware({ site: 's', reader, preview })

    await hollware
      .forRequest(visitor(`${SITE}/`, '__Host-hollware-changeset=nonsense'))
      .listEntries('blog')

    expect(calls).toEqual([['published.listEntries', 's', 'blog', {}]])
  })
})

describe('changesetPreviewResponse', () => {
  it('answers the GET of a link with a page that posts it back, and redeems nothing', async () => {
    const { calls, preview } = fakes()

    const answer = await changesetPreviewResponse(
      new Request(`${SITE}/blog/a?hollware-preview=${TICKET}`),
      { site: 's', preview },
    )

    expect(answer?.status).toBe(200)
    expect(Object.fromEntries(answer?.headers ?? [])).toMatchObject({
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex',
    })
    expect(await answer?.text()).toContain('<form method="post">')
    expect(calls).toEqual([])
  })

  it('leaves alone a request with no ticket, or with a value not shaped like one', async () => {
    const { preview } = fakes()

    const answers = await Promise.all(
      [`${SITE}/blog/a`, `${SITE}/blog/a?hollware-preview=hw_pvt_short`].map((url) =>
        changesetPreviewResponse(new Request(url), { site: 's', preview }),
      ),
    )

    expect(answers).toEqual([null, null])
  })

  it('exchanges the ticket of a POST from the same origin for the session, with a 303 to the page without it, at a URL no cache holds', async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
    const { calls, preview } = fakes(async () => ({ session: SESSION, expiresAt, changeset: 'c' }))

    const answer = await changesetPreviewResponse(
      new Request(`${SITE}/blog/a?x=1&hollware-preview=${TICKET}&y=2`, {
        method: 'POST',
        headers: { origin: SITE },
      }),
      { site: 's', preview },
    )

    const again = await changesetPreviewResponse(
      new Request(`${SITE}/blog/a?hollware-preview=${TICKET}`, {
        method: 'POST',
        headers: { origin: SITE },
      }),
      { site: 's', preview },
    )

    expect(calls).toEqual([
      ['redeem', 's', TICKET, SITE],
      ['redeem', 's', TICKET, SITE],
    ])
    expect(answer?.status).toBe(303)
    expect(answer?.headers.get('location')).toMatch(
      /^\/blog\/a\?x=1&y=2&hollware-view=[A-Za-z0-9_-]{12}$/,
    )
    expect(again?.headers.get('location')).toMatch(/^\/blog\/a\?hollware-view=[A-Za-z0-9_-]{12}$/)
    expect(again?.headers.get('location')?.slice(-12)).not.toBe(
      answer?.headers.get('location')?.slice(-12),
    )
    expect(answer?.headers.get('cache-control')).toBe('private, no-store')
    expect(answer?.headers.get('set-cookie')).toMatch(
      /^__Host-hollware-changeset=hw_pvs_AAAA\.BBBB; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=(?:35\d\d|3600)$/,
    )
  })

  it('keeps the cookie of http://localhost without __Host- and Secure, which the browser would refuse', async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
    const { preview } = fakes(async () => ({ session: SESSION, expiresAt, changeset: 'c' }))

    const answer = await changesetPreviewResponse(
      new Request(`http://localhost:5173/?hollware-preview=${TICKET}`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5173' },
      }),
      { site: 's', preview },
    )

    expect(answer?.headers.get('set-cookie')).toMatch(
      /^hollware-changeset=hw_pvs_AAAA\.BBBB; Path=\/; HttpOnly; SameSite=Lax; Max-Age=(?:35\d\d|3600)$/,
    )
  })

  it('leaves alone any other method that carries a ticket', async () => {
    const { calls, preview } = fakes()

    const answer = await changesetPreviewResponse(
      new Request(`${SITE}/?hollware-preview=${TICKET}`, {
        method: 'PUT',
        headers: { origin: SITE },
      }),
      { site: 's', preview },
    )

    expect([answer, calls]).toEqual([null, []])
  })

  it('refuses a POST from another origin before it reaches Hollware', async () => {
    const { calls, preview } = fakes()

    const answer = await changesetPreviewResponse(
      new Request(`${SITE}/?hollware-preview=${TICKET}`, {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      }),
      { site: 's', preview },
    )

    expect(answer?.status).toBe(403)
    expect(calls).toEqual([])
  })

  it('answers a ticket Hollware refuses with a 403 that ends the preview, and lets any other error through', async () => {
    const post = () =>
      new Request(`${SITE}/?hollware-preview=${TICKET}`, {
        method: 'POST',
        headers: { origin: SITE },
      })
    const refused = fakes(async () => {
      throw refusal()
    })
    const broken = fakes(async () => {
      throw new Error('the binding is down')
    })

    const answer = await changesetPreviewResponse(post(), { site: 's', preview: refused.preview })

    expect(answer?.status).toBe(403)
    expect(answer?.headers.get('set-cookie')).toBe(
      '__Host-hollware-changeset=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    )
    await expect(
      changesetPreviewResponse(post(), { site: 's', preview: broken.preview }),
    ).rejects.toThrow('the binding is down')
  })
})

describe('a preview opened in the frame of the admin', () => {
  const FRAMED = `${SITE}/blog/a?hollware-embed=1&hollware-session=${SESSION}`

  it('redeems a POST with no origin, sets no cookie, and carries the session in the URL of the 303', async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
    const { calls, preview } = fakes(async () => ({ session: SESSION, expiresAt, entry: 'ent_1' }))

    const answer = await changesetPreviewResponse(
      new Request(`${SITE}/blog/a?hollware-preview=${TICKET}&hollware-embed=1`, {
        method: 'POST',
        headers: { origin: 'null' },
      }),
      { site: 's', preview },
    )

    expect(calls).toEqual([['redeem', 's', TICKET, SITE]])
    expect([answer?.status, answer?.headers.get('location')]).toEqual([
      303,
      `/blog/a?hollware-embed=1&hollware-session=${SESSION}`,
    ])
    expect(answer?.headers.get('set-cookie')).toBeNull()
    expect(answer?.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('reads the session of the URL only with hollware-embed=1, before any cookie', async () => {
    const { calls, reader, preview } = fakes()
    const hollware = createHollware({ site: 's', reader, preview: () => preview })

    await hollware
      .forRequest(visitor(FRAMED, '__Host-hollware-changeset=hw_pvs_CCCC.DDDD'))
      .listEntries('blog')
    await hollware
      .forRequest(visitor(`${SITE}/blog/a?hollware-session=${SESSION}`))
      .listEntries('blog')

    expect(calls).toEqual([
      ['listEntries', { site: 's', session: SESSION, origin: SITE }, 'blog', {}],
      ['published.listEntries', 's', 'blog', {}],
    ])
  })

  it('answers a page that leaks no referrer', () => {
    expect([...previewHeaders(visitor(FRAMED))]).toEqual([
      ['cache-control', 'private, no-store'],
      ['referrer-policy', 'no-referrer'],
    ])
  })
})

describe('the headers of a page in the preview of a ChangeSet', () => {
  it('are private and no-store, and clear the cookie once Hollware refuses the session', () => {
    const request = visitor(`${SITE}/`, `__Host-hollware-changeset=${SESSION}`)

    const shown = previewHeaders(request)
    const ended = previewHeaders(request, refusal())

    expect([...shown]).toEqual([['cache-control', 'private, no-store']])
    expect(ended.get('set-cookie')).toBe(
      '__Host-hollware-changeset=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    )
  })

  it('come from a binding that has redeem, and a binding without it says what to add', () => {
    const { preview } = fakes()

    expect(hollwarePreviewBinding(preview)).toBe(preview)
    expect(() => hollwarePreviewBinding({ getEntry: () => null })).toThrow(
      'Hollware: the Worker has no service binding HOLLWARE_PREVIEW to the HollwarePreview entrypoint: add it to the env of cloudflare.config.ts as bindings.worker() (to services in a wrangler.jsonc).',
    )
  })
})

describe('createPreviewClient', () => {
  function over(answers: Response[]) {
    const sent: Array<{
      method: string
      url: string
      headers: Record<string, string>
      body: string
    }> = []
    const client = createPreviewClient({
      url: 'https://cms.example/',
      token: 'hw_read_1',
      fetch: async (request) => {
        sent.push({
          method: request.method,
          url: request.url,
          headers: Object.fromEntries(request.headers),
          body: await request.text(),
        })
        return answers.shift() ?? Response.json({}, { status: 500 })
      },
    })
    return { client, sent }
  }

  it('redeems a ticket with a POST to the read API, and reads with the session and its origin in headers', async () => {
    const expiresAt = '2026-12-12T13:00:00.000Z'
    const { client, sent } = over([
      Response.json({ session: SESSION, expiresAt, changeset: null, entry: 'ent_1' }),
      Response.json({ outcome: 'ok', entry: ENTRY }),
    ])

    const opened = await client.redeem('s', TICKET, SITE)
    await client.getEntry({ site: 's', session: SESSION, origin: SITE }, 'blog', 'a', 'en')

    expect(opened).toEqual({ session: SESSION, expiresAt, changeset: null, entry: 'ent_1' })
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://cms.example/v1/preview/redeem',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer hw_read_1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ticket: TICKET, origin: SITE }),
      },
      {
        method: 'GET',
        url: 'https://cms.example/v1/blog/en/a',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer hw_read_1',
          'hollware-preview-origin': SITE,
          'hollware-preview-session': SESSION,
        },
        body: '',
      },
    ])
  })

  it('throws a refusal of Hollware as one that ends the preview', async () => {
    const refused = () =>
      Response.json(
        { code: 'invalid_preview', message: 'This preview is not valid.', fix: 'Ask again.' },
        { status: 400 },
      )
    const { client } = over([refused(), refused(), refused()])

    const redeeming = await client.redeem('s', TICKET, SITE).catch((error: unknown) => error)
    const reading = await client
      .listEntries({ site: 's', session: SESSION, origin: SITE }, 'blog')
      .catch((error: unknown) => error)

    const menu = await client
      .getMenu({ site: 's', session: SESSION, origin: SITE }, 'main')
      .catch((error: unknown) => error)

    expect([redeeming, reading, menu].map(isPreviewRefusal)).toEqual([true, true, true])
  })
})
