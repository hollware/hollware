import { generatePersonalToken } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readUse, seedToken } from '../auth/support.ts'
import { rpc } from '../mcp/support.ts'
import { boot, captureLogs, restoreLogs, OTHER_SITE_KEY, SITE_KEY, wire } from './support.ts'

const REQUEST_ID = '5c1f6a52-0f67-4c4e-9d3a-2f6a8e1b7c90'

const METADATA = 'https://hollware.test/.well-known/oauth-protected-resource/mcp'

const NO_TOKEN = {
  status: 401,
  headers: {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    pragma: 'no-cache',
    'strict-transport-security': 'max-age=31536000',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex, nofollow',
    'www-authenticate': `Bearer realm="hollware", resource_metadata="${METADATA}", scope="content:read"`,
  },
  body: {
    code: 'unauthorized',
    message: 'The request carries no token.',
    fix: 'Send a personal token as "Authorization: Bearer <token>" (create one with `hollware token create`), or sign in through OAuth: the challenge names where.',
  },
}

const REFUSED = {
  status: 401,
  headers: {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    pragma: 'no-cache',
    'strict-transport-security': 'max-age=31536000',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex, nofollow',
    'www-authenticate': `Bearer realm="hollware", resource_metadata="${METADATA}", error="invalid_token", scope="content:read"`,
  },
  body: {
    code: 'unauthorized',
    message: 'The token was not accepted.',
    fix: 'Tokens expire and can be revoked. Create a new personal token with `hollware token create`, or sign in through OAuth again, and send it as "Authorization: Bearer <token>".',
  },
}

const LATER = '2026-11-11T12:00:00.000Z'

afterEach(() => {
  vi.restoreAllMocks()
  restoreLogs()
})

describe('a request to /mcp with no token', () => {
  it.each(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])(
    'is refused with 401 and the challenge, for %s',
    async (method) => {
      const worker = boot()

      const response = await worker.send('/mcp', {
        method,
        body: method === 'POST' ? '{}' : undefined,
      })

      expect(await wire(response)).toEqual(NO_TOKEN)
      expect(worker.seen).toEqual([])
      expect(worker.queries).toEqual([])
      expect(worker.waited).toEqual([])
    },
  )

  it('is refused for HEAD as well, with the challenge', async () => {
    const worker = boot()

    const response = await worker.send('/mcp', { method: 'HEAD' })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(NO_TOKEN.headers['www-authenticate'])
  })

  it('answers a preflight (OPTIONS) with 204 and nothing else: it carries no token to check', async () => {
    const worker = boot()

    const response = await worker.send('/mcp', { method: 'OPTIONS' })

    expect(response.status).toBe(204)
    expect(worker.seen).toEqual([])
    expect(worker.queries).toEqual([])
  })

  it('is logged, with the id of the request and no more', async () => {
    const logs = captureLogs()
    const worker = boot()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    await worker.send('/mcp', { method: 'POST', body: '{}' })

    expect(logs.entries()).toEqual([
      { kind: 'auth_refused', requestId: REQUEST_ID, reason: 'no_token' },
    ])
  })
})

describe('a request to /mcp with a token that is refused', () => {
  const CASES = [
    ['unknown', 'unknown', async () => generatePersonalToken()],
    ['malformed', 'unknown', async () => 'not-a-personal-token'],
    [
      'expired a second ago',
      'expired',
      async () =>
        (await seedToken(env.DB, SITE_KEY, { expiresAt: '2026-10-13T11:59:59.000Z' })).token,
    ],
    [
      'expiring at this very instant',
      'expired',
      async () =>
        (await seedToken(env.DB, SITE_KEY, { expiresAt: '2026-10-13T12:00:00.000Z' })).token,
    ],
    [
      'revoked',
      'revoked',
      async () =>
        (
          await seedToken(env.DB, SITE_KEY, {
            expiresAt: LATER,
            revokedAt: '2026-10-13T11:00:00.000Z',
          })
        ).token,
    ],
    [
      'of another site',
      'unknown',
      async () => (await seedToken(env.DB, OTHER_SITE_KEY, { expiresAt: LATER })).token,
    ],
    [
      'bounded by incomplete bounds',
      'bounds',
      async () => (await seedToken(env.DB, SITE_KEY, { expiresAt: LATER, bounds: '{}' })).token,
    ],
    [
      'held by a user who is no longer a member',
      'member',
      async () => {
        const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
        await env.DB.prepare('DELETE FROM members WHERE user_id = ?1 AND site_id = ?2')
          .bind(seeded.userId, SITE_KEY)
          .run()
        return seeded.token
      },
    ],
  ] as const

  it.each(CASES)(
    'is refused with 401 when it is %s, and says nothing of why',
    async (_name, reason, makeToken) => {
      const logs = captureLogs()
      const token = await makeToken()
      const worker = boot()
      vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

      const response = await worker.send('/mcp', { method: 'POST', body: '{}', token })

      expect(await wire(response)).toEqual(REFUSED)
      expect(logs.entries()).toEqual([{ kind: 'auth_refused', requestId: REQUEST_ID, reason }])
      expect(worker.seen).toEqual([])
      expect(worker.waited).toEqual([])
      expect(worker.sessions).toEqual([])
      expect(worker.queries.every((query) => query.via === 'primary')).toBe(true)
    },
  )

  it("is refused with 403 insufficient_role over MCP and /v1/ops, keeping the provider's CORS headers, when it is bounded and its member's role allows none of its scopes", async () => {
    const logs = captureLogs()
    const seeded = await seedToken(env.DB, SITE_KEY, {
      role: 'reviewer',
      scopes: ['content:write'],
      expiresAt: LATER,
      bounds: '{"collections":["blog"]}',
    })
    const worker = boot()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    const mcp = await worker.send('/mcp', {
      method: 'POST',
      body: '{}',
      token: seeded.token,
      headers: { origin: 'https://hollware.test' },
    })
    const ops = await worker.send('/v1/ops/describe_site', {
      method: 'POST',
      body: '{}',
      token: seeded.token,
      headers: { 'content-type': 'application/json' },
    })

    const refused = {
      status: 403,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        pragma: 'no-cache',
        'strict-transport-security': 'max-age=31536000',
        'x-content-type-options': 'nosniff',
        'x-robots-tag': 'noindex, nofollow',
      },
      body: {
        code: 'insufficient_role',
        message: "The member's role allows none of this token's scopes.",
        fix: 'Give the member a role that allows them, or revoke the token.',
      },
    }
    expect([await wire(mcp), await wire(ops)]).toEqual([
      {
        ...refused,
        headers: {
          ...refused.headers,
          'access-control-allow-headers': 'Authorization, *',
          'access-control-allow-methods': '*',
          'access-control-allow-origin': 'https://hollware.test',
          'access-control-expose-headers': 'WWW-Authenticate, Retry-After',
          'access-control-max-age': '86400',
          vary: 'Origin',
        },
      },
      refused,
    ])
    expect(logs.entries()[0]).toEqual({
      kind: 'auth_refused',
      requestId: REQUEST_ID,
      reason: 'role',
    })
    expect(worker.seen).toEqual([])
  })

  it('looks the token up on the primary database, in the tokens of this site', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { revokedAt: '2026-10-13T11:00:00.000Z' })
    const worker = boot()

    await worker.send('/mcp', { method: 'POST', body: '{}', token: seeded.token })

    const lookups = worker.queries.filter(
      (query) => !query.sql.includes('FROM sites') && !query.sql.includes('FROM sqlite_master'),
    )
    expect(worker.sessions).toEqual([])
    expect(lookups).toHaveLength(1)
    expect(lookups[0]?.via).toBe('primary')
    expect(lookups[0]?.sql).toContain('FROM tokens')
  })

  it('does not write the last use of a token that was refused', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { revokedAt: '2026-10-13T11:00:00.000Z' })
    const worker = boot()

    await worker.send('/mcp', { method: 'POST', body: '{}', token: seeded.token })
    await worker.settle()

    expect((await readUse(env.DB, seeded.tokenId))?.last_used_at).toBeNull()
  })
})

describe('the last use of a token', () => {
  const list = (worker: ReturnType<typeof boot>, token: string) =>
    rpc(worker.endpoint(token), 'modern', 'tools/list')

  it('is written once an hour through ctx.waitUntil, from the clock of the request', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const first = await list(worker, seeded.token)
    expect(first.status).toBe(200)
    expect(worker.waited).toHaveLength(1)
    await worker.settle()
    expect(await readUse(env.DB, seeded.tokenId)).toEqual({
      last_used_at: '2026-10-13T12:00:00.000Z',
      updated_at: '2026-10-13T12:00:00.000Z',
    })

    worker.clock.set('2026-10-13T12:30:00.000Z')
    await list(worker, seeded.token)
    expect(worker.waited).toHaveLength(1)

    worker.clock.set('2026-10-13T13:01:00.000Z')
    await list(worker, seeded.token)
    expect(worker.waited).toHaveLength(2)
    await worker.settle()
    expect((await readUse(env.DB, seeded.tokenId))?.last_used_at).toBe('2026-10-13T13:01:00.000Z')
  })
})
