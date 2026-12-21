import { newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import {
  proveAddress,
  signInsOf,
  type ClosedSignIns,
  type Closing,
} from '../../src/identity/store.ts'

const NOW = '2026-10-18T10:00:00.000Z'

const sinceOf = async (userId: string) => (await signInsOf(connect(env.DB), userId)).since

async function unproved() {
  const userId = newId('usr')
  const email = `${userId.toLowerCase()}@example.org`
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES ('proved', ?1, ?1), ('proved-too', ?1, ?1)",
    ).bind(NOW),
    env.DB.prepare(
      "INSERT INTO users (id, name, email, role, created_at, updated_at) VALUES (?1, ?1, ?2, 'editor', ?3, ?3)",
    ).bind(userId, email, NOW),
  ])
  const delegate = async (expiresAt = '2027-01-01T00:00:00.000Z', site = 'proved') => {
    const id = newId('agt')
    const agent = newId('usr')
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, role, kind, created_at, updated_at) VALUES (?1, 'helper', 'editor', 'agent', ?2, ?2)",
      ).bind(agent, NOW),
      env.DB.prepare(
        `INSERT INTO agent_grants (id, site_id, user_id, agent, hash, scopes, expires_at, kind, member_id, issued_by, issuer_member_id, limits, created_at, updated_at)
          VALUES (?1, ?6, ?2, 'helper', ?1, '[]', ?5, 'delegation', 'mem_a', ?3, 'mem_b', '{}', ?4, ?4)`,
      ).bind(id, agent, userId, NOW, expiresAt, site),
    ])
    return id
  }
  const identity = { provider: 'google', subject: userId }
  const prove = async (
    endDelegations: Closing['endDelegations'],
    endApps: Closing['endApps'] = async () => {},
    now = () => new Date(NOW),
    database = env.DB,
  ) => {
    const told: ClosedSignIns[] = []
    await proveAddress(
      connect(database),
      { userId, email, identity },
      {
        clock: { now },
        endDelegations,
        closed: async (_userId, ways) => void told.push(ways),
        endApps: async (person, since) => {
          expect(told).toHaveLength(1)
          await endApps(person, since)
        },
      },
    )
    return told[0] ?? null
  }
  const active = async () =>
    (
      await env.DB.prepare(
        'SELECT id FROM agent_grants WHERE issued_by = ?1 AND revoked_at IS NULL',
      )
        .bind(userId)
        .all<{ id: string }>()
    ).results.map(({ id }) => id)
  const passkey = () =>
    env.DB.prepare(
      "INSERT INTO passkeys (id, user_id, credential_id, public_key, counter, transports, label, created_at, updated_at) VALUES (?1, ?2, ?1, 'key', 0, '[]', 'Laptop', ?3, ?3)",
    )
      .bind(newId('pky'), userId, NOW)
      .run()
  const passkeys = async () =>
    env.DB.prepare('SELECT count(*) AS held FROM passkeys WHERE user_id = ?1')
      .bind(userId)
      .first('held')
  const signIns = () =>
    env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sessions (id, user_id, hash, expires_at, created_at, updated_at)
          VALUES (?1, ?2, ?1, '2027-01-01T00:00:00.000Z', ?3, ?3)`,
      ).bind(newId('ses'), userId, NOW),
      env.DB.prepare(
        `INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, created_at, updated_at)
          VALUES (?1, 'proved', ?2, 'Theirs', ?1, '[]', ?3, ?3)`,
      ).bind(newId('tok'), userId, NOW),
      env.DB.prepare(
        `INSERT INTO auth_challenges (id, challenge, purpose, user_id, expires_at, created_at, updated_at)
          VALUES (?1, ?1, 'enroll', ?2, '2027-01-01T00:00:00.000Z', ?3, ?3)`,
      ).bind(newId('chl'), userId, NOW),
    ])
  const open = () =>
    env.DB.prepare(
      `SELECT (SELECT count(*) FROM passkeys WHERE user_id = ?1) AS passkeys,
              (SELECT count(*) FROM sessions WHERE user_id = ?1) AS sessions,
              (SELECT count(*) FROM tokens WHERE user_id = ?1 AND revoked_at IS NULL) AS tokens,
              (SELECT count(*) FROM auth_challenges WHERE user_id = ?1) AS challenges`,
    )
      .bind(userId)
      .first()
  const linked = async () =>
    (
      await env.DB.prepare(
        'SELECT provider, subject, email, created_at FROM identities WHERE user_id = ?1',
      )
        .bind(userId)
        .all()
    ).results
  return { userId, email, delegate, prove, active, linked, passkey, passkeys, signIns, open }
}

it('ends every delegation before it proves the address, one given meanwhile too', async () => {
  const { userId, delegate, prove, active } = await unproved()
  const first = await delegate()
  const ended: string[] = []
  const since: (string | null)[] = []
  let meanwhile = ''

  const closed = await prove(async (site, ids) => {
    ended.push(`${site}/${ids.join()}`)
    since.push(await sinceOf(userId))
    if (meanwhile === '') meanwhile = await delegate()
  })

  expect(closed).toEqual({ passkeys: 0, sessions: 0, tokens: 0 })
  expect([ended, since]).toEqual([
    [`proved/${first}`, `proved/${meanwhile}`],
    [null, null],
  ])
  expect(await active()).toEqual([])
  expect(await sinceOf(userId)).toBe(NOW)
})

it('keeps the revocation of a delegation revoked by hand meanwhile', async () => {
  const { userId, delegate, prove } = await unproved()
  const kept = await delegate()
  const ended = await delegate()

  await prove(async () => {
    await env.DB.prepare(
      "UPDATE agent_grants SET revoked_at = '2026-10-18T10:00:05.000Z' WHERE id = ?1",
    )
      .bind(kept)
      .run()
  })

  const { results } = await env.DB.prepare(
    'SELECT id, revoked_at FROM agent_grants WHERE issued_by = ?1 ORDER BY revoked_at',
  )
    .bind(userId)
    .all()
  expect(results).toEqual([
    { id: ended, revoked_at: NOW },
    { id: kept, revoked_at: '2026-10-18T10:00:05.000Z' },
  ])
})

it('ends a hundred delegations in two sites within the requests a free Worker has', async () => {
  const { delegate, prove, active } = await unproved()
  for (let given = 0; given < 100; given += 1) {
    await delegate(undefined, given < 60 ? 'proved' : 'proved-too')
  }
  let queries = 0
  const counting = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'prepare') queries += 1
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const ended: [string, number][] = []

  await prove(
    async (site, ids) => void ended.push([site, new Set(ids).size]),
    undefined,
    undefined,
    counting,
  )

  expect(await active()).toEqual([])
  expect(Object.fromEntries(ended)).toEqual({ proved: 60, 'proved-too': 40 })
  expect(queries).toBeLessThan(20)
})

it('links the account of the provider in the step that takes the last passkey away', async () => {
  const { userId, email, prove, linked, passkey } = await unproved()
  await passkey()

  const failed = prove(
    async () => {},
    async () => {
      throw new Error('The request ended')
    },
  )

  await expect(failed).rejects.toThrow('ended')
  expect(await linked()).toEqual([{ provider: 'google', subject: userId, email, created_at: NOW }])
})

it('closes nothing when the account of the provider went to another person meanwhile', async () => {
  const { userId, delegate, prove, active, linked, passkey, passkeys } = await unproved()
  const other = await unproved()
  await passkey()
  const delegation = await delegate()
  const ended: string[] = []
  await env.DB.prepare(
    "INSERT INTO identities (id, user_id, provider, subject, created_at, updated_at) VALUES (?1, ?2, 'google', ?3, ?4, ?4)",
  )
    .bind(newId('idn'), other.userId, userId, NOW)
    .run()

  const failed = prove(
    async (_site, ids) => void ended.push(...ids),
    async (person) => void ended.push(person),
  )

  await expect(failed).rejects.toThrow('belongs to another person')
  expect(await active()).toEqual([delegation])
  expect([await passkeys(), await linked(), await sinceOf(userId), ended]).toEqual([
    1,
    [],
    null,
    [],
  ])
})

it('closes nothing that came after the proof of another callback', async () => {
  const { delegate, prove, active } = await unproved()
  await prove(async () => {})
  const fresh = await delegate()
  const ended: string[] = []

  const late = await prove(async (_site, ids) => void ended.push(...ids))

  expect([late, ended, await active()]).toEqual([null, [], [fresh]])
})

it('gives way to the callback that proves the address while it ends the delegations', async () => {
  const { delegate, prove, active } = await unproved()
  await delegate()
  let fresh = ''

  const late = await prove(async () => {
    await prove(async () => {})
    fresh = await delegate()
  })

  expect([late, await active()]).toEqual([null, [fresh]])
})

it.each([1, 2])(
  'proves nothing while a site cannot end delegation %i, so the sign-in is safe to repeat',
  async (failing) => {
    const { userId, delegate, prove, active, linked, passkey, signIns, open } = await unproved()
    await delegate()
    await passkey()
    await signIns()
    const other = await unproved()
    await other.passkey()
    await other.signIns()
    let calls = 0

    const failed = prove(async () => {
      calls += 1
      if (calls === failing) throw new Error('The site is down')
      await delegate()
    })

    await expect(failed).rejects.toThrow('down')
    expect(await sinceOf(userId)).toBeNull()
    expect(await active()).toHaveLength(1)
    expect([await linked(), await open()]).toEqual([
      [],
      { passkeys: 1, sessions: 1, tokens: 1, challenges: 1 },
    ])
    expect(await prove(async () => {})).toEqual({ passkeys: 1, sessions: 1, tokens: 1 })
    expect([await open(), await other.open()]).toEqual([
      { passkeys: 0, sessions: 0, tokens: 0, challenges: 0 },
      { passkeys: 1, sessions: 1, tokens: 1, challenges: 1 },
    ])
  },
)

it('closes every sign-in up to the moment it proves the address', async () => {
  const { userId, delegate, prove } = await unproved()
  await delegate()
  const ended = '2026-10-18T10:05:00.000Z'
  const since: string[] = []
  let now = NOW

  await prove(
    async () => {
      now = ended
    },
    async (_userId, at) => void since.push(at),
    () => new Date(now),
  )

  expect([since, await sinceOf(userId)]).toEqual([[ended], ended])
})

it('counts only what was still open, not a session a sign-out everywhere closed', async () => {
  const { userId, delegate, prove } = await unproved()
  await delegate(NOW)
  const later = '2026-10-18T10:00:00.001Z'
  await env.DB.batch([
    ...[NOW, later].map((expiresAt) =>
      env.DB.prepare(
        `INSERT INTO sessions (id, user_id, hash, expires_at, created_at, updated_at)
          VALUES (?1, ?2, ?1, ?3, ?4, ?4)`,
      ).bind(newId('ses'), userId, expiresAt, NOW),
    ),
    ...[NOW, later, null].map((expiresAt) =>
      env.DB.prepare(
        `INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, expires_at, created_at, updated_at)
          VALUES (?1, 'proved', ?2, 'Theirs', ?1, '[]', ?3, ?4, ?4)`,
      ).bind(newId('tok'), userId, expiresAt, NOW),
    ),
  ])
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET admin_sign_ins_since = '2026-10-18T09:30:00.000Z' WHERE id = ?1",
    ).bind(userId),
    env.DB.prepare(
      `INSERT INTO sessions (id, user_id, hash, expires_at, created_at, updated_at)
        VALUES (?1, ?2, ?1, '2027-01-01T00:00:00.000Z', '2026-10-18T09:00:00.000Z', ?3)`,
    ).bind(newId('ses'), userId, NOW),
  ])
  const ended: string[] = []

  const closed = await prove(async (_site, ids) => void ended.push(...ids))

  expect([closed, ended]).toEqual([{ passkeys: 0, sessions: 1, tokens: 2 }, []])
})
