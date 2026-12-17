import { newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { identitiesOf, proveAddress } from '../../src/identity/store.ts'

const NOW = new Date('2026-10-18T10:00:00.000Z')
const LATER = new Date('2026-10-18T10:00:05.000Z')

it('closes what was made while it closed the rest, once, and not for a callback that arrives late', async () => {
  const userId = newId('usr')
  const email = `${userId.toLowerCase()}@example.org`
  await env.DB.prepare(
    "INSERT INTO users (id, name, email, role, created_at, updated_at) VALUES (?1, ?1, ?2, 'editor', ?3, ?3)",
  )
    .bind(userId, email, NOW.toISOString())
    .run()
  const asked: string[] = []
  const prove = () =>
    proveAddress(connect(env.DB), {
      userId,
      email,
      provider: 'google',
      subject: userId,
      now: NOW,
      clock: { now: () => LATER },
      endApps: async (_userId, made) => asked.push(made.toISOString()),
    })

  const first = await prove()
  const late = await prove()

  expect([first, late]).toEqual([{ passkeys: 0, sessions: 0, tokens: 0, apps: 3 }, null])
  expect(asked).toEqual([NOW, LATER, NOW].map((at) => at.toISOString()))
  expect(await identitiesOf(connect(env.DB), userId)).toHaveLength(1)
})
