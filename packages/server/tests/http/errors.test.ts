import { HollwareError } from '@hollware/core'
import { Hono } from 'hono'
import { describe, expect, it } from 'vite-plus/test'

import { installErrorHandling } from '../../src/http/errors.ts'
import type { GatewayEnv, GatewayLogEntry } from '../../src/http/types.ts'
import { Transient } from '../../src/ports.ts'

const HEADERS = { 'cache-control': 'no-store', 'content-type': 'application/json' }

function appThatThrows(thrown: unknown, path = '/boom') {
  const logs: GatewayLogEntry[] = []
  const app = new Hono<GatewayEnv>()
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-7')
    await next()
  })
  app.post(path, () => {
    throw thrown
  })
  app.get(path, () => {
    throw thrown
  })
  installErrorHandling(app, (entry) => void logs.push(entry))
  return { app, logs }
}

async function wire(response: Response) {
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.json(),
  }
}

describe('a route that throws', () => {
  const INTERNAL = {
    status: 500,
    headers: HEADERS,
    body: {
      code: 'internal',
      message: 'The request failed on the server.',
      fix: 'Try again. If it keeps failing, give the site operator this request id: req-7.',
    },
  }

  it.each([
    ['an Error', new Error('the database said: secret detail')],
    ['a string', 'secret detail'],
    ['an object', { secret: 'detail' }],
  ])(
    'is the JSON 500 whatever it throws, as %s, and sends nothing of it',
    async (_kind, thrown) => {
      const { app } = appThatThrows(thrown)

      const response = await app.request('/boom')

      expect(await wire(response)).toEqual(INTERNAL)
    },
  )

  it.each([
    ['invalid_input', 400],
    ['unauthorized', 401],
    ['insufficient_scope', 403],
    ['unknown_collection', 404],
    ['conflict', 409],
    ['output_too_large', 422],
    ['unavailable', 503],
    ['timeout', 504],
  ] as const)(
    'answers a HollwareError %s with %i, its message and its fix',
    async (code, status) => {
      const { app } = appThatThrows(new HollwareError(code, 'It refused.', 'Do what the fix says.'))

      const response = await app.request('/boom')

      expect(await wire(response)).toEqual({
        status,
        headers: HEADERS,
        body: { code, message: 'It refused.', fix: 'Do what the fix says.' },
      })
    },
  )

  it('asks to retry in a minute only when the unavailable error passes', async () => {
    const { app } = appThatThrows(new Transient('unavailable', 'It is busy.', 'Retry soon.'))

    const response = await app.request('/boom')

    expect(await wire(response)).toEqual({
      status: 503,
      headers: { ...HEADERS, 'retry-after': '60' },
      body: { code: 'unavailable', message: 'It is busy.', fix: 'Retry soon.' },
    })
  })

  it.each([
    [
      'unavailable',
      503,
      { ...HEADERS, 'retry-after': '60' },
      {
        error: 'temporarily_unavailable',
        error_description: 'It refused. Do what the fix says.',
      },
    ],
    [
      'conflict',
      409,
      HEADERS,
      { code: 'conflict', message: 'It refused.', fix: 'Do what the fix says.' },
    ],
  ] as const)(
    'answers a HollwareError %s at the token endpoint with %i and the matching body',
    async (code, status, headers, body) => {
      const { app } = appThatThrows(
        new (code === 'unavailable' ? Transient : HollwareError)(
          code,
          'It refused.',
          'Do what the fix says.',
        ),
        '/oauth/token',
      )

      const response = await app.request('/oauth/token', { method: 'POST' })

      expect(await wire(response)).toEqual({ status, headers, body })
    },
  )

  it('answers a HollwareError internal as the JSON 500, and sends nothing of it', async () => {
    const { app } = appThatThrows(new HollwareError('internal', 'secret detail', 'secret fix'))

    const response = await app.request('/boom')

    expect(await wire(response)).toEqual(INTERNAL)
  })

  it('logs the cause with the id, the method and the path, and drops the query string', async () => {
    const { app, logs } = appThatThrows(new Error('the database said: secret detail'))

    await app.request('/boom?token=hw_pat_never-logged')

    expect(logs).toEqual([
      {
        kind: 'request_error',
        requestId: 'req-7',
        method: 'GET',
        path: '/boom',
        detail: expect.stringContaining('Error: the database said: secret detail'),
      },
    ])
  })

  it('logs the cause of a string that was thrown', async () => {
    const { app, logs } = appThatThrows('secret detail')

    await app.request('/boom')

    expect(logs).toEqual([
      expect.objectContaining({ detail: expect.stringContaining('secret detail') }),
    ])
  })
})

describe('a path with no route', () => {
  it('is the JSON 404, and logs nothing', async () => {
    const { app, logs } = appThatThrows(new Error('unused'))

    const response = await app.request('/nowhere')

    expect(await wire(response)).toEqual({
      status: 404,
      headers: HEADERS,
      body: {
        code: 'not_found',
        message: 'This Hollware has no route for that path.',
        fix: 'Send MCP requests to /mcp with "Authorization: Bearer <token>". GET /health tells whether the Worker is up.',
      },
    })
    expect(logs).toEqual([])
  })
})
