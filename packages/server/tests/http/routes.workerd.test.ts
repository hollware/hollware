import { generatePersonalToken } from '@hollware/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:workers'

import { boot, brokenDb, captureLogs, restoreLogs, wire } from './support.ts'

const REQUEST_ID = '0f3a8c52-7b1d-4e6a-9c04-5d2e8a1f6b37'

const HEADERS = {
  'cache-control': 'no-store',
  'content-type': 'application/json',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
}

const NOT_FOUND = {
  status: 404,
  headers: HEADERS,
  body: {
    code: 'not_found',
    message: 'This Hollware has no route for that path.',
    fix: 'Send MCP requests to /mcp with "Authorization: Bearer <token>". GET /health tells whether the Worker is up.',
  },
}

afterEach(() => {
  vi.restoreAllMocks()
  restoreLogs()
})

describe('GET /health', () => {
  it('answers 200 with { ok: true }, to anyone, without a query', async () => {
    const worker = boot()

    const response = await worker.send('/health')

    expect(await wire(response)).toEqual({ status: 200, headers: HEADERS, body: { ok: true } })
    expect(worker.queries).toEqual([])
    expect(worker.sessions).toEqual([])
    expect(worker.seen).toEqual([])
  })
})

describe('GET /robots.txt', () => {
  it('keeps every crawler out, to anyone, without a query', async () => {
    const worker = boot()

    const response = await worker.send('/robots.txt')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(await response.text()).toBe('User-agent: *\nDisallow: /\n')
    expect(worker.queries).toEqual([])
  })
})

describe('GET /v1, the index of the read API', () => {
  it.each(['/v1', '/v1/'])(
    'answers %s with the two URLs to start from, to anyone',
    async (path) => {
      const worker = boot()

      const response = await worker.send(path)

      expect(await wire(response)).toEqual({
        status: 200,
        headers: {
          'content-type': 'application/json',
          'strict-transport-security': 'max-age=31536000',
          'x-content-type-options': 'nosniff',
          'x-robots-tag': 'noindex, nofollow',
        },
        body: {
          openapi: 'https://hollware.test/v1/openapi.json',
          site: 'https://hollware.test/v1/site',
        },
      })
      expect(worker.queries).toEqual([])
      expect(worker.seen).toEqual([])
    },
  )

  it('is a read: POST /v1 is the 405 of the read API', async () => {
    const worker = boot()

    const response = await worker.send('/v1', { method: 'POST', body: '{}' })

    expect(response.status).toBe(405)
  })
})

describe('a path with no route', () => {
  it.each([
    ['GET', '/'],
    ['GET', '/nowhere'],
    ['GET', '/v2/entries'],
    ['GET', '/health/'],
    ['POST', '/health'],
    ['GET', '/mcp/'],
    ['POST', '/mcp/anything'],
  ])('is the JSON 404, for %s %s', async (method, path) => {
    const worker = boot()

    const response = await worker.send(path, { method, body: method === 'POST' ? '{}' : undefined })

    expect(await wire(response)).toEqual(NOT_FOUND)
    expect(worker.queries).toEqual([])
    expect(worker.seen).toEqual([])
  })
})

describe('a route that throws', () => {
  const down = () => brokenDb(new Error('D1_ERROR: D1 is overloaded (secret detail)'))

  it('is the JSON 500 with the id of the request, and a D1 failure is no 401', async () => {
    const worker = boot({ db: down() })
    const token = generatePersonalToken()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    const response = await worker.send('/mcp', { method: 'POST', body: '{}', token })

    expect(await wire(response)).toEqual({
      status: 500,
      headers: HEADERS,
      body: {
        code: 'internal',
        message: 'The request failed on the server.',
        fix: `Try again. If it keeps failing, give the site operator this request id: ${REQUEST_ID}.`,
      },
    })
    expect(worker.seen).toEqual([])
  })

  it('is a 503 that says what to run when the database lacks the migrations of the release', async () => {
    const worker = boot({
      db: brokenDb(
        new Error('D1_ERROR: query failed', {
          cause: new Error('table sites has no column named definition: SQLITE_ERROR'),
        }),
      ),
    })

    const response = await worker.send('/mcp', {
      method: 'POST',
      body: '{}',
      token: generatePersonalToken(),
    })

    expect(await wire(response)).toEqual({
      status: 503,
      headers: HEADERS,
      body: {
        code: 'not_migrated',
        message: 'The database of this Hollware lacks the migrations of its release.',
        fix: 'Apply them: "hollware migrate --local" in local development, "hollware migrate --remote" (or "hollware deploy") for a deployment. Then try again.',
      },
    })
  })

  it('is a 503 that asks to move every site through 1.15.x while D1 keeps the content of one', async () => {
    const worker = boot()
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE entries (id text PRIMARY KEY NOT NULL)'),
      env.DB.prepare("ALTER TABLE sites ADD store text DEFAULT 'd1' NOT NULL"),
    ])
    try {
      const response = await worker.send('/mcp', {
        method: 'POST',
        body: '{}',
        token: generatePersonalToken(),
      })

      expect(await wire(response)).toEqual({
        status: 503,
        headers: HEADERS,
        body: {
          code: 'not_migrated',
          message: 'A site still keeps its content in D1, not in its SiteStore.',
          fix: 'Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.',
        },
      })
    } finally {
      await env.DB.batch([
        env.DB.prepare('DROP TABLE entries'),
        env.DB.prepare('ALTER TABLE sites DROP COLUMN store'),
      ])
    }
  })

  it('sends nothing of the cause, and logs it under the same id', async () => {
    const logs = captureLogs()
    const worker = boot({ db: down() })
    const token = generatePersonalToken()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    const response = await worker.send('/mcp', { method: 'POST', body: '{}', token })

    const sent = JSON.stringify([...response.headers]) + (await response.text())
    expect(sent).not.toContain('D1_ERROR')
    expect(sent).not.toContain('secret detail')
    expect(sent).not.toContain('tokens')
    expect(logs.entries()).toEqual([
      {
        kind: 'request_error',
        requestId: REQUEST_ID,
        method: 'POST',
        path: '/mcp',
        detail: expect.stringContaining('D1_ERROR: D1 is overloaded (secret detail)'),
      },
    ])
  })

  it('gives every request an id of its own, the one its log line has', async () => {
    const logs = captureLogs()
    const worker = boot({ db: down() })
    const send = async () => {
      const response = await worker.send('/mcp', {
        method: 'POST',
        body: '{}',
        token: generatePersonalToken(),
      })
      const { fix } = await response.json<{ fix: string }>()
      return /request id: ([0-9a-f-]{36})\.$/.exec(fix)?.[1]
    }

    const first = await send()
    const second = await send()

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(second).not.toBe(first)
    expect(logs.entries()).toEqual([
      expect.objectContaining({ kind: 'request_error', requestId: first }),
      expect.objectContaining({ kind: 'request_error', requestId: second }),
    ])
  })

  it('does not stop the next request: the Worker keeps answering', async () => {
    const worker = boot({ db: down() })

    await worker.send('/mcp', { method: 'POST', body: '{}', token: generatePersonalToken() })
    const next = await worker.send('/health')

    expect(next.status).toBe(200)
  })
})
