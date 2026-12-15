import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { purgeEntry } from '../../src/db/purge.ts'
import { newHelp } from '../ops/help.ts'
import { warmUpComark } from '../ops/support.ts'
import { createPost, newWorld, publishPost } from '../ops/world.ts'
import { routed } from '../support/store.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const NOW = '2026-10-20T10:00:00.000Z'

const TABLES = [
  'revisions',
  'publications',
  'redirects',
  'outbox',
  'reviews',
  'review_items',
  'schedules',
  'unpublishes',
  'entry_embeddings',
  'production_changes',
]

describe('the purge of an entry', () => {
  it('deletes an entry of the trash with all it left, records who did, and touches no other', async () => {
    const world = await newWorld(env.DB, 'purge')
    const content = world.db
    const site = world.tenant.key
    const post = await createPost(world, { slug: 'to-purge', group: 'purge' })
    await createPost(world, { slug: 'purgar', locale: 'es', group: 'purge' })
    const kept = await createPost(world, { slug: 'kept-post', group: 'kept' })
    const live = await publishPost(world, post)
    const moved = await world.agent.moveEntry({
      id: post.id,
      version: live.version,
      slug: 'gone-post',
    })
    await world.agent.unpublish({ id: post.id })
    const draft = await world.agent.getEntry({
      collection: 'blog',
      locale: 'en',
      slug: 'gone-post',
    })
    const asked = await world.agent.requestReview({
      id: post.id,
      version: draft.entry?.version ?? 0,
    })
    await world.agent.commentReview({ id: asked.review?.id ?? '', body: 'A comment to purge.' })
    const now = await world.agent.getEntry({ collection: 'blog', locale: 'en', slug: 'gone-post' })
    await world.agent.deleteEntry({ id: post.id, version: now.entry?.version ?? 0 })
    const head = draft.entry?.revision ?? ''
    const event = await content
      .prepare('SELECT id FROM outbox WHERE site_id = ?1 AND entry_id = ?2 LIMIT 1')
      .bind(site, post.id)
      .first<string>('id')
    const user = world.tenant.userId
    const grant = (id: string, review: string) =>
      env.DB.prepare(
        "INSERT INTO agent_grants (id, site_id, user_id, agent, review_id, hash, scopes, expires_at, created_at, updated_at) VALUES (?1, ?2, ?3, 'reviewer', ?4, ?1, '[]', ?5, ?5, ?5)",
      ).bind(`agt_${id}`, site, user, review, NOW)
    await env.DB.batch([
      grant(`purged${site}`, asked.review?.id ?? ''),
      grant(`kept${site}`, 'rvw_another_review'),
    ])
    await content.batch([
      content
        .prepare(
          "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, last_error, created_at, updated_at) VALUES ('dlv_purge', ?1, ?2, 'webhook:site', 1, NULL, 'down', ?3, ?3)",
        )
        .bind(site, event, NOW),
      content
        .prepare(
          "INSERT INTO entry_embeddings (id, site_id, entry_id, revision_id, model, chunker_version, pieces, related, created_at, updated_at) VALUES ('emb_purge', ?1, ?2, ?3, 'm', '1', 1, '[]', ?4, ?4)",
        )
        .bind(site, post.id, head, NOW),
      content
        .prepare(
          "INSERT INTO revision_assets (id, site_id, revision_id, asset_id, source, json_path, node, kind, alt, created_at, updated_at) VALUES ('ras_purge', ?1, ?2, 'ast_0123456789abcdef0123456789', 'frontmatter', '$.cover', NULL, 'field', NULL, ?3, ?3)",
        )
        .bind(site, head, NOW),
      content
        .prepare(
          "INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, acknowledged, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at) VALUES ('sch_purge', ?1, ?2, ?3, 1, '[]', 'user', ?4, NULL, NULL, ?3, ?3)",
        )
        .bind(site, post.id, NOW, user),
      content
        .prepare(
          "INSERT INTO unpublishes (id, site_id, entry_id, unpublish_at, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at) VALUES ('unp_purge', ?1, ?2, ?3, 'user', ?4, NULL, NULL, ?3, ?3)",
        )
        .bind(site, post.id, NOW, user),
      ...[post.id, kept.id].map((entry, index) =>
        content
          .prepare(
            "INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, created_at, updated_at) VALUES (?1, ?2, ?1, 'publish', 'h', 'succeeded', 'published', json_object('entry', json_object('id', ?3)), 'user', ?4, ?5, ?5)",
          )
          .bind(`opn_01M9PRVZEPNMS2XMNAQMBC5N6${index}`, site, entry, user, NOW),
      ),
    ])
    const count = async (table: string, entry: string) =>
      (
        await content
          .prepare(`SELECT count(*) AS n FROM ${table} WHERE site_id = ?1 AND entry_id = ?2`)
          .bind(site, entry)
          .first<{ n: number }>()
      )?.n
    const before = await Promise.all(TABLES.map((table) => count(table, post.id)))
    const revisionIds = (
      await content
        .prepare('SELECT id FROM revisions WHERE site_id = ?1 AND entry_id = ?2')
        .bind(site, post.id)
        .all<{ id: string }>()
    ).results.map((row) => row.id)

    const outcome = await purgeEntry(content, env.DB, {
      site,
      entryId: post.id,
      purgedBy: world.tenant.userId,
      now: NOW,
    })
    const again = await purgeEntry(content, env.DB, {
      site,
      entryId: post.id,
      purgedBy: world.tenant.userId,
      now: NOW,
    })
    const live2 = await purgeEntry(content, env.DB, {
      site,
      entryId: kept.id,
      purgedBy: world.tenant.userId,
      now: NOW,
    })

    expect(moved.outcome).toBe('moved')
    expect(asked.outcome).toBe('pending_review')
    expect(before).toEqual([1, 2, 1, 5, 1, 1, 1, 1, 1, 4])
    expect([outcome, again, live2]).toEqual(['purged', 'not_found', 'not_in_trash'])
    expect(
      (
        await env.DB.prepare('SELECT id FROM agent_grants WHERE site_id = ?1 ORDER BY id')
          .bind(site)
          .all<{ id: string }>()
      ).results,
    ).toEqual([{ id: `agt_kept${site}` }])
    expect(await Promise.all(TABLES.map((table) => count(table, post.id)))).toEqual(
      TABLES.map(() => 0),
    )
    expect(
      await content
        .prepare(
          `SELECT (SELECT count(*) FROM entries WHERE id = ?1) AS entries,
                (SELECT count(*) FROM revision_tags WHERE revision_id IN (SELECT value FROM json_each(?2))) AS tags,
                (SELECT count(*) FROM revision_sections WHERE revision_id IN (SELECT value FROM json_each(?2))) AS sections,
                (SELECT count(*) FROM revision_assets WHERE revision_id IN (SELECT value FROM json_each(?2))) AS assets,
                (SELECT count(*) FROM review_comments WHERE site_id = ?3 AND body = 'A comment to purge.') AS comments,
                (SELECT count(*) FROM deliveries WHERE id = 'dlv_purge') AS deliveries,
                (SELECT group_concat(id) FROM operations WHERE site_id = ?3) AS operations,
                (SELECT purged_by FROM entry_purges WHERE site_id = ?3 AND entry_id = ?1) AS purgedBy`,
        )
        .bind(post.id, JSON.stringify(revisionIds), site)
        .first(),
    ).toEqual({
      entries: 0,
      tags: 0,
      sections: 0,
      assets: 0,
      comments: 0,
      deliveries: 0,
      operations: 'opn_01M9PRVZEPNMS2XMNAQMBC5N61',
      purgedBy: world.tenant.userId,
    })
    expect(await count('revisions', kept.id)).toBe(1)
    await expect(
      content
        .prepare('DELETE FROM revisions WHERE site_id = ?1 AND entry_id = ?2')
        .bind(site, kept.id)
        .run(),
    ).rejects.toThrow('append-only: a revision is never deleted')
  })
})

describe('the purge of an entry that took part in ChangeSets', () => {
  it('takes it out of every ChangeSet, and moves the generation of each it changed', async () => {
    const world = await newHelp('purge-changesets')
    const site = world.tenant.key
    const content = routed(env.DB, site)
    const pagos = await world.page('pagos')
    await world.page('envios')
    await world.publishAll('pagos', 'envios')
    const edit = async (changeset: string, slug: string, body: string) => {
      const there = await world.writer.getEntry({
        collection: 'help',
        locale: 'es',
        slug,
        changeset,
      })
      await world.writer.updateDraft({
        id: there.entry?.id ?? '',
        version: there.entry?.version ?? 0,
        markdown: `---\ntitle: ${slug}\n---\n\n${body}\n`,
        changeset,
      })
    }
    const opened = async (title: string) =>
      (await world.writer.createChangeset({ title })).changeset.id
    const activated = await opened('Activated')
    await edit(activated, 'pagos', 'Activated text.')
    const asked = await world.writer.requestReview({ changeset: activated })
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(activated),
    })
    await world.approver.activateChangeset({
      id: activated,
      generation: (await world.writer.getChangeset({ id: activated })).changeset?.generation ?? 0,
    })
    const abandoned = await opened('Abandoned')
    await edit(abandoned, 'pagos', 'Abandoned text.')
    await world.writer.moveEntry({
      id: (await world.current('envios')).id,
      version: (await world.current('envios')).version,
      slug: 'envios',
      parent: 'pagos',
      changeset: abandoned,
    })
    await world.writer.abandonChangeset({ id: abandoned })
    const open = await opened('Open')
    await edit(open, 'pagos', 'Open text.')
    await edit(open, 'envios', 'Open text.')
    await world.writer.unpublish({ id: pagos.id })
    await world.writer.deleteEntry({
      id: pagos.id,
      version: (await world.current('pagos')).version,
    })
    const generations = async () =>
      (
        await content
          .prepare('SELECT generation FROM changesets WHERE site_id = ?1 ORDER BY created_at, id')
          .bind(site)
          .all<{ generation: number }>()
      ).results.map((row) => row.generation)
    const before = await generations()

    const outcome = await purgeEntry(content, env.DB, {
      site,
      entryId: pagos.id,
      purgedBy: world.tenant.userId,
      now: NOW,
    })

    expect(outcome).toBe('purged')
    expect(
      (
        await content
          .prepare(
            'SELECT c.title, e.slug, i.parent_id AS parent FROM changeset_items AS i JOIN changesets AS c ON c.id = i.changeset_id JOIN entries AS e ON e.id = i.entry_id WHERE i.site_id = ?1 ORDER BY c.title',
          )
          .bind(site)
          .all()
      ).results,
    ).toEqual([
      { title: 'Abandoned', slug: 'envios', parent: null },
      { title: 'Open', slug: 'envios', parent: null },
    ])
    expect((await generations()).map((generation, at) => generation - (before[at] ?? 0))).toEqual([
      1, 2, 1,
    ])
  })

  it('waits while an open ChangeSet puts an entry under it', async () => {
    const world = await newHelp('purge-parent')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    const open = (await world.writer.createChangeset({ title: 'Open' })).changeset.id
    await world.writer.moveEntry({
      id: envios.id,
      version: envios.version,
      slug: 'envios',
      parent: 'pagos',
      changeset: open,
    })
    await world.writer.deleteEntry({ id: pagos.id, version: pagos.version })

    const outcome = await purgeEntry(routed(env.DB, world.tenant.key), env.DB, {
      site: world.tenant.key,
      entryId: pagos.id,
      purgedBy: world.tenant.userId,
      now: NOW,
    })

    expect(outcome).toBe('has_children')
  })
})
