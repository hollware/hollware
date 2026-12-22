import { listBackups as listBackupsSpec } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { backupKey, backUpSite, type Backup } from '../../src/backup/run.ts'
import { listBackups } from '../../src/ops/backups.ts'
import { backupsIn } from '../../src/backup/run.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { seedToken } from '../auth/support.ts'
import { callRaw, textOf } from '../mcp/support.ts'
import { boot, restoreLogs, SITE_KEY } from '../http/support.ts'
import { blogPost, warmUpComark } from '../ops/support.ts'
import { createPost, newWorld, publishPost } from '../ops/world.ts'
import { siteSql } from '../support/store.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)
afterEach(() => {
  restoreLogs()
})

const at = (iso: string) => new Date(iso)

describe('the daily backup', () => {
  it('is made once a day after its hour, with every entry, and keeps 30 days', async () => {
    const world = await newWorld(env.DB, 'backup')
    const site = world.tenant.key
    const en = await createPost(world, { slug: 'kept', group: 'kept' })
    await createPost(world, { slug: 'guardado', locale: 'es', group: 'kept' })
    const live = await publishPost(world, en)
    await world.agent.updateDraft({
      id: en.id,
      version: live.version,
      markdown:
        '---\ntitle: Changed\ndescription: d\ndate: 2026-10-01\ntags: [a]\ntranslationGroup: kept\n---\nChanged.\n',
    })
    await env.MEDIA.put(backupKey(site + '@2026-01-01T00:00:00.000Z', '2026-09-01'), '{}')
    await env.MEDIA.put(backupKey(site + '@2026-01-01T00:00:00.000Z', '2026-09-20'), '{}')

    const early = await backUpSite(
      world.db,
      env.MEDIA,
      world.tenant.site,
      at('2026-10-18T02:59:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const made = await backUpSite(
      world.db,
      env.MEDIA,
      world.tenant.site,
      at('2026-10-18T03:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const again = await backUpSite(
      world.db,
      env.MEDIA,
      world.tenant.site,
      at('2026-10-18T09:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )

    expect([early, made, again]).toEqual(['not_yet', 'made', 'done'])
    const object = await env.MEDIA.get(backupKey(site + '@2026-01-01T00:00:00.000Z', '2026-10-18'))
    const backup: Backup = JSON.parse((await object?.text()) ?? '{}')
    expect([backup.hollware, backup.site, backup.at]).toEqual([
      'backup/2',
      site,
      '2026-10-18T03:00:00.000Z',
    ])
    expect(
      backup.entries.map((entry) => [
        entry.locale,
        entry.slug,
        entry.markdown.includes('Changed'),
        entry.published === null,
      ]),
    ).toEqual([
      ['en', 'kept', true, false],
      ['es', 'guardado', false, true],
    ])
    expect(
      await env.MEDIA.head(backupKey(site + '@2026-01-01T00:00:00.000Z', '2026-09-01')),
    ).toBeNull()
    expect(
      await env.MEDIA.head(backupKey(site + '@2026-01-01T00:00:00.000Z', '2026-09-20')),
    ).not.toBeNull()
  })

  it("follows the site's setting: its retention, and none when it turns them off", async () => {
    const world = await newWorld(env.DB, 'backup-setting')
    const site = world.tenant.site
    const week = { ...site, backups: { enabled: true, retentionDays: 7 } }
    const off = { ...site, backups: { enabled: false, retentionDays: 7 } }
    await env.MEDIA.put(backupKey(site.key + '@2026-01-01T00:00:00.000Z', '2026-10-10'), '{}')
    await env.MEDIA.put(backupKey(site.key + '@2026-01-01T00:00:00.000Z', '2026-10-12'), '{}')
    const legacy = backupKey(site.key, '2025-01-01')
    await env.MEDIA.put(legacy, 'legacy')
    const dates = async () =>
      (
        await env.MEDIA.list({ prefix: `backups/${site.key}@2026-01-01T00:00:00.000Z/` })
      ).objects.map((object) => object.key.slice(-15, -5))

    const made = await backUpSite(
      world.db,
      env.MEDIA,
      week,
      at('2026-10-18T03:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const kept = await dates()
    expect(await (await env.MEDIA.get(legacy))?.text()).toBe('legacy')
    const none = await backUpSite(
      world.db,
      env.MEDIA,
      off,
      at('2026-10-20T04:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const later = await dates()
    const dropped = await backUpSite(
      world.db,
      env.MEDIA,
      off,
      at('2026-10-21T03:02:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )

    expect([made, none, dropped]).toEqual(['made', 'off', 'off'])
    expect(kept).toEqual(['2026-10-12', '2026-10-18'])
    expect(later).toEqual(['2026-10-12', '2026-10-18'])
    expect(await dates()).toEqual(['2026-10-18'])
    expect(await (await env.MEDIA.get(legacy))?.text()).toBe('legacy')
  })

  it('neither stores the snapshot nor expires old backups after the site changes', async () => {
    const world = await newWorld(env.DB, 'backup-held')
    const site = world.tenant.site
    await env.MEDIA.put(backupKey(site.key + '@2026-01-01T00:00:00.000Z', '2026-09-01'), '{}')
    const off = { ...site, backups: { ...site.backups, enabled: false } }

    const made = await backUpSite(
      world.db,
      env.MEDIA,
      site,
      at('2026-10-18T03:00:00.000Z'),
      async () => false,
      '2026-01-01T00:00:00.000Z',
    )
    const none = await backUpSite(
      world.db,
      env.MEDIA,
      off,
      at('2026-10-19T03:00:00.000Z'),
      async () => false,
      '2026-01-01T00:00:00.000Z',
    )

    expect([made, none]).toEqual(['not_yet', 'off'])
    expect(
      await env.MEDIA.head(backupKey(site.key + '@2026-01-01T00:00:00.000Z', '2026-10-18')),
    ).toBeNull()
    expect(
      await env.MEDIA.head(backupKey(site.key + '@2026-01-01T00:00:00.000Z', '2026-09-01')),
    ).not.toBeNull()
  })

  it('is listed newest first, and is unavailable without the bucket', async () => {
    const world = await newWorld(env.DB, 'backup-list')
    await backUpSite(
      world.db,
      env.MEDIA,
      world.tenant.site,
      at('2026-10-16T05:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    await backUpSite(
      world.db,
      env.MEDIA,
      world.tenant.site,
      at('2026-10-17T05:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )

    const listed = await listBackups(
      {},
      { ...world.context(), backups: backupsIn(env.MEDIA, '2026-01-01T00:00:00.000Z') },
    )
    const none = await listBackups({}, { ...world.context(), backups: null })

    expect(listed.backups?.map((backup) => backup.date)).toEqual(['2026-10-17', '2026-10-16'])
    expect(none.outcome).toBe('unavailable')
  })
})

describe('the backup of a site with ChangeSets', () => {
  it('keeps what a ChangeSet holds out of its entries, and the open ChangeSets in a section of their own', async () => {
    const world = await newWorld(env.DB, 'backup-changesets')
    const site = world.tenant.key
    const kept = await createPost(world, { slug: 'kept' })
    const opened = async (title: string) =>
      (await world.agent.createChangeset({ title })).changeset.id
    const draftIn = async (changeset: string, slug: string) =>
      world.agent.createDraft({
        collection: 'blog',
        locale: 'en',
        slug,
        markdown: blogPost(
          { title: `In ${slug}`, translationGroup: slug },
          '\nWritten in a ChangeSet.\n',
        ),
        changeset,
      })
    const abandoned = await opened('Abandoned')
    await draftIn(abandoned, 'summer')
    await world.agent.abandonChangeset({ id: abandoned })
    await createPost(world, { slug: 'summer' })
    const open = await opened('Open')
    const autumn = await draftIn(open, 'autumn')
    await world.agent.updateDraft({
      id: kept.id,
      version: kept.version,
      markdown: blogPost(
        { title: 'Kept', translationGroup: 'kept' },
        '\nRevised in a ChangeSet.\n',
      ),
      changeset: open,
    })

    await backUpSite(
      world.db,
      env.MEDIA,
      world.tenant.site,
      at('2026-10-18T03:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const object = await env.MEDIA.get(backupKey(site + '@2026-01-01T00:00:00.000Z', '2026-10-18'))
    const backup: Backup = JSON.parse((await object?.text()) ?? '{}')

    expect(
      backup.entries.map((entry) => [entry.slug, entry.markdown.includes('ChangeSet')]),
    ).toEqual([
      ['kept', false],
      ['summer', false],
    ])
    expect(
      backup.changesets.map((changeset) => [
        changeset.id,
        changeset.title,
        changeset.items.map((item) => [
          item.entryId,
          item.collection,
          item.locale,
          item.slug,
          item.born,
          item.unpublish,
          item.markdown?.split('\n').at(-2),
        ]),
      ]),
    ).toEqual([
      [
        open,
        'Open',
        [
          [autumn.entry?.id, 'blog', 'en', 'autumn', true, false, 'Written in a ChangeSet.'],
          [kept.id, 'blog', 'en', 'kept', false, false, 'Revised in a ChangeSet.'],
        ],
      ],
    ])
  })
})

describe('a site rebuilt from its backup', () => {
  it('gets back every entry as it was, and the backup keeps the redirects and the images', async () => {
    const world = await newWorld(env.DB, 'backup-source')
    const post = await createPost(world, { slug: 'moved-post', group: 'moved' })
    await createPost(world, { slug: 'movido', locale: 'es', group: 'moved' })
    const live = await publishPost(world, post)
    const moved = await world.agent.moveEntry({
      id: post.id,
      version: live.version,
      slug: 'renamed-post',
    })
    if (moved.entry === undefined) throw new Error(JSON.stringify(moved))
    await world.agent.updateDraft({
      id: post.id,
      version: moved.entry.version,
      markdown:
        '---\ntitle: Edited\ndescription: d\ndate: 2026-10-01\ntags: [a]\ntranslationGroup: moved\n---\nEdited after the publish.\n',
    })
    await createPost(world, { slug: 'un-borrador', locale: 'es', group: 'draft' })
    const asset = `ast_${'a'.repeat(26)}`
    await world.db
      .prepare(
        `INSERT INTO assets (id, site_id, sha256, format, width, height, bytes, widths, original_format, original_bytes, alt, filename, created_by, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'image/webp', 640, 480, 1234, '[640]', 'image/png', 2345, 'A diagram', 'diagram.png', ?4, ?5, ?5)`,
      )
      .bind(
        asset,
        world.tenant.key,
        'b'.repeat(64),
        world.tenant.userId,
        '2026-10-02T00:00:00.000Z',
      )
      .run()
    await world.db
      .prepare(
        `INSERT INTO asset_alts (id, site_id, asset_id, locale, alt, created_at, updated_at)
       VALUES ('aal_01JAB3XQ8ZK4M6N2P5R7S9T0VW', ?1, ?2, 'es', 'Un diagrama', ?3, ?3)`,
      )
      .bind(world.tenant.key, asset, '2026-10-03T00:00:00.000Z')
      .run()

    const definition = { locales: ['en', 'es'], defaultLocale: 'en', collections: {} }
    await world.db
      .prepare('UPDATE sites SET definition = ?1 WHERE id = ?2')
      .bind(JSON.stringify(definition), world.tenant.key)
      .run()

    await backUpSite(
      world.db,
      env.BACKUPS,
      world.tenant.site,
      at('2026-10-18T03:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const object = await env.BACKUPS.get(
      backupKey(world.tenant.key + '@2026-01-01T00:00:00.000Z', '2026-10-18'),
    )
    const backup: Backup = JSON.parse((await object?.text()) ?? '{}')
    const rebuilt = await newWorld(env.DB, 'backup-rebuilt')
    const drafts = []
    for (const entry of backup.entries) {
      const draft = await rebuilt.agent.createDraft({
        collection: entry.collection,
        locale: entry.locale,
        slug: entry.slug,
        markdown: entry.published ?? entry.markdown,
      })
      if (draft.entry !== undefined) drafts.push({ entry, draft: draft.entry })
    }
    for (const { entry, draft } of drafts) {
      if (entry.status !== 'published') continue
      const published = await publishPost(rebuilt, draft)
      if (entry.published !== null) {
        await rebuilt.agent.updateDraft({
          id: published.id,
          version: published.version,
          markdown: entry.markdown,
        })
      }
    }
    const contentOf = async (of: typeof world) => {
      const listed = await of.agent.listEntries({ collection: 'blog', limit: 50 })
      const rows = await Promise.all(
        (listed.entries ?? []).map(async (summary) => {
          const where = { collection: 'blog', locale: summary.locale, slug: summary.slug }
          const head = await of.agent.getEntry({ ...where, formats: ['markdown'] })
          const live = await of.reader.getEntry({ ...where, formats: ['markdown'] })
          return [
            summary.locale,
            summary.slug,
            summary.status,
            head.entry?.markdown,
            live.entry?.markdown ?? null,
          ]
        }),
      )
      return rows.sort((a, b) => `${a[0]}/${a[1]}`.localeCompare(`${b[0]}/${b[1]}`))
    }

    expect(backup.definition).toEqual(definition)
    expect(await contentOf(rebuilt)).toEqual(await contentOf(world))
    expect(backup.redirects).toEqual([
      {
        collection: 'blog',
        locale: 'en',
        from: 'moved-post',
        to: 'renamed-post',
        fromPath: '/en/blog/moved-post/',
        toPath: '/en/blog/renamed-post/',
        entryId: post.id,
      },
    ])
    expect(backup.assets).toEqual([
      {
        id: asset,
        sha256: 'b'.repeat(64),
        format: 'image/webp',
        width: 640,
        height: 480,
        bytes: 1234,
        widths: [640],
        originalFormat: 'image/png',
        originalBytes: 2345,
        alt: 'A diagram',
        alts: { es: 'Un diagrama' },
        filename: 'diagram.png',
        createdAt: '2026-10-02T00:00:00.000Z',
      },
    ])
  })
})

async function scope() {
  const created = await env.DB.prepare('SELECT created_at FROM sites WHERE id=?1')
    .bind(SITE_KEY)
    .first<string>('created_at')
  return SITE_KEY + '@' + created
}
describe('list_backups', () => {
  it('lists the backups of BACKUPS over MCP and over /v1/ops, and those of MEDIA without it', async () => {
    const owner = await seedToken(env.DB, SITE_KEY, { expiresAt: '2026-12-01T00:00:00.000Z' })
    await env.BACKUPS.put(backupKey(await scope(), '2026-10-20'), '{}')
    await env.MEDIA.put(backupKey(await scope(), '2026-10-19'), '{}')
    await env.BACKUPS.put(backupKey(SITE_KEY, '2026-10-21'), '{}')
    await env.BACKUPS.put(backupKey(SITE_KEY + '@2025-01-01T00:00:00.000Z', '2026-10-22'), '{}')
    const both = boot({ handlers, bindings: { MEDIA: env.MEDIA, BACKUPS: env.BACKUPS } })
    const alone = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const overOps = async (worker: typeof both) =>
      (
        await (
          await worker.send('/v1/ops/list_backups', {
            method: 'POST',
            token: owner.token,
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).json<{ backups: { date: string }[] }>()
      ).backups.map((backup) => backup.date)
    const overMcp = async (worker: typeof both) => {
      const answer = await callRaw(worker.endpoint(owner.token), 'modern', 'list_backups', {})
      const listed = listBackupsSpec.output.parse(textOf(answer.result))
      return (listed.backups ?? []).map((backup) => backup.date)
    }

    expect(await overMcp(both)).toEqual(['2026-10-20'])
    expect(await overOps(both)).toEqual(['2026-10-20'])
    expect(await overMcp(alone)).toEqual(['2026-10-19'])
  })
})

describe('GET /v1/backups/<date>', () => {
  it('serves a backup to an owner of the site, and to no one else, from BACKUPS before MEDIA', async () => {
    const owner = await seedToken(env.DB, SITE_KEY, { expiresAt: '2026-12-01T00:00:00.000Z' })
    const writer = await seedToken(env.DB, SITE_KEY, {
      expiresAt: '2026-12-01T00:00:00.000Z',
      scopes: ['content:read', 'content:write', 'content:publish', 'schema:admin'],
    })
    await env.BACKUPS.put(backupKey(await scope(), '2026-10-18'), '{"hollware":"backup/2"}')
    await env.MEDIA.put(backupKey(await scope(), '2026-10-18'), '{"in":"media"}')
    const worker = boot({ bindings: { MEDIA: env.MEDIA, BACKUPS: env.BACKUPS } })
    const alone = boot({ bindings: { MEDIA: env.MEDIA } })

    await env.BACKUPS.put(backupKey(SITE_KEY, '2026-10-19'), '{}')
    await env.BACKUPS.put(backupKey(SITE_KEY + '@2025-01-01T00:00:00.000Z', '2026-10-19'), '{}')
    const mine = await worker.send('/v1/backups/2026-10-18', { token: owner.token })
    const missing = await worker.send('/v1/backups/2026-10-19', { token: owner.token })
    const none = await worker.send('/v1/backups/2026-10-18')
    const unscoped = await worker.send('/v1/backups/2026-10-18', { token: writer.token })
    const fromMedia = await alone.send('/v1/backups/2026-10-18', { token: owner.token })

    expect([mine.status, missing.status, none.status, unscoped.status]).toEqual([
      200, 404, 401, 403,
    ])
    expect([await mine.text(), await fromMedia.text()]).toEqual([
      '{"hollware":"backup/2"}',
      '{"in":"media"}',
    ])
    expect(mine.headers.get('cache-control')).toBe('private, no-store')
    expect(unscoped.headers.get('www-authenticate')).toContain('scope="site:owner"')
    const created = await env.DB.prepare('SELECT created_at FROM sites WHERE id=?1')
      .bind(SITE_KEY)
      .first<string>('created_at')
    const stamp = (at: string | null) =>
      env.DB.prepare('UPDATE sites SET created_at=?1 WHERE id=?2').bind(at, SITE_KEY).run()
    await stamp('2026-12-01T00:00:00.000Z')
    try {
      expect((await worker.send('/v1/backups/2026-10-18', { token: owner.token })).status).toBe(503)
    } finally {
      await stamp(created)
    }
  })

  it('serves the backup of a trashed site to its owner, and never one of a site of the same key made before', async () => {
    const owner = await seedToken(env.DB, SITE_KEY, { expiresAt: '2026-12-01T00:00:00.000Z' })
    const worker = boot({ bindings: { BACKUPS: env.BACKUPS } })
    await worker.ready()
    const before = await scope()
    const created = before.slice(SITE_KEY.length + 1)
    await env.BACKUPS.put(backupKey(before, '2026-10-12'), '{"hollware":"trashed"}')
    const set = (sql: string, ...values: unknown[]) =>
      Promise.all(
        [env.DB, siteSql(SITE_KEY)].map((store) =>
          store
            .prepare(sql)
            .bind(...values, SITE_KEY)
            .run(),
        ),
      )
    const download = () => worker.send('/v1/backups/2026-10-12', { token: owner.token })
    expect((await worker.send('/v1/site', { token: owner.token })).status).toBe(200)
    try {
      await set('UPDATE sites SET deleted_at = ?1 WHERE id = ?2', '2026-10-13T12:00:01.000Z')
      const trashed = await download()
      worker.clock.set('2026-10-13T12:30:00.000Z')
      const trashedLater = await download()
      await set(
        'UPDATE sites SET deleted_at = NULL, created_at = ?1 WHERE id = ?2',
        '2026-10-13T12:00:02.000Z',
      )
      const recreated = await download()
      worker.clock.set('2026-10-13T13:00:00.000Z')
      const refreshed = await download()

      expect([trashed.status, await trashed.text()]).toEqual([200, '{"hollware":"trashed"}'])
      expect([trashedLater.status, await trashedLater.text()]).toEqual([
        200,
        '{"hollware":"trashed"}',
      ])
      expect([recreated.status, refreshed.status]).toEqual([503, 404])
    } finally {
      await set('UPDATE sites SET deleted_at = NULL, created_at = ?1 WHERE id = ?2', created)
    }
  })
})
