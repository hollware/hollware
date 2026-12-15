import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { seedToken } from '../auth/support.ts'
import { INPUTS } from '../mcp/support.ts'

import { limitedRoute } from '../../src/http/gateway.ts'
import { boot, SITE_KEY, wire } from './support.ts'

function limiter(allowed: number) {
  const counts = new Map<string, number>()
  return {
    keys: counts,
    binding: {
      limit: async ({ key }: { key: string }) => {
        const count = (counts.get(key) ?? 0) + 1
        counts.set(key, count)
        return { success: count <= allowed }
      },
    },
  }
}

const from = (address: string) => ({
  method: 'POST',
  body: '{}',
  headers: { 'cf-connecting-ip': address },
})

describe('the rate limit of the routes without a token', () => {
  it('answers 429 past the limit, per address and route', { timeout: 30_000 }, async () => {
    const limit = limiter(2)
    const worker = boot({ bindings: { HOLLWARE_RATE_LIMIT: limit.binding } })

    const statuses = []
    for (let i = 0; i < 3; i++) {
      statuses.push((await worker.send('/auth/signin/options', from('203.0.113.7'))).status)
    }
    const other = await worker.send('/auth/signin/options', from('203.0.113.8'))
    const oauth = await worker.send('/oauth/register', from('203.0.113.7'))
    const refused = await worker.send('/auth/signin/options', from('203.0.113.7'))

    expect(statuses.slice(0, 2).every((status) => status !== 429)).toBe(true)
    expect(statuses[2]).toBe(429)
    expect(other.status).not.toBe(429)
    expect(oauth.status).not.toBe(429)
    expect(await wire(refused)).toEqual({
      status: 429,
      headers: expect.objectContaining({ 'retry-after': '60', 'cache-control': 'no-store' }),
      body: {
        code: 'rate_limited',
        message: 'Too many requests from this address to this route.',
        fix: 'Wait a minute and try again.',
      },
    })
    expect([...limit.keys.keys()].sort()).toEqual([
      'auth:203.0.113.7',
      'auth:203.0.113.8',
      'oauth:203.0.113.7',
    ])
  })

  it(
    'limits nothing without a binding, and never a route behind a token or a read',
    { timeout: 30_000 },
    async () => {
      const worker = boot()
      const statuses = []
      for (let i = 0; i < 5; i++) {
        statuses.push((await worker.send('/auth/signin/options', from('203.0.113.9'))).status)
      }
      expect(statuses.includes(429)).toBe(false)
      expect(
        [
          ['POST', '/auth/signin/verify'],
          ['POST', '/oauth/token'],
          ['POST', '/oauth/register'],
          ['POST', '/events'],
          ['POST', '/mcp'],
          ['GET', '/auth/signin/options'],
          ['GET', '/v1/site'],
          ['POST', '/v1/ops/publish'],
          ['GET', '/auth/federate/google/callback'],
          ['GET', '/auth/federate/google'],
          ['GET', '/authorize'],
          ['PUT', '/uploads/gateway-tests/upl_01J00000000000000000000000/1'],
        ].map(([method, path]) => limitedRoute(method ?? '', path ?? '')),
      ).toEqual([
        'auth',
        'oauth',
        'oauth',
        null,
        null,
        null,
        null,
        null,
        'auth',
        'auth',
        null,
        null,
      ])
    },
  )
})

describe('the rate limit of the writes of a principal', () => {
  it(
    'answers 429 to a token past its writes in the site, apart from another token',
    { timeout: 30_000 },
    async () => {
      const limit = limiter(1)
      const worker = boot({ bindings: { HOLLWARE_WRITE_LIMIT: limit.binding } })
      const first = await seedToken(env.DB, SITE_KEY)
      const second = await seedToken(env.DB, SITE_KEY)
      const write = (token: string) =>
        worker.send('/v1/ops/create_draft', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(INPUTS.create_draft),
          token,
        })

      const allowed = await write(first.token)
      const refused = await wire(await write(first.token))
      const other = await write(second.token)

      expect(allowed.status).toBe(200)
      expect(refused).toMatchObject({ status: 429, body: { code: 'rate_limited' } })
      expect(other.status).toBe(200)
      expect([...limit.keys.keys()].sort()).toEqual(
        [
          `write:${SITE_KEY}:token:${first.userId}:${first.tokenId}`,
          `write:${SITE_KEY}:token:${second.userId}:${second.tokenId}`,
        ].sort(),
      )
    },
  )

  it('leaves writes alone with only the binding of the routes without a token', async () => {
    const limit = limiter(1)
    const worker = boot({ bindings: { HOLLWARE_RATE_LIMIT: limit.binding } })
    const { token } = await seedToken(env.DB, SITE_KEY)
    const write = () =>
      worker.send('/v1/ops/create_draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(INPUTS.create_draft),
        token,
      })

    const statuses = [(await write()).status, (await write()).status]

    expect([statuses, limit.keys.size]).toEqual([[200, 200], 0])
  })
})
