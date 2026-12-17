import { expect, it } from 'vite-plus/test'

import { revokeGrants } from '../../src/oauth/grants.ts'

it('revokes every grant made until then, however many pages list them', async () => {
  const made = Array.from({ length: 1201 }, (_, at) => ({
    id: `grant-${at}`,
    clientId: 'app',
    userId: 'usr_a',
    scope: [],
    metadata: {},
    createdAt: at === 1200 ? 1001 : 1000,
  }))
  const revoked: string[] = []

  const count = await revokeGrants(
    {
      listUserGrants: async (_userId, options) => {
        const from = Number(options?.cursor ?? 0)
        const next = from + (options?.limit ?? 10)
        return {
          items: made.slice(from, next),
          ...(next < made.length ? { cursor: String(next) } : {}),
        }
      },
      revokeGrant: async (id) => void revoked.push(id),
    },
    'usr_a',
    new Date(1_000_900),
  )

  expect([count, new Set(revoked).size, revoked.includes('grant-1200')]).toEqual([
    1200,
    1200,
    false,
  ])
})
