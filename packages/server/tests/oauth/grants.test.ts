import { describe, expect, it } from 'vite-plus/test'

import { dropClosed, everyGrant, grantsOf, openSince, sinceFor } from '../../src/oauth/grants.ts'

const BEFORE = '2026-10-18T10:00:00.000Z'
const CLOSED = '2026-10-18T10:00:00.001Z'

const repeated = (count: number, at: string) => Array.from({ length: count }, () => at)

function holding(signIns: readonly (string | undefined)[]) {
  const held = signIns.map((signedInAt, at) => ({
    id: `grant-${at}`,
    clientId: 'app',
    userId: 'usr_a',
    scope: [],
    metadata: signedInAt === undefined ? { site: 'blog' } : { signedInAt },
    createdAt: 1000,
  }))
  const revoked: string[] = []
  const pages: number[] = []
  return {
    revoked,
    pages,
    helpers: {
      listUserGrants: async (_userId: string, options?: { limit?: number; cursor?: string }) => {
        const from = Number(options?.cursor ?? 0)
        pages.push(from)
        const next = from + (options?.limit ?? 10)
        return {
          items: held.slice(from, next),
          ...(next < held.length ? { cursor: String(next) } : {}),
        }
      },
      revokeGrant: async (id: string) => void revoked.push(id),
    },
  }
}

describe('dropClosed', () => {
  it('drops the grants whose sign-in came before, and no other', async () => {
    const { helpers, revoked } = holding([undefined, ...repeated(100, CLOSED), BEFORE, CLOSED])

    await dropClosed(helpers, 'usr_a', CLOSED)

    expect(revoked).toEqual(['grant-0', 'grant-101'])
  })

  it('reads and drops no more than a request may', async () => {
    const many = holding([...repeated(50, CLOSED), ...repeated(200, BEFORE)])
    const far = holding([...repeated(299, CLOSED), BEFORE, BEFORE])

    const full = holding([...repeated(100, BEFORE), CLOSED])
    for (const { helpers } of [many, far, full]) await dropClosed(helpers, 'usr_a', CLOSED)

    expect([many, far, full].map(({ revoked, pages }) => [revoked.length, pages])).toEqual([
      [100, [0, 100]],
      [1, [0, 100, 200]],
      [100, [0]],
    ])
  })
})

describe('everyGrant', () => {
  it('finds each one asked for, however many there are', async () => {
    const { helpers } = holding([...repeated(50, BEFORE), ...repeated(1201, CLOSED)])

    const found = await everyGrant(helpers, 'usr_a', ({ id }) => id !== 'grant-3')

    expect([found.length, found.at(-1)?.id]).toEqual([1250, 'grant-1250'])
  })
})

describe('grantsOf', () => {
  it('lists the open grants that closed ones come before, up to a thousand', async () => {
    const { helpers, pages } = holding([...repeated(1250, BEFORE), ...repeated(1201, CLOSED)])

    const open = await grantsOf(helpers, 'usr_a', ({ metadata }) => openSince(metadata, CLOSED))

    expect([open.length, open[0]?.id, pages.at(-1)]).toEqual([1000, 'grant-1250', 2200])
    expect((await grantsOf(helpers, 'usr_a', () => true)).at(-1)?.id).toBe('grant-999')
  })
})

describe('sinceFor', () => {
  it('closes the admin from the later of a proof of the address and a signing out, other apps from the proof', () => {
    expect([
      sinceFor(true, { since: null, adminSince: null }),
      sinceFor(true, { since: null, adminSince: CLOSED }),
      sinceFor(true, { since: BEFORE, adminSince: CLOSED }),
      sinceFor(true, { since: CLOSED, adminSince: BEFORE }),
      sinceFor(true, { since: BEFORE, adminSince: null }),
      sinceFor(false, { since: BEFORE, adminSince: CLOSED }),
    ]).toEqual([null, CLOSED, CLOSED, CLOSED, BEFORE, BEFORE])
  })
})
