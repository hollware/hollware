import { HollwareError, newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'

import { createAgent } from '../src/http/agents-api.ts'
import { siteDb } from '../src/site/content.ts'
import { fixedClock, newRevision, seedOwner, siteKey } from './db/support.ts'
import { adminPerson, call } from './http/admin-session.ts'
import { boot, NOW, SITE_KEY } from './http/support.ts'
import { storeOf } from './support/store.ts'

vi.setConfig({ testTimeout: 60_000 })

const AT = '2026-12-14T10:00:00.000Z'

const COUNT = (n: number) =>
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})`

async function refusal(answer: Promise<unknown>): Promise<unknown> {
  try {
    return { answered: await answer }
  } catch (error) {
    if (!(error instanceof HollwareError)) throw error
    return { code: error.code, message: error.message, fix: error.fix }
  }
}

async function siteWithStore() {
  const owner = await seedOwner(env.DB, siteKey('limits'))
  await env.DB.prepare("UPDATE sites SET definition = '{}', version = 1 WHERE id = ?1")
    .bind(owner.site)
    .run()
  const store = storeOf(env.DB, fixedClock(AT).clock)
  return { owner, store, sql: siteDb(env, owner.site) }
}

describe('the hard limits of a site, in the database that holds the rows', () => {
  it('keeps 100 delegation grants active, past which none is issued, while expired, revoked and event grants are not counted', async () => {
    const { owner, store, sql } = await siteWithStore()
    const grant = (id: string, kind: 'event' | 'delegation' = 'delegation') => ({
      id,
      kind,
      agentUserId: 'usr_agent',
      agent: 'translator',
      issuedBy: kind === 'event' ? null : owner.actor.userId,
      intent: null,
      scopes: ['entries:write'],
      collections: null,
      paths: null,
      expiresAt: '2026-12-15T10:00:00.000Z',
      budget: { operations: null, revisions: null, bytes: null },
      issuedAt: AT,
    })
    await sql
      .prepare(
        `${COUNT(101)} INSERT INTO grants (id, site_id, kind, agent_user_id, agent, scopes, expires_at, revoked_at, created_at, updated_at)
          SELECT 'agt_' || i, ?1, 'delegation', 'usr_agent', 'translator', '[]',
            CASE WHEN i = 100 THEN ?2 ELSE '2026-12-15T10:00:00.000Z' END,
            CASE WHEN i = 101 THEN ?2 ELSE NULL END, ?2, ?2 FROM n`,
      )
      .bind(owner.site, AT)
      .run()

    await store.recordGrant(owner.site, grant('agt_last'))
    const more = await refusal(store.recordGrant(owner.site, grant('agt_more')))
    await store.recordGrant(owner.site, grant('agt_event', 'event'))

    expect(more).toEqual({
      code: 'limit_reached',
      message: 'A site holds at most 100 active grants.',
      fix: 'Revoke a grant the site no longer needs, or wait for one to expire.',
    })
    expect(
      await sql
        .prepare(
          "SELECT count(*) AS n FROM grants WHERE site_id = ?1 AND id IN ('agt_last', 'agt_more', 'agt_event')",
        )
        .bind(owner.site)
        .first('n'),
    ).toBe(2)
  })

  it('keeps a ChangeSet at 1,000 entries, while an entry it holds is still written', async () => {
    const { owner, store, sql } = await siteWithStore()
    const changeset = await store.createChangeset(owner.site, { title: 'Big', actor: owner.actor })
    await sql
      .prepare(
        `${COUNT(1000)} INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev, slug_path, created_at, updated_at)
          SELECT 'ent_' || i, ?1, 'docs', 'en', 's' || i, 'draft', 1, 'rev_' || i, 's' || i, ?2, ?2 FROM n`,
      )
      .bind(owner.site, AT)
      .run()
    await sql
      .prepare(
        `${COUNT(1000)} INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, created_at, updated_at)
          SELECT 'csi_' || i, ?1, ?2, 'ent_' || i, 1, ?3, ?3 FROM n`,
      )
      .bind(owner.site, changeset.id, AT)
      .run()

    const more = await refusal(
      store.createEntryIn(owner.site, changeset.id, {
        collection: 'docs',
        locale: 'en',
        slug: 'one-more',
        translationGroup: null,
        revision: newRevision(owner.actor),
      }),
    )
    const held = await sql
      .prepare(
        `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, created_at, updated_at)
          VALUES ('csi_again', ?1, ?2, 'ent_7', 2, ?3, ?3)
          ON CONFLICT (site_id, changeset_id, entry_id) DO UPDATE SET version = excluded.version`,
      )
      .bind(owner.site, changeset.id, AT)
      .run()

    expect(more).toEqual({
      code: 'limit_reached',
      message: 'A ChangeSet holds at most 1000 entries.',
      fix: 'Activate or split the ChangeSet, then make the rest of the change in a new one.',
    })
    expect(held.meta.changes).toBe(1)
  })

  it('keeps 200 ChangeSets open in a site, and one over that still closes', async () => {
    const { owner, store, sql } = await siteWithStore()
    await sql
      .prepare(
        `${COUNT(201)} INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, abandoned_at, created_at, updated_at)
          SELECT 'chs_' || i, ?1, 'Old', 'abandoned', 'user', ?2, ?3, ?3, ?3 FROM n`,
      )
      .bind(owner.site, owner.actor.userId, AT)
      .run()
    await sql
      .prepare(
        "UPDATE changesets SET status = 'open', abandoned_at = NULL WHERE site_id = ?1 AND id <> 'chs_201'",
      )
      .bind(owner.site)
      .run()

    const at200 = await refusal(
      store.createChangeset(owner.site, { title: 'New', actor: owner.actor }),
    )
    await sql
      .prepare("UPDATE changesets SET status = 'open', abandoned_at = NULL WHERE id = 'chs_201'")
      .run()
    const closed = await store.abandonChangeset(owner.site, 'chs_201')
    await store.abandonChangeset(owner.site, 'chs_200')
    const opened = await store.createChangeset(owner.site, { title: 'Room', actor: owner.actor })

    expect(at200).toEqual({
      code: 'limit_reached',
      message: 'A site keeps at most 200 ChangeSets open.',
      fix: 'Activate or abandon an open ChangeSet, then create the new one.',
    })
    expect(closed?.status).toBe('abandoned')
    expect(opened.status).toBe('open')
  })

  it('keeps 50 personal tokens per member that are neither revoked nor expired, and counts no read token', async () => {
    const site = siteKey('tokens')
    const owner = await seedOwner(env.DB, site)
    const insert = (id: string, kind: string, expires: string | null, revoked: string | null) =>
      env.DB.prepare(
        `INSERT INTO tokens (id, site_id, user_id, label, hash, kind, scopes, expires_at, revoked_at, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'x', ?1, ?4, '[]', ?5, ?6, ?7, ?7)`,
      ).bind(id, site, owner.actor.userId, kind, expires, revoked, AT)
    await env.DB.batch([
      ...Array.from({ length: 47 }, (_, i) => insert(`tok_a${i}`, 'personal', null, null)),
      insert('tok_revoked', 'personal', null, AT),
      insert('tok_expired', 'personal', '2026-12-14T09:59:59.000Z', null),
      insert('tok_read', 'read', null, null),
      insert('tok_b1', 'personal', '2026-12-14T10:00:01.000Z', null),
    ])

    const fiftieth = await insert('tok_b2', 'personal', null, null).run()
    const fiftyFirst = await insert('tok_b3', 'personal', null, null)
      .run()
      .catch((error: unknown) => String(error))
    const read = await insert('tok_read2', 'read', null, null).run()

    expect(fiftieth.success).toBe(true)
    expect(fiftyFirst).toContain('hollware: limit_reached tokens')
    expect(read.success).toBe(true)
  })

  it('keeps 50 agents in a site, whatever adds them, and never limits people', async () => {
    const site = siteKey('agents')
    await seedOwner(env.DB, site)
    const agent = (id: string) => [
      env.DB.prepare(
        "INSERT INTO users (id, name, role, kind, created_at, updated_at) VALUES (?1, ?1, 'reviewer', 'agent', ?2, ?2)",
      ).bind(id, AT),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
      ).bind(newId('mbr'), site, id, AT),
    ]
    await env.DB.batch(Array.from({ length: 49 }, (_, i) => agent(`usr_agent${i}`)).flat())

    const fiftieth = await createAgent(env.DB, { site, name: 'fiftieth', now: AT }, {})
    const fiftyFirst = await createAgent(env.DB, { site, name: 'one-more', now: AT }, {})
    const person = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, role, created_at, updated_at) VALUES ('usr_person51', 'P', 'reviewer', ?1, ?1)",
      ).bind(AT),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, 'usr_person51', 'author', ?3, ?3)",
      ).bind(newId('mbr'), site, AT),
    ])
    const left = await env.DB.prepare(
      "SELECT count(*) AS n FROM users WHERE name = 'one-more' AND kind = 'agent'",
    ).first<number>('n')

    expect(fiftieth.status).toBe(201)
    expect(fiftyFirst.status).toBe(409)
    expect(await fiftyFirst.json()).toEqual({
      code: 'limit_reached',
      message: 'A site has at most 50 agents.',
      fix: 'Remove an agent the site no longer needs, then add the new one.',
    })
    expect(left).toBe(0)
    expect(person.every((result) => result.success)).toBe(true)
  })

  it('answers limit_reached when the admin makes the 51st token of an agent', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const made = await (
      await call(worker, owner.access, '/v1/admin/agents', { name: 'many-tokens' })
    ).json<{ id: string }>()
    await env.DB.batch(
      Array.from({ length: 50 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, created_at, updated_at)
            VALUES (?1, ?2, ?3, 'x', ?1, '[]', ?4, ?4)`,
        ).bind(`tok_many${i}`, SITE_KEY, made.id, NOW),
      ),
    )

    const answer = await call(worker, owner.access, '/v1/admin/tokens', {
      label: 'One more',
      scopes: ['content:read'],
      member: made.id,
    })

    expect(answer.status).toBe(409)
    expect(await answer.json()).toEqual({
      code: 'limit_reached',
      message: 'A member holds at most 50 personal tokens that have not expired or been revoked.',
      fix: 'Revoke a token the member no longer uses, then create the new one.',
    })
  })
})
