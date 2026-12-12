import { FORMER_PERSON, newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { anonymizePerson, formerPeople } from '../../src/identity/anonymize.ts'
import { removeMember } from '../../src/identity/people.ts'
import { siteDb } from '../../src/site/content.ts'
import { moveSite } from '../../src/site/move.ts'
import { retireCopy } from '../../src/site/retire.ts'
import { agent, ALL_SCOPES, blogPost, warmUpComark } from '../ops/support.ts'
import { newWorld, type World } from '../ops/world.ts'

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
  tokens: 'SELECT count(*) FROM tokens WHERE site_id = ?1 AND user_id = ?2',
  invitations: 'SELECT count(*) FROM invitations WHERE site_id = ?1 AND user_id = ?2',
}

async function tracesOf(site: string, userId: string): Promise<Record<string, number>> {
  const counts = await env.DB.batch<Record<string, number>>(
    Object.values(TRACES).map((sql) =>
      env.DB.prepare(sql.replace('count(*)', 'count(*) AS n')).bind(site, userId),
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
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
          VALUES (?1, ?2, ?3, 1, 'a-hash', 'pending', ?4, ?5, ?5)`,
      ).bind(newId('rvw'), site, plan, ana.userId, NOW),
      env.DB.prepare(
        `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, decided_by, decided_at, decision, base_activation_seq, created_at, updated_at)
          VALUES (?1, ?2, ?3, 1, 'a-hash', 'approved', ?4, ?5, ?6, 1, 0, ?6, ?6)`,
      ).bind(newId('rvw'), site, plan, owner, ana.userId, NOW),
      env.DB.prepare(
        `INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, acknowledged, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 1, '[]', 'user', ?5, NULL, '{"name":"Claude Code"}', ?4, ?4)`,
      ).bind(newId('sch'), site, entry, NOW, ana.userId),
      env.DB.prepare(
        `INSERT INTO unpublishes (id, site_id, entry_id, unpublish_at, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 'user', ?5, NULL, '{"name":"Claude Code"}', ?4, ?4)`,
      ).bind(newId('unp'), site, entry, NOW, ana.userId),
      env.DB.prepare(
        `INSERT INTO site_changes (id, site_id, version, actor_user_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, 7, ?3, '{"name":"Claude Code"}', ?4, ?4)`,
      ).bind(newId('sit'), site, ana.userId, NOW),
      env.DB.prepare(
        `INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, actor_user_id, actor_meta, detail, ip_hash, created_at, updated_at)
          VALUES (?1, ?2, 'token.create', 'ok', 'user', ?3, '{"name":"Claude Code"}', '{"kind":"personal","label":"Ana at home"}', 'a-hash', ?4, ?4)`,
      ).bind(newId('aud'), site, ana.userId, NOW),
      env.DB.prepare(
        `INSERT INTO assets (id, site_id, sha256, format, width, height, bytes, widths, original_format, original_bytes, alt, filename, created_by, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'image/webp', 640, 480, 1234, '[640]', 'image/png', 2345, 'A diagram', 'diagram.png', ?4, ?5, ?5)`,
      ).bind(newId('ast'), site, 'd'.repeat(64), ana.userId, NOW),
      env.DB.prepare(
        "INSERT INTO entry_purges (id, site_id, entry_id, purged_by, created_at, updated_at) VALUES (?1, ?2, 'ent_gone', ?3, ?4, ?4)",
      ).bind(newId('prg'), site, ana.userId, NOW),
      env.DB.prepare(
        "INSERT INTO releases (id, site_id, seq, previous_id, kind, created_by, created_at, updated_at) VALUES (?1, ?2, 2, 'rel_genesis', 'rollback', ?3, ?4, ?4)",
      ).bind(newId('rel'), site, ana.userId, NOW),
      env.DB.prepare(
        `INSERT INTO activation_jobs (id, site_id, changeset_id, key, run_at, state, write, actor_kind, actor_user_id, actor_meta, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'k', ?4, 'scheduled', '{}', 'oauth_client', ?5, '{"name":"Claude Code"}', ?4, ?4)`,
      ).bind(newId('ajb'), site, plan, NOW, ana.userId),
    ])
    const markdown = () =>
      env.DB.prepare(
        'SELECT markdown, actor_user_id, actor_token_id, actor_meta FROM revisions WHERE site_id = ?1 AND entry_id = ?2 ORDER BY created_at, id',
      )
        .bind(site, entry)
        .all()
    const requestedBy = () =>
      env.DB.prepare(
        "SELECT kind, json_extract(payload, '$.review.requestedBy') AS requestedBy FROM outbox WHERE site_id = ?1 AND kind LIKE 'review.%' ORDER BY kind, json_extract(payload, '$.review.id') = ?2 DESC",
      )
        .bind(site, asked.review?.id ?? '')
        .all()
    const before = await tracesOf(site, ana.userId)
    const written = (await markdown()).results.map((row) => row['markdown'])
    const named = await requestedBy()

    const asMember = await anonymizePerson(env, {
      site,
      placement: 'd1',
      userId: ana.userId,
      now: NOW,
    })
    const whileMember = await tracesOf(site, ana.userId)
    const listedWhileMember = await formerPeople(env.DB, site)
    await leaves(site, owner, ana.userId)
    const listed = await formerPeople(env.DB, site)
    const outcome = await anonymizePerson(env, {
      site,
      placement: 'd1',
      userId: ana.userId,
      now: NOW,
    })
    const again = await anonymizePerson(env, {
      site,
      placement: 'd1',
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
      tokens: 0,
      invitations: 0,
    })
    expect(
      (
        await env.DB.prepare(
          'SELECT state, actor_token_id, actor_meta FROM activation_jobs WHERE site_id = ?1',
        )
          .bind(site)
          .all()
      ).results,
    ).toEqual([{ state: 'cancelled', actor_token_id: null, actor_meta: null }])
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
    expect(
      await env.DB.prepare(
        `SELECT (SELECT detail FROM audit_log WHERE site_id = ?1 AND action = 'token.create') AS detail,
                (SELECT count(*) FROM audit_log WHERE site_id = ?1 AND (ip_hash IS NOT NULL OR actor_meta IS NOT NULL) AND actor_user_id = ?3) AS identifying,
                (SELECT count(*) FROM reviews WHERE site_id = ?1 AND requested_meta IS NOT NULL AND requested_by = ?3) AS requestedMeta,
                (SELECT count(*) FROM reviews WHERE site_id = ?1 AND requested_by_name IS NOT NULL AND requested_by = ?3) AS requestedName,
                (SELECT count(*) FROM review_comments WHERE site_id = ?1 AND author_meta IS NOT NULL) AS commentMeta,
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
    ).toEqual({
      detail: '{"kind":"personal"}',
      identifying: 0,
      requestedMeta: 0,
      requestedName: 0,
      commentMeta: 0,
      changeMeta: 0,
      users: 0,
      passkeys: 0,
      sessions: 0,
      identities: 0,
      former: 'Former member',
      open: 0,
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
      placement: 'd1',
      userId: bea.userId,
      now: NOW,
    })
    const elsewhereOutcome = await anonymizePerson(env, {
      site: other,
      placement: 'd1',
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

  it('hands the open uploads of the person to the cron, which aborts their parts in R2', async () => {
    const world = await newWorld(env.DB, 'anonymize-uploads')
    const site = world.tenant.key
    const cy = await seedPerson('Cy Uploads', [world])
    const later = '2026-10-29T10:00:00.000Z'
    await env.DB.prepare(
      `INSERT INTO uploads (id, site_id, key, multipart_id, filename, alt, bytes, part_bytes, created_by, expires_at, created_at, updated_at)
        VALUES (?5, ?1, 'uploads/x', 'mp', 'a.mp4', 'A', 6000000, 5242880, ?2, ?3, ?4, ?4)`,
    )
      .bind(site, cy.userId, later, NOW, newId('upl'))
      .run()
    await leaves(site, world.tenant.userId, cy.userId)

    expect(await anonymizePerson(env, { site, placement: 'd1', userId: cy.userId, now: NOW })).toBe(
      'gone',
    )
    expect(
      await env.DB.prepare('SELECT created_by, expires_at FROM uploads WHERE site_id = ?1')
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
      await anonymizePerson(env, { site, placement: 'd1', userId: cleo.userId, now: NOW }),
      await anonymizePerson(env, { site, placement: 'd1', userId: dan.userId, now: NOW }),
      await anonymizePerson(env, { site, placement: 'd1', userId: fay.userId, now: NOW }),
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
      await anonymizePerson(env, { site, placement: 'd1', userId: eve.userId, now: NOW }),
      await anonymizePerson(env, { site, placement: 'd1', userId: zed.userId, now: NOW }),
    ]).toEqual(['member', 'not_found'])
    expect(await tracesOf(site, eve.userId)).toEqual(before)
    expect(before).toMatchObject({ tokens: 1, invitations: 1, named: 1 })
  })

  it('anonymizes the content of a site in its SiteStore, and keeps the person while D1 keeps its old copy', async () => {
    const world = await newWorld(env.DB, 'anonymize-moved')
    const site = world.tenant.key
    const gil = await seedPerson('Gil Moved', [world])
    const as = gil.as(world)
    const created = await as.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'by-gil',
      markdown: post('By Gil', 'by-gil'),
    })
    await as.createDraft({
      collection: 'blog',
      locale: 'es',
      slug: 'de-gil',
      markdown: post('De Gil', 'by-gil'),
    })
    const published = await as.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    await as.requestReview({
      id: created.entry?.id ?? '',
      version: published.entry?.version ?? 0,
    })
    await env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
    const stub = env.SITES.get(env.SITES.idFromName(site))
    const object = siteDb(env, 'site', site)
    await moveSite(env.DB, { content: object, putSite: (row) => stub.putSite(row) }, site)
    await leaves(site, world.tenant.userId, gil.userId)
    const named = (db: typeof object, userId: string) =>
      db
        .prepare(
          `SELECT (SELECT count(*) FROM revisions WHERE site_id = ?1 AND actor_user_id = ?2) AS revisions,
                  (SELECT count(*) FROM publications WHERE site_id = ?1 AND actor_user_id = ?2) AS publications,
                  (SELECT count(*) FROM reviews WHERE site_id = ?1 AND requested_by = ?2) AS reviews,
                  (SELECT count(*) FROM anonymizations WHERE site_id = ?1) AS open`,
        )
        .bind(site, userId)
        .first()

    const outcome = await anonymizePerson(env, {
      site,
      placement: 'site',
      userId: gil.userId,
      now: NOW,
    })

    expect(outcome).toBe('anonymized')
    expect(await named(object, gil.userId)).toEqual({
      revisions: 0,
      publications: 0,
      reviews: 0,
      open: 0,
    })
    expect(await named(object, FORMER_PERSON)).toEqual({
      revisions: 2,
      publications: 1,
      reviews: 1,
      open: 0,
    })
    expect(await tracesOf(site, gil.userId)).toMatchObject({
      revisions: 2,
      acted: 0,
      named: 0,
      tokens: 1,
      invitations: 0,
    })
    expect(
      await env.DB.prepare(
        'SELECT label, revoked_at AS revokedAt FROM tokens WHERE site_id = ?1 AND user_id = ?2',
      )
        .bind(site, gil.userId)
        .first(),
    ).toEqual({ label: 'Former member', revokedAt: NOW })
  })

  it('keeps the person and their token while the old D1 copy names them only in a ChangeSet', async () => {
    const world = await newWorld(env.DB, 'anonymize-changeset')
    const site = world.tenant.key
    const ivy = await seedPerson('Ivy Planner', [world])
    await ivy.as(world).createChangeset({ title: 'Ivy plans' })
    await env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
    const stub = env.SITES.get(env.SITES.idFromName(site))
    const object = siteDb(env, 'site', site)
    await moveSite(env.DB, { content: object, putSite: (row) => stub.putSite(row) }, site)
    await leaves(site, world.tenant.userId, ivy.userId)

    const outcome = await anonymizePerson(env, {
      site,
      placement: 'site',
      userId: ivy.userId,
      now: NOW,
    })

    expect(outcome).toBe('anonymized')
    expect(
      await object
        .prepare('SELECT actor_user_id, actor_token_id FROM changesets WHERE site_id = ?1')
        .bind(site)
        .first(),
    ).toEqual({ actor_user_id: FORMER_PERSON, actor_token_id: null })
    expect(await tracesOf(site, ivy.userId)).toMatchObject({ changesets: 1, tokens: 1 })
    expect(
      await env.DB.prepare('SELECT label FROM tokens WHERE site_id = ?1 AND user_id = ?2')
        .bind(site, ivy.userId)
        .first('label'),
    ).toBe('Former member')
  })

  it('keeps the person while the old D1 copy names them only as who made a release', async () => {
    const world = await newWorld(env.DB, 'anonymize-release')
    const site = world.tenant.key
    const kai = await seedPerson('Kai Releaser', [world])
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO releases (id, site_id, seq, kind, created_at, updated_at) VALUES (?1, ?2, 1, 'genesis', ?3, ?3)",
      ).bind(`rel_genesis_${site}`, site, NOW),
      env.DB.prepare(
        "INSERT INTO releases (id, site_id, seq, previous_id, kind, created_by, created_at, updated_at) VALUES (?1, ?2, 2, ?3, 'rollback', ?4, ?5, ?5)",
      ).bind(`rel_back_${site}`, site, `rel_genesis_${site}`, kai.userId, NOW),
    ])
    await env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
    const stub = env.SITES.get(env.SITES.idFromName(site))
    const object = siteDb(env, 'site', site)
    await moveSite(env.DB, { content: object, putSite: (row) => stub.putSite(row) }, site)
    await leaves(site, world.tenant.userId, kai.userId)

    const outcome = await anonymizePerson(env, {
      site,
      placement: 'site',
      userId: kai.userId,
      now: NOW,
    })

    expect(outcome).toBe('anonymized')
    expect(
      await object
        .prepare('SELECT created_by FROM releases WHERE site_id = ?1 AND seq = 2')
        .bind(site)
        .first('created_by'),
    ).toBe(FORMER_PERSON)
    expect(
      await env.DB.prepare('SELECT name FROM users WHERE id = ?1').bind(kai.userId).first('name'),
    ).toBe('Kai Releaser')
  })

  it('keeps the person while the old D1 copy names them only in the review of a ChangeSet', async () => {
    const world = await newWorld(env.DB, 'anonymize-changeset-review')
    const site = world.tenant.key
    const lu = await seedPerson('Lu Reviewer', [world])
    const plan = (await world.agent.createChangeset({ title: 'Owner plans' })).changeset.id
    await env.DB.prepare(
      `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
        VALUES (?1, ?2, ?3, 1, 'a-hash', 'pending', ?4, ?5, ?5)`,
    )
      .bind(newId('rvw'), site, plan, lu.userId, NOW)
      .run()
    await env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
    const stub = env.SITES.get(env.SITES.idFromName(site))
    const object = siteDb(env, 'site', site)
    await moveSite(env.DB, { content: object, putSite: (row) => stub.putSite(row) }, site)
    await leaves(site, world.tenant.userId, lu.userId)

    const outcome = await anonymizePerson(env, {
      site,
      placement: 'site',
      userId: lu.userId,
      now: NOW,
    })

    expect(outcome).toBe('anonymized')
    expect(
      await object
        .prepare('SELECT requested_by FROM changeset_reviews WHERE site_id = ?1')
        .bind(site)
        .first('requested_by'),
    ).toBe(FORMER_PERSON)
    expect(
      await env.DB.prepare('SELECT name FROM users WHERE id = ?1').bind(lu.userId).first('name'),
    ).toBe('Lu Reviewer')
  })

  it('keeps the person while the old D1 copy names them only as who opened a ChangeSet in the admin', async () => {
    const world = await newWorld(env.DB, 'anonymize-changeset-admin')
    const site = world.tenant.key
    const jo = await seedPerson('Jo Admin', [world])
    await jo.as(world).createChangeset({ title: 'Jo plans' })
    await env.DB.prepare(
      "UPDATE changesets SET actor_kind = 'user', actor_token_id = NULL WHERE site_id = ?1",
    )
      .bind(site)
      .run()
    await env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
    const stub = env.SITES.get(env.SITES.idFromName(site))
    const object = siteDb(env, 'site', site)
    await moveSite(env.DB, { content: object, putSite: (row) => stub.putSite(row) }, site)
    await leaves(site, world.tenant.userId, jo.userId)

    const outcome = await anonymizePerson(env, {
      site,
      placement: 'site',
      userId: jo.userId,
      now: NOW,
    })

    expect(outcome).toBe('anonymized')
    expect(await tracesOf(site, jo.userId)).toMatchObject({ changesets: 1, tokens: 0 })
  })

  it('forgets the person once D1 retired its copy of a site kept in its SiteStore', async () => {
    const world = await newWorld(env.DB, 'anonymize-retired')
    const site = world.tenant.key
    const hal = await seedPerson('Hal Retired', [world])
    await hal.as(world).createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'by-hal',
      markdown: post('By Hal', 'by-hal'),
    })
    await env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
    const stub = env.SITES.get(env.SITES.idFromName(site))
    const object = siteDb(env, 'site', site)
    await moveSite(env.DB, { content: object, putSite: (row) => stub.putSite(row) }, site)
    await retireCopy(env.DB, site)
    await leaves(site, world.tenant.userId, hal.userId)

    const outcome = await anonymizePerson(env, {
      site,
      placement: 'site',
      userId: hal.userId,
      now: NOW,
    })

    expect(outcome).toBe('gone')
    expect(
      await object
        .prepare('SELECT actor_user_id FROM revisions WHERE site_id = ?1')
        .bind(site)
        .first<string>('actor_user_id'),
    ).toBe(FORMER_PERSON)
    expect(await tracesOf(site, hal.userId)).toEqual(
      Object.fromEntries(Object.keys(TRACES).map((name) => [name, 0])),
    )
  })
})
