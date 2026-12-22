import { FORMER_PERSON, newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { anonymizePerson, ERASES, formerPeople } from '../../src/identity/anonymize.ts'
import { removeMember } from '../../src/identity/people.ts'
import { stepGrantCleanups } from '../../src/oauth/grants.ts'
import { agent, ALL_SCOPES, blogPost, warmUpComark } from '../ops/support.ts'
import { newWorld, type World } from '../ops/world.ts'
import { siteDb } from '../../src/site/content.ts'
import { routed } from '../support/store.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const NOW = '2026-10-28T10:00:00.000Z'

const TRACES = {
  revisions: 'SELECT count(*) FROM revisions WHERE site_id = ?1 AND actor_user_id = ?2',
  publications: 'SELECT count(*) FROM publications WHERE site_id = ?1 AND actor_user_id = ?2',
  schedules: 'SELECT count(*) FROM schedules WHERE site_id = ?1 AND actor_user_id = ?2',
  unpublishes: 'SELECT count(*) FROM unpublishes WHERE site_id = ?1 AND actor_user_id = ?2',
  changesets: 'SELECT count(*) FROM changesets WHERE site_id = ?1 AND actor_user_id = ?2',
  requested: 'SELECT count(*) FROM reviews WHERE site_id = ?1 AND requested_by = ?2',
  decided: 'SELECT count(*) FROM reviews WHERE site_id = ?1 AND decided_by = ?2',
  planRequested: 'SELECT count(*) FROM changeset_reviews WHERE site_id = ?1 AND requested_by = ?2',
  planDecided: 'SELECT count(*) FROM changeset_reviews WHERE site_id = ?1 AND decided_by = ?2',
  comments: 'SELECT count(*) FROM review_comments WHERE site_id = ?1 AND author_id = ?2',
  changes: 'SELECT count(*) FROM site_changes WHERE site_id = ?1 AND actor_user_id = ?2',
  acted: 'SELECT count(*) FROM audit_log WHERE site_id = ?1 AND actor_user_id = ?2',
  named:
    "SELECT count(*) FROM audit_log WHERE site_id = ?1 AND target_type = 'user' AND target_id = ?2",
  assets: 'SELECT count(*) FROM assets WHERE site_id = ?1 AND created_by = ?2',
  purges: 'SELECT count(*) FROM entry_purges WHERE site_id = ?1 AND purged_by = ?2',
  releases: 'SELECT count(*) FROM releases WHERE site_id = ?1 AND created_by = ?2',
  jobs: 'SELECT count(*) FROM activation_jobs WHERE site_id = ?1 AND actor_user_id = ?2',
  operations: 'SELECT count(*) FROM operations WHERE site_id = ?1 AND actor_user_id = ?2',
  answers: 'SELECT count(*) FROM operations WHERE site_id = ?1 AND instr(result, ?2) > 0',
  agents:
    'SELECT count(*) FROM operations WHERE site_id = ?1 AND actor_user_id = ?2 AND agent_id IS NOT NULL',
  behalf: 'SELECT count(*) FROM operations WHERE site_id = ?1 AND on_behalf_of = ?2',
  claims:
    'SELECT count(*) FROM operations WHERE site_id = ?1 AND actor_user_id = ?2 AND claims IS NOT NULL',
  issued: 'SELECT count(*) FROM grants WHERE site_id = ?1 AND issued_by = ?2',
  delegated: 'SELECT count(*) FROM agent_grants WHERE site_id = ?1 AND issued_by = ?2',
  contributed:
    'SELECT count(*) FROM changeset_contributors WHERE site_id = ?1 AND actor_user_id = ?2',
  contributedWith:
    'SELECT count(*) FROM changeset_contributors WHERE site_id = ?1 AND actor_user_id = ?2 AND actor_token_id IS NOT NULL',
  contributedFor:
    'SELECT count(*) FROM changeset_contributors WHERE site_id = ?1 AND on_behalf_of = ?2',
  produced: 'SELECT count(*) FROM changeset_evidence WHERE site_id = ?1 AND producer_user_id = ?2',
  producedWith:
    'SELECT count(*) FROM changeset_evidence WHERE site_id = ?1 AND producer_user_id = ?2 AND (producer_token_id IS NOT NULL OR claims IS NOT NULL)',
  producedFor:
    'SELECT count(*) FROM changeset_evidence WHERE site_id = ?1 AND producer_on_behalf_of = ?2',
  tokens: 'SELECT count(*) FROM tokens WHERE site_id = ?1 AND user_id = ?2',
  invitations: 'SELECT count(*) FROM invitations WHERE site_id = ?1 AND user_id = ?2',
}

const KEPT = {
  'members.user_id': 'a member is refused before anything is erased',
  'grant_cleanups.user_id': 'the apps the person connected, until they are disconnected',
  'admin_sign_outs.user_id': 'the admin sign-ins the person closed, until they are disconnected',
  'grants.agent_user_id': 'the account of an agent, which is no person',
}

async function tracesOf(site: string, userId: string): Promise<Record<string, number>> {
  const db = routed(env.DB, site)
  const counts = await db.batch<Record<string, number>>(
    Object.values(TRACES).map((sql) =>
      db.prepare(sql.replace('count(*)', 'count(*) AS n')).bind(site, userId),
    ),
  )
  return Object.fromEntries(
    Object.keys(TRACES).map((name, index) => [name, counts[index]?.results[0]?.['n'] ?? -1]),
  )
}

async function seedPerson(name: string, worlds: readonly World[]) {
  const userId = newId('usr')
  const sites = worlds.map((world) => world.tenant.key)
  const tokens = sites.map(() => newId('tok'))
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, role, email, email_verified_at, created_at, updated_at) VALUES (?1, ?2, 'editor', ?4, ?3, ?3, ?3)",
    ).bind(userId, name, NOW, `${userId.toLowerCase()}@example.org`),
    env.DB.prepare(
      "INSERT INTO identities (id, user_id, provider, subject, email, created_at, updated_at) VALUES (?1, ?2, 'google', ?2, 'x@example.org', ?3, ?3)",
    ).bind(newId('idn'), userId, NOW),
    ...sites.flatMap((site, index) => [
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
      ).bind(newId('mbr'), site, userId, NOW),
      env.DB.prepare(
        `INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'At home', ?4, '["content:write"]', ?5, ?5)`,
      ).bind(tokens[index], site, userId, crypto.randomUUID(), NOW),
      env.DB.prepare(
        `INSERT INTO invitations (id, site_id, hash, role, user_id, expires_at, used_at, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'editor', ?4, ?5, ?5, ?5, ?5)`,
      ).bind(newId('inv'), site, crypto.randomUUID(), userId, NOW),
    ]),
    env.DB.prepare(
      `INSERT INTO passkeys (id, user_id, credential_id, public_key, counter, transports, label, created_at, updated_at)
        VALUES (?1, ?2, ?3, 'key', 0, '[]', 'Laptop', ?4, ?4)`,
    ).bind(newId('pky'), userId, crypto.randomUUID(), NOW),
    env.DB.prepare(
      'INSERT INTO sessions (id, user_id, hash, expires_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4, ?4)',
    ).bind(newId('ses'), userId, crypto.randomUUID(), NOW),
  ])
  const as = (world: World) =>
    agent(
      world.context({
        principal: {
          kind: 'token',
          userId,
          tokenId: tokens[worlds.indexOf(world)] ?? '',
          site: world.tenant.key,
          scopes: ALL_SCOPES,
        },
        client: { name: 'Claude Code', version: '2.1' },
      }),
    )
  return { userId, as }
}

async function leaves(site: string, owner: string, userId: string) {
  await removeMember(env.DB, { site, userId, owners: true })
  await env.DB.prepare(
    `INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, actor_user_id, target_type, target_id, created_at, updated_at)
      VALUES (?1, ?2, 'member.remove', 'ok', 'user', ?3, 'user', ?4, ?5, ?5)`,
  )
    .bind(newId('aud'), site, owner, userId, NOW)
    .run()
}

const post = (title: string, group: string) =>
  blogPost({ title, date: '2026-10-01', tags: '\n  - cloudflare', translationGroup: group })

describe('the anonymization of a former member', () => {
  it('names the former person wherever the site named them, keeps what they did, and forgets them once no site keeps them', async () => {
    const world = await newWorld(env.DB, 'anonymize')
    const site = world.tenant.key
    const owner = world.tenant.userId
    const ana = await seedPerson('Ana Former', [world])
    const as = ana.as(world)
    const created = await as.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'by-ana',
      markdown: post('By Ana', 'by-ana'),
    })
    await as.createDraft({
      collection: 'blog',
      locale: 'es',
      slug: 'de-ana',
      markdown: post('De Ana', 'by-ana'),
    })
    const published = await as.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    const updated = await as.updateDraft({
      id: created.entry?.id ?? '',
      version: published.entry?.version ?? 0,
      markdown: post('By Ana, again', 'by-ana'),
    })
    const asked = await as.requestReview({
      id: created.entry?.id ?? '',
      version: updated.entry?.version ?? 0,
    })
    await as.commentReview({ id: asked.review?.id ?? '', body: 'Ana comments.' })
    const plan = (await as.createChangeset({ title: 'Ana plans' })).changeset.id
    const theirs = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'by-the-owner',
      markdown: post('By the owner', 'by-the-owner'),
    })
    await world.agent.createDraft({
      collection: 'blog',
      locale: 'es',
      slug: 'del-dueno',
      markdown: post('Del dueño', 'by-the-owner'),
    })
    const toDecide = await world.agent.requestReview({
      id: theirs.entry?.id ?? '',
      version: theirs.entry?.version ?? 0,
    })
    await as.rejectReview({ id: toDecide.review?.id ?? '', reason: 'Not yet.' })
    const entry = created.entry?.id ?? ''
    await routed(env.DB, site).batch([
      routed(env.DB, site)
        .prepare(
          `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
          VALUES (?1, ?2, ?3, 1, 'a-hash', 'pending', ?4, ?5, ?5)`,
        )
        .bind(newId('rvw'), site, plan, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, decided_by, decided_at, decision, base_activation_seq, created_at, updated_at)
          VALUES (?1, ?2, ?3, 1, 'a-hash', 'approved', ?4, ?5, ?6, 1, 0, ?6, ?6)`,
        )
        .bind(newId('rvw'), site, plan, owner, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, acknowledged, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 1, '[]', 'user', ?5, NULL, '{"name":"Claude Code"}', ?4, ?4)`,
        )
        .bind(newId('sch'), site, entry, NOW, ana.userId),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO unpublishes (id, site_id, entry_id, unpublish_at, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 'user', ?5, NULL, '{"name":"Claude Code"}', ?4, ?4)`,
        )
        .bind(newId('unp'), site, entry, NOW, ana.userId),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO site_changes (id, site_id, version, actor_user_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, 7, ?3, '{"name":"Claude Code"}', ?4, ?4)`,
        )
        .bind(newId('sit'), site, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, actor_user_id, actor_meta, detail, ip_hash, created_at, updated_at)
          VALUES (?1, ?2, 'token.create', 'ok', 'user', ?3, '{"name":"Claude Code"}', '{"kind":"personal","label":"Ana at home"}', 'a-hash', ?4, ?4)`,
        )
        .bind(newId('aud'), site, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO assets (id, site_id, sha256, format, width, height, bytes, widths, original_format, original_bytes, alt, filename, created_by, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'image/webp', 640, 480, 1234, '[640]', 'image/png', 2345, 'A diagram', 'diagram.png', ?4, ?5, ?5)`,
        )
        .bind(newId('ast'), site, 'd'.repeat(64), ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          "INSERT INTO entry_purges (id, site_id, entry_id, purged_by, created_at, updated_at) VALUES (?1, ?2, 'ent_gone', ?3, ?4, ?4)",
        )
        .bind(newId('prg'), site, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          "INSERT INTO releases (id, site_id, seq, previous_id, kind, created_by, created_at, updated_at) VALUES (?1, ?2, 2, 'rel_genesis', 'rollback', ?3, ?4, ?4)",
        )
        .bind(newId('rel'), site, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO activation_jobs (id, site_id, changeset_id, run_at, state, write, actor_kind, actor_user_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 'scheduled', '{}', 'oauth_client', ?5, '{"name":"Claude Code"}', ?4, ?4)`,
        )
        .bind(newId('ajb'), site, plan, NOW, ana.userId),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?1, 'update_site', 'h', 'succeeded', 'updated', '{}', 'oauth_client', ?3, '{"name":"Claude Code"}', ?4, ?4)`,
        )
        .bind(newId('opn'), site, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, created_at, updated_at)
          VALUES (?1, ?2, ?1, 'publish', 'h', 'succeeded', 'published', json_object('actor', ?3), 'user', ?4, ?5, ?5)`,
        )
        .bind(newId('opn'), site, ana.userId, owner, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, actor_token_id, agent_id, claims, created_at, updated_at)
          VALUES (?1, ?2, ?1, 'create_draft', 'h', 'succeeded', 'saved', '{}', 'token', ?3, 'tok_ana', 'tok_ana', '[{"type":"model","name":"m","version":"1","issuer":"token:tok_ana"}]', ?4, ?4)`,
        )
        .bind(newId('opn'), site, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, actor_token_id, agent_id, on_behalf_of, created_at, updated_at)
          VALUES (?1, ?2, ?1, 'update_draft', 'h', 'succeeded', 'saved', '{}', 'token', ?3, 'tok_owner', 'translator', ?4, ?5, ?5)`,
        )
        .bind(newId('opn'), site, owner, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO grants (id, site_id, kind, agent_user_id, agent, issued_by, intent, scopes, expires_at, created_at, updated_at)
          VALUES (?1, ?2, 'delegation', ?3, 'Translator', ?4, 'Translate the blog', '["entries:write"]', ?5, ?5, ?5)`,
        )
        .bind(newId('agt'), site, owner, ana.userId, NOW),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO agent_grants (id, site_id, user_id, agent, hash, scopes, expires_at, kind, issued_by, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'Translator', ?4, '["entries:write"]', ?5, 'event', ?6, ?5, ?5)`,
        )
        .bind(newId('agt'), site, owner, crypto.randomUUID(), NOW, ana.userId),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO changeset_contributors (id, site_id, changeset_id, operation_id, operation, actor_kind, actor_user_id, actor_token_id, on_behalf_of, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'opn_ana', 'update_draft', 'token', ?4, 'tok_ana', NULL, ?6, ?6),
            (?7, ?2, ?3, 'opn_for_ana', 'update_draft', 'token', ?5, 'tok_owner', ?4, ?6, ?6)`,
        )
        .bind(newId('ctb'), site, plan, ana.userId, owner, NOW, newId('ctb')),
      routed(env.DB, site)
        .prepare(
          `INSERT INTO changeset_evidence (id, site_id, changeset_id, generation, hash, activation_seq, definition_version, build, "check", verdict, findings, coverage, complete, claims, operation_id, producer_kind, producer_user_id, producer_token_id, producer_on_behalf_of, created_at, updated_at)
          VALUES (?1, ?2, ?3, 0, 'h', 0, 0, '{}', 'links', 'pass', '[]', '[]', 1, '[{"type":"model","name":"m","version":"1","issuer":"token:tok_ana"}]', 'opn_ana', 'agent', ?4, 'tok_ana', NULL, ?6, ?6),
            (?7, ?2, ?3, 0, 'h', 0, 0, '{}', 'links', 'pass', '[]', '[]', 1, NULL, 'opn_for_ana', 'agent', ?5, 'tok_owner', ?4, ?6, ?6)`,
        )
        .bind(newId('evd'), site, plan, ana.userId, owner, NOW, newId('evd')),
    ])
    const markdown = () =>
      routed(env.DB, site)
        .prepare(
          'SELECT markdown, actor_user_id, actor_token_id, actor_meta FROM revisions WHERE site_id = ?1 AND entry_id = ?2 ORDER BY created_at, id',
        )
        .bind(site, entry)
        .all()
    const requestedBy = () =>
      routed(env.DB, site)
        .prepare(
          "SELECT kind, json_extract(payload, '$.review.requestedBy') AS requestedBy FROM outbox WHERE site_id = ?1 AND kind LIKE 'review.%' ORDER BY kind, json_extract(payload, '$.review.id') = ?2 DESC",
        )
        .bind(site, asked.review?.id ?? '')
        .all()
    const before = await tracesOf(site, ana.userId)
    const written = (await markdown()).results.map((row) => row['markdown'])
    const named = await requestedBy()

    const asMember = await anonymizePerson(env, {
      site,
      userId: ana.userId,
      now: NOW,
    })
    const whileMember = await tracesOf(site, ana.userId)
    const listedWhileMember = await formerPeople(env.DB, site)
    await leaves(site, owner, ana.userId)
    const listed = await formerPeople(env.DB, site)
    const outcome = await anonymizePerson(env, {
      site,
      userId: ana.userId,
      now: NOW,
    })
    const again = await anonymizePerson(env, {
      site,
      userId: ana.userId,
      now: NOW,
    })

    expect(before).toEqual({
      revisions: 3,
      publications: 1,
      schedules: 1,
      unpublishes: 1,
      changesets: 1,
      requested: 1,
      decided: 1,
      planRequested: 1,
      planDecided: 1,
      comments: 1,
      changes: 1,
      acted: 1,
      named: 0,
      assets: 1,
      purges: 1,
      releases: 1,
      jobs: 1,
      operations: 2,
      answers: 1,
      agents: 1,
      behalf: 1,
      claims: 1,
      issued: 1,
      delegated: 1,
      contributed: 1,
      contributedWith: 1,
      contributedFor: 1,
      produced: 1,
      producedWith: 1,
      producedFor: 1,
      tokens: 1,
      invitations: 1,
    })
    expect(named.results).toEqual([
      { kind: 'review.decided', requestedBy: 'Owner' },
      { kind: 'review.requested', requestedBy: 'Ana Former' },
      { kind: 'review.requested', requestedBy: 'Owner' },
    ])
    expect([asMember, whileMember, listedWhileMember]).toEqual(['member', before, []])
    expect(listed).toEqual([{ id: ana.userId, name: 'Ana Former' }])
    expect([outcome, again]).toEqual(['gone', 'not_found'])
    expect(await tracesOf(site, ana.userId)).toEqual(
      Object.fromEntries(Object.keys(TRACES).map((name) => [name, 0])),
    )
    expect(await tracesOf(site, FORMER_PERSON)).toEqual({
      ...before,
      named: 1,
      answers: 0,
      agents: 0,
      claims: 0,
      delegated: 0,
      contributedWith: 0,
      producedWith: 0,
      tokens: 0,
      invitations: 0,
    })
    expect(
      (
        await routed(env.DB, site)
          .prepare(
            'SELECT state, actor_token_id, actor_meta FROM activation_jobs WHERE site_id = ?1',
          )
          .bind(site)
          .all()
      ).results,
    ).toEqual([{ state: 'cancelled', actor_token_id: null, actor_meta: null }])
    expect(
      (
        await routed(env.DB, site)
          .prepare(
            "SELECT name, agent_id, on_behalf_of FROM operations WHERE site_id = ?1 AND name IN ('create_draft', 'update_draft') ORDER BY name",
          )
          .bind(site)
          .all()
      ).results,
    ).toEqual([
      { name: 'create_draft', agent_id: null, on_behalf_of: null },
      { name: 'update_draft', agent_id: 'translator', on_behalf_of: FORMER_PERSON },
    ])
    expect((await markdown()).results).toEqual(
      written.map((text) => ({
        markdown: text,
        actor_user_id: FORMER_PERSON,
        actor_token_id: null,
        actor_meta: null,
      })),
    )
    expect((await requestedBy()).results).toEqual([
      { kind: 'review.decided', requestedBy: 'Owner' },
      { kind: 'review.requested', requestedBy: null },
      { kind: 'review.requested', requestedBy: 'Owner' },
    ])
    expect({
      d1: await env.DB.prepare(
        `SELECT (SELECT detail FROM audit_log WHERE site_id = ?1 AND action = 'token.create') AS detail,
                (SELECT count(*) FROM audit_log WHERE site_id = ?1 AND (ip_hash IS NOT NULL OR actor_meta IS NOT NULL) AND actor_user_id = ?3) AS identifying,
                (SELECT count(*) FROM site_changes WHERE site_id = ?1 AND actor_meta IS NOT NULL) AS changeMeta,
                (SELECT count(*) FROM users WHERE id = ?2) AS users,
                (SELECT count(*) FROM passkeys WHERE user_id = ?2) AS passkeys,
                (SELECT count(*) FROM sessions WHERE user_id = ?2) AS sessions,
                (SELECT count(*) FROM identities WHERE user_id = ?2) AS identities,
                (SELECT name FROM users WHERE id = ?3) AS former,
                (SELECT count(*) FROM anonymizations) AS open`,
      )
        .bind(site, ana.userId, FORMER_PERSON)
        .first(),
      site: await siteDb(env, site)
        .prepare(
          `SELECT (SELECT count(*) FROM reviews WHERE site_id = ?1 AND requested_meta IS NOT NULL AND requested_by = ?2) AS requestedMeta,
                (SELECT count(*) FROM reviews WHERE site_id = ?1 AND requested_by_name IS NOT NULL AND requested_by = ?2) AS requestedName,
                (SELECT count(*) FROM review_comments WHERE site_id = ?1 AND author_meta IS NOT NULL) AS commentMeta,
                (SELECT count(*) FROM anonymizations) AS open`,
        )
        .bind(site, FORMER_PERSON)
        .first(),
    }).toEqual({
      d1: {
        detail: '{"kind":"personal"}',
        identifying: 0,
        changeMeta: 0,
        users: 0,
        passkeys: 0,
        sessions: 0,
        identities: 0,
        former: 'Former member',
        open: 0,
      },
      site: { requestedMeta: 0, requestedName: 0, commentMeta: 0, open: 0 },
    })
    expect(await formerPeople(env.DB, site)).toEqual([])
  })

  it('keeps a person another site still has, and nothing of that site changes', async () => {
    const world = await newWorld(env.DB, 'anonymize-here')
    const elsewhere = await newWorld(env.DB, 'anonymize-there')
    const site = world.tenant.key
    const other = elsewhere.tenant.key
    const bea = await seedPerson('Bea Both', [world, elsewhere])
    await bea.as(world).createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'by-bea-here',
      markdown: post('By Bea here', 'by-bea-here'),
    })
    await bea.as(elsewhere).createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'by-bea-there',
      markdown: post('By Bea there', 'by-bea-there'),
    })
    await leaves(site, world.tenant.userId, bea.userId)
    const there = await tracesOf(other, bea.userId)

    const outcome = await anonymizePerson(env, {
      site,
      userId: bea.userId,
      now: NOW,
    })
    const elsewhereOutcome = await anonymizePerson(env, {
      site: other,
      userId: bea.userId,
      now: NOW,
    })

    expect([outcome, elsewhereOutcome]).toEqual(['anonymized', 'member'])
    expect(await tracesOf(site, bea.userId)).toEqual(
      Object.fromEntries(Object.keys(TRACES).map((name) => [name, 0])),
    )
    expect(await tracesOf(other, bea.userId)).toEqual(there)
    expect(there).toMatchObject({ revisions: 1, tokens: 1, invitations: 1 })
    expect(
      await env.DB.prepare(
        `SELECT (SELECT name FROM users WHERE id = ?1) AS name,
                (SELECT email IS NOT NULL FROM users WHERE id = ?1) AS email,
                (SELECT count(*) FROM passkeys WHERE user_id = ?1) AS passkeys,
                (SELECT count(*) FROM sessions WHERE user_id = ?1) AS sessions,
                (SELECT count(*) FROM identities WHERE user_id = ?1) AS identities`,
      )
        .bind(bea.userId)
        .first(),
    ).toEqual({ name: 'Bea Both', email: 1, passkeys: 1, sessions: 1, identities: 1 })
  })

  it.each([
    ['ends the disconnecting of its own site only', 'cleanup-own', [0, 1, 2], 6],
    ['ends that of every site once the person is gone', 'cleanup-all', [1, 2, 0], 2],
  ])('%s', async (_, name, order, lists) => {
    for (let step = 0; step < 20; step++) await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    const worlds = [
      await newWorld(env.DB, `${name}-1`),
      await newWorld(env.DB, `${name}-2`),
      await newWorld(env.DB, `${name}-3`),
    ]
    const dee = await seedPerson('Dee Everywhere', worlds)
    const outcomes: string[] = []
    for (const [at, world] of worlds.entries()) {
      await leaves(world.tenant.key, world.tenant.userId, dee.userId)
      outcomes.push(
        await anonymizePerson(env, { site: world.tenant.key, userId: dee.userId, now: NOW }),
      )
      await env.DB.prepare('UPDATE grant_cleanups SET created_at = ?1 WHERE site_id = ?2')
        .bind(`2026-10-28T0${order[at]}:00:00.000Z`, world.tenant.key)
        .run()
    }
    let listed = 0
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key)
        if (typeof value !== 'function') return value
        if (key !== 'list') return value.bind(target)
        return (options: KVNamespaceListOptions) => {
          if (options.prefix === `grant:${dee.userId}:`) listed += 1
          return target.list(options)
        }
      },
    })

    for (let step = 0; step < 6; step++) await stepGrantCleanups(env.DB, kv, NOW)

    expect(outcomes).toEqual(['anonymized', 'anonymized', 'gone'])
    expect(listed).toBe(lists)
    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM grant_cleanups').first<number>('n'),
    ).toBe(0)
  })

  it('hands the cron no disconnecting when the person comes back while D1 anonymizes them', async () => {
    const world = await newWorld(env.DB, 'cleanup-back')
    const site = world.tenant.key
    const eli = await seedPerson('Eli Back', [world])
    await leaves(site, world.tenant.userId, eli.userId)
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        if (name === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            await db
              .prepare(
                "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES ('mbr_eli_back', ?1, ?2, 'editor', ?3, ?3)",
              )
              .bind(site, eli.userId, NOW)
              .run()
            return db.batch(statements)
          }
        }
        const value: unknown = Reflect.get(db, name)
        return typeof value === 'function' ? value.bind(db) : value
      },
    })

    await anonymizePerson({ ...env, DB }, { site, userId: eli.userId, now: NOW })

    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM grant_cleanups WHERE user_id = ?1')
        .bind(eli.userId)
        .first<number>('n'),
    ).toBe(0)
  })

  it('starts the search for apps over when a second anonymization lands on one under way', async () => {
    for (let step = 0; step < 20; step++) await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    const world = await newWorld(env.DB, 'cleanup-twice')
    const site = world.tenant.key
    const fay = await seedPerson('Fay Twice', [world])
    await leaves(site, world.tenant.userId, fay.userId)
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        const value: unknown = Reflect.get(db, name)
        if (name !== 'prepare' || typeof value !== 'function') {
          return typeof value === 'function' ? value.bind(db) : value
        }
        return (query: string) => {
          if (!query.includes(' AS member,')) return db.prepare(query)
          return {
            bind: (...args: unknown[]) => ({
              first: async () => {
                const found: unknown = await db
                  .prepare(query)
                  .bind(...args)
                  .first()
                await gate
                return found
              },
            }),
          }
        }
      },
    })
    const where = () =>
      env.DB.prepare('SELECT id, cursor, pass FROM grant_cleanups WHERE user_id = ?1')
        .bind(fay.userId)
        .first<{ id: string; cursor: string | null; pass: number }>()

    let pages = 0
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key)
        if (typeof value !== 'function') return value
        if (key !== 'list') return value.bind(target)
        return async (options: KVNamespaceListOptions) => {
          pages += 1
          if (pages === 1) return target.list(options)
          return {
            keys: [],
            list_complete: false,
            cursor: 'past-the-first-page',
            cacheStatus: null,
          }
        }
      },
    })

    const second = anonymizePerson({ ...env, DB }, { site, userId: fay.userId, now: NOW })
    await anonymizePerson(env, { site, userId: fay.userId, now: NOW })
    await stepGrantCleanups(env.DB, kv, NOW)
    await stepGrantCleanups(env.DB, kv, NOW)
    const first = await where()
    open()
    await second
    const again = await where()

    expect([
      first?.cursor,
      first?.pass,
      again?.cursor,
      again?.pass,
      again?.id === first?.id,
    ]).toEqual(['past-the-first-page', 1, null, 0, false])
  })

  it('forgets a person whose preview link nobody opened, and the entry they had open', async () => {
    const world = await newWorld(env.DB, 'anonymize-preview')
    const elsewhere = await newWorld(env.DB, 'anonymize-presence')
    const site = world.tenant.key
    const ana = await seedPerson('Ana Former', [world])
    const bea = await seedPerson('Bea Both', [world, elsewhere])
    const cal = await seedPerson('Cal Linked', [world])
    const link = (person: string, at = site) =>
      env.DB.prepare(
        `INSERT INTO preview_grants (id, site_id, entry_id, generation, origin, hash, expires_at, created_by, created_at, updated_at)
          VALUES (?1, ?2, 'ent_x', 1, 'https://site.example', ?1, ?4, ?3, ?4, ?4)`,
      ).bind(newId('pvg'), at, person, NOW)
    const open = (person: string, at = site) =>
      env.DB.prepare(
        `INSERT INTO presence (id, site_id, entry_id, user_id, seen_at, created_at, updated_at)
          VALUES (?1, ?2, 'ent_x', ?3, ?4, ?4, ?4)`,
      ).bind(newId('prs'), at, person, NOW)
    await env.DB.batch([
      link(ana.userId),
      link(bea.userId),
      link(cal.userId, elsewhere.tenant.key),
      open(ana.userId),
      open(bea.userId),
      open(bea.userId, elsewhere.tenant.key),
    ])
    const opened = async () => {
      const { results } = await env.DB.prepare(
        'SELECT site_id AS at FROM presence WHERE user_id IN (?1, ?2) ORDER BY at',
      )
        .bind(ana.userId, bea.userId)
        .all<{ at: string }>()
      return results.map(({ at }) => at)
    }
    await leaves(site, world.tenant.userId, cal.userId)
    await leaves(site, world.tenant.userId, ana.userId)
    await leaves(site, world.tenant.userId, bea.userId)

    const of = ({ userId }: { userId: string }) => anonymizePerson(env, { site, userId, now: NOW })
    expect([await of(ana), await opened()]).toEqual(['gone', [elsewhere.tenant.key, site].sort()])
    expect([await of(bea), await opened()]).toEqual(['anonymized', [elsewhere.tenant.key]])
    expect(await of(cal)).toBe('gone')
    expect(
      await env.DB.prepare(
        `SELECT (SELECT count(*) FROM preview_grants WHERE site_id = ?1) AS links,
                (SELECT count(*) FROM presence WHERE site_id = ?1) AS open`,
      )
        .bind(site)
        .first(),
    ).toEqual({ links: 0, open: 0 })
  })

  it('keeps the person listed when D1 fails, so the owner asks again', async () => {
    const world = await newWorld(env.DB, 'anonymize-again')
    const site = world.tenant.key
    const ana = await seedPerson('Ana Former', [world])
    await leaves(site, world.tenant.userId, ana.userId)
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        if (name === 'prepare') {
          return (query: string) =>
            db.prepare(
              query.startsWith('DELETE FROM users') ? 'INSERT INTO users (id) VALUES (?1)' : query,
            )
        }
        const value: unknown = Reflect.get(db, name)
        return typeof value === 'function' ? value.bind(db) : value
      },
    })

    await expect(
      anonymizePerson({ ...env, DB }, { site, userId: ana.userId, now: NOW }),
    ).rejects.toThrow('NOT NULL')
    expect((await formerPeople(env.DB, site)).map(({ id }) => id)).toEqual([ana.userId])
    expect(await anonymizePerson(env, { site, userId: ana.userId, now: NOW })).toBe('gone')
  })

  it('erases every column of D1 and of a site that names a person', async () => {
    const world = await newWorld(env.DB, 'anonymize-columns')
    const person = /(^|_)user_id$|_by$|^author_id$|on_behalf_of$/
    const named = async (db: Pick<D1Database, 'prepare'>) => {
      const { results } = await db
        .prepare(
          `SELECT t.name AS held, c.name AS col FROM sqlite_master AS t, pragma_table_info(t.name) AS c
            WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite*' AND t.name NOT GLOB '_cf*'`,
        )
        .all<{ held: string; col: string }>()
      return results.filter(({ col }) => person.test(col))
    }
    const outer = (statement: string): string => {
      const flat = statement.replace(/\(([^()]*)\)/g, (_, inner: string) =>
        /\bSELECT\b/.test(inner) ? ' ' : ` ${inner} `,
      )
      return flat === statement ? flat.trim() : outer(flat)
    }
    const columns = [...(await named(env.DB)), ...(await named(siteDb(env, world.tenant.key)))]
    const missed = columns.filter(
      ({ held, col }) =>
        !ERASES.some((statement) => {
          const [written = ''] = statement.trim().split(/\bWHERE\b/)
          return (
            new RegExp(`^UPDATE ${held}\\b[^]*\\bSET\\b[^]*\\b${col} = `).test(written) ||
            new RegExp(`^DELETE FROM ${held}\\b[^]*\\b${col} = `).test(outer(statement))
          )
        }),
    )

    expect(columns.length).toBeGreaterThan(30)
    expect(missed.map(({ held, col }) => `${held}.${col}`)).toEqual(Object.keys(KEPT))
  })

  it('hands the open uploads of the person to the cron, which aborts their parts in R2', async () => {
    const world = await newWorld(env.DB, 'anonymize-uploads')
    const site = world.tenant.key
    const cy = await seedPerson('Cy Uploads', [world])
    const later = '2026-10-29T10:00:00.000Z'
    await routed(env.DB, site)
      .prepare(
        `INSERT INTO uploads (id, site_id, key, multipart_id, filename, alt, bytes, part_bytes, created_by, expires_at, created_at, updated_at)
        VALUES (?5, ?1, 'uploads/x', 'mp', 'a.mp4', 'A', 6000000, 5242880, ?2, ?3, ?4, ?4)`,
      )
      .bind(site, cy.userId, later, NOW, newId('upl'))
      .run()
    await leaves(site, world.tenant.userId, cy.userId)

    expect(await anonymizePerson(env, { site, userId: cy.userId, now: NOW })).toBe('gone')
    expect(
      await routed(env.DB, site)
        .prepare('SELECT created_by, expires_at FROM uploads WHERE site_id = ?1')
        .bind(site)
        .all(),
    ).toMatchObject({ results: [{ created_by: FORMER_PERSON, expires_at: NOW }] })
  })

  it('keeps a person another site has as a member, or whom its activity log names, as actor or as target', async () => {
    const world = await newWorld(env.DB, 'anonymize-logged')
    const elsewhere = await newWorld(env.DB, 'anonymize-logging')
    const site = world.tenant.key
    const cleo = await seedPerson('Cleo Logged', [world])
    const dan = await seedPerson('Dan Named', [world])
    const fay = await seedPerson('Fay Member', [world])
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, actor_user_id, created_at, updated_at) VALUES (?1, ?2, 'publish', 'ok', 'user', ?3, ?4, ?4)",
      ).bind(newId('aud'), elsewhere.tenant.key, cleo.userId, NOW),
      env.DB.prepare(
        "INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, target_type, target_id, created_at, updated_at) VALUES (?1, ?2, 'member.role', 'ok', 'user', 'user', ?3, ?4, ?4)",
      ).bind(newId('aud'), elsewhere.tenant.key, dan.userId, NOW),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
      ).bind(newId('mbr'), elsewhere.tenant.key, fay.userId, NOW),
    ])
    await leaves(site, world.tenant.userId, cleo.userId)
    await leaves(site, world.tenant.userId, dan.userId)
    await leaves(site, world.tenant.userId, fay.userId)

    expect([
      await anonymizePerson(env, { site, userId: cleo.userId, now: NOW }),
      await anonymizePerson(env, { site, userId: dan.userId, now: NOW }),
      await anonymizePerson(env, { site, userId: fay.userId, now: NOW }),
    ]).toEqual(['anonymized', 'anonymized', 'anonymized'])
    expect(
      (
        await env.DB.prepare('SELECT name FROM users WHERE id IN (?1, ?2, ?3) ORDER BY name')
          .bind(cleo.userId, dan.userId, fay.userId)
          .all()
      ).results,
    ).toEqual([{ name: 'Cleo Logged' }, { name: 'Dan Named' }, { name: 'Fay Member' }])
  })

  it('leaves alone a person who came back, and one the log names but who never left', async () => {
    const world = await newWorld(env.DB, 'anonymize-back')
    const site = world.tenant.key
    const owner = world.tenant.userId
    const eve = await seedPerson('Eve Back', [world])
    const zed = await seedPerson('Zed Stranger', [])
    await leaves(site, owner, eve.userId)
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
      ).bind(newId('mbr'), site, eve.userId, NOW),
      ...(
        [
          ['member.remove', 'failed', 'user'],
          ['member.role', 'ok', 'user'],
          ['member.remove', 'ok', 'invitation'],
        ] as const
      ).map(([action, outcome, type]) =>
        env.DB.prepare(
          'INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, actor_user_id, target_type, target_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)',
        ).bind(newId('aud'), site, action, outcome, 'user', owner, type, zed.userId, NOW),
      ),
    ])
    const before = await tracesOf(site, eve.userId)

    expect(await formerPeople(env.DB, site)).toEqual([])
    expect([
      await anonymizePerson(env, { site, userId: eve.userId, now: NOW }),
      await anonymizePerson(env, { site, userId: zed.userId, now: NOW }),
    ]).toEqual(['member', 'not_found'])
    expect(await tracesOf(site, eve.userId)).toEqual(before)
    expect(before).toMatchObject({ tokens: 1, invitations: 1, named: 1 })
  })
})
