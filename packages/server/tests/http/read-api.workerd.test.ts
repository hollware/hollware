import { HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { seedToken } from '../auth/support.ts'
import { SITE_KEY, boot, onlyCall } from './support.ts'

describe('GET /v1/site', () => {
  it.each([
    ['unauthorized', 401],
    ['insufficient_scope', 403],
    ['unknown_section', 404],
    ['conflict', 409],
    ['output_too_large', 422],
    ['unavailable', 503],
    ['timeout', 504],
  ] as const)('answers the error %s of a read with %i', async (code, status) => {
    const worker = boot({
      overrides: {
        describe_site: async () => {
          throw new HollwareError(code, 'The read refused.', 'Do what the fix says.')
        },
      },
    })
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })

    const response = await worker.send('/v1/site', { token })

    expect([response.status, Reflect.get(Object(await response.json()), 'code')]).toEqual([
      status,
      code,
    ])
  })
})

describe('GET /v1/:collection', () => {
  it('passes where as JSON and orderBy with its direction, ascending when none is given', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })
    const where = encodeURIComponent(JSON.stringify({ tags: { contains: 'cms' } }))

    await worker.send(`/v1/blog?where=${where}&orderBy=date&direction=desc`, { token })
    const first = onlyCall(worker.seen).input
    worker.seen.length = 0
    await worker.send('/v1/blog?orderBy=date', { token })

    expect([first, onlyCall(worker.seen).input]).toEqual([
      {
        collection: 'blog',
        limit: 20,
        where: { tags: { contains: 'cms' } },
        orderBy: { field: 'date', direction: 'desc' },
      },
      { collection: 'blog', limit: 20, orderBy: { field: 'date', direction: 'asc' } },
    ])
  })

  it('refuses a where that is no JSON and a direction that is neither asc nor desc, calling nothing', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })

    const answers = []
    for (const query of ['where=%7Bprice', 'orderBy=date&direction=up']) {
      const response = await worker.send(`/v1/blog?${query}`, { token })
      const { code, message } = Object(await response.json())
      answers.push([response.status, code, message])
    }

    expect(answers).toEqual([
      [400, 'invalid_input', 'where is not JSON.'],
      [400, 'invalid_input', 'The direction up is not asc or desc.'],
    ])
    expect(worker.seen).toEqual([])
  })
})
