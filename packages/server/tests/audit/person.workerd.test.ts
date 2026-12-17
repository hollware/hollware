import { newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import { createAuditLog, personActor } from '../../src/audit/log.ts'
import { writeForPerson } from '../../src/audit/person.ts'
import { siteKey } from '../db/support.ts'

const NOW = '2026-10-12T18:30:00.000Z'

it('tells every site of a person what they did in one request to D1', async () => {
  const userId = newId('usr')
  const sites = ['audit-person-a', 'audit-person-b', 'audit-person-gone'].map(siteKey)
  await env.DB.batch([
    ...sites.map((site) =>
      env.DB.prepare('INSERT INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)').bind(
        site,
        NOW,
      ),
    ),
    env.DB.prepare(
      "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Ana', 'editor', ?2, ?2)",
    ).bind(userId, NOW),
    ...sites.map((site) =>
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
      ).bind(`mem_${site}`, site, userId, NOW),
    ),
  ])
  let batches = 0
  const log = createAuditLog({
    db: {
      prepare: (query) => env.DB.prepare(query),
      batch: (statements) => {
        batches += 1
        return env.DB.batch(statements)
      },
    },
    actor: personActor(userId),
    requestId: null,
    address: null,
    master: undefined,
    now: () => new Date(NOW),
    log: () => {},
  })

  await writeForPerson(
    env.DB,
    log,
    async (key) =>
      key === sites[2] ? undefined : { key, audit: { ipAddresses: 'off', retentionDays: null } },
    userId,
    { action: 'session.sign_in', outcome: 'ok' },
  )

  const { results } = await env.DB.prepare(
    'SELECT site_id FROM audit_log WHERE actor_user_id = ?1 ORDER BY site_id',
  )
    .bind(userId)
    .all()
  expect(results).toEqual([{ site_id: sites[0] }, { site_id: sites[1] }])
  expect(batches).toBe(1)
})
