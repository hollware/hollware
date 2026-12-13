import { HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { seedToken } from '../auth/support.ts'
import { SITE_KEY, boot } from './support.ts'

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
