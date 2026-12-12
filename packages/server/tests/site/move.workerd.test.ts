import { defineConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'

import type { D1Like } from '../../src/db/d1.ts'
import { handlers } from '../../src/ops/index.ts'
import { siteDb } from '../../src/site/content.ts'
import { moveSite, type MoveTarget } from '../../src/site/move.ts'
import { retireCopy } from '../../src/site/retire.ts'
import { SITE_TABLES } from '../../src/site/tables.ts'
import { seedToken } from '../auth/support.ts'
import { createHollwareWith, everyHandler } from '../../src/compose.ts'
import {
  boot,
  captureLogs,
  CONFIG,
  HOST,
  PUBLIC_URL,
  restoreLogs,
  SITE_KEY,
} from '../http/support.ts'

afterEach(() => {
  restoreLogs()
})

type Booted = ReturnType<typeof boot>

const COUNTED = SITE_TABLES.filter((table) => table !== 'sites')

const markdown = (title: string) => `---\ntitle: ${title}\n---\n\nA body about ${title}.\n`

function op(worker: Booted, name: string, token: string, body: unknown) {
  return worker.send(`/v1/ops/${name}`, {
    method: 'POST',
    token,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function siteInD1(
  bindings: Record<string, unknown> = { SITES: env.SITES },
): Promise<{ worker: Booted; site: string; token: string }> {
  const site = `move-${crypto.randomUUID().slice(0, 8)}`
  const definition = CONFIG.sites?.[SITE_KEY]
  if (definition === undefined) throw new Error('The test config has no site')
  const worker = boot({
    config: defineConfig({ sites: { [site]: definition } }),
    handlers,
    bindings,
    secrets: { HOLLWARE_SECRET: 'a-secret-of-the-site-move-test' },
  })
  await worker.ready()
  const { token } = await seedToken(env.DB, site)
  for (const slug of ['moved-first', 'moved-second', 'moved-third']) {
    const created = await op(worker, 'create_draft', token, {
      collection: 'blog',
      locale: 'en',
      slug,
      markdown: markdown(slug),
    })
    const { entry } = await created.json<{ entry: { id: string; version: number } }>()
    if (slug !== 'moved-third') {
      await op(worker, 'publish', token, { id: entry.id, version: entry.version })
    }
  }
  await worker.settle()
  return { worker, site, token }
}

const object = (site: string): D1Like => siteDb(env, 'site', site)

const target = (site: string): MoveTarget => {
  const stub = env.SITES.get(env.SITES.idFromName(site))
  return { content: object(site), putSite: (row) => stub.putSite(row) }
}

const startMove = (site: string) =>
  env.DB.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()

const storeOf = (site: string) =>
  env.DB.prepare('SELECT store FROM sites WHERE id = ?1').bind(site).first<string>('store')

async function countsIn(db: D1Like, site: string): Promise<Record<string, number>> {
  const results = await db.batch<{ n: number }>(
    COUNTED.map((table) =>
      db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE site_id = ?1`).bind(site),
    ),
  )
  return Object.fromEntries(
    COUNTED.map((table, index) => [table, results[index]?.results[0]?.n ?? 0]),
  )
}

async function cron(worker: Booted) {
  await worker.worker.scheduled(
    { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined },
    worker.env,
    worker.ctx,
  )
  await worker.settle()
}

describe('a site that moves from D1 to its SiteStore', () => {
  it('is moved by the cron, and then reads, searches and writes there', async () => {
    const { worker, site, token } = await siteInD1()
    const held = await countsIn(env.DB, site)
    await startMove(site)

    await cron(worker)

    expect(await storeOf(site)).toBe('site')
    expect(held).toMatchObject({ entries: 3, revisions: 3, publications: 2, entries_fts: 2 })
    expect(await countsIn(object(site), site)).toEqual(held)
    const found = await op(worker, 'search', token, { query: 'moved-second' })
    expect(await found.json()).toMatchObject({
      results: [{ entry: { path: '/blog/moved-second/' } }],
    })
    const written = await op(worker, 'create_draft', token, {
      collection: 'blog',
      locale: 'en',
      slug: 'after-the-move',
      markdown: markdown('after-the-move'),
    })
    expect(written.status).toBe(200)
    const where = 'SELECT count(*) AS n FROM entries WHERE site_id = ?1 AND slug = ?2'
    expect([
      await env.DB.prepare(where).bind(site, 'after-the-move').first<number>('n'),
      await object(site).prepare(where).bind(site, 'after-the-move').first<number>('n'),
    ]).toEqual([0, 1])
  })

  it('takes the definition of its config along when it moves before its first request', async () => {
    const site = `fresh-${crypto.randomUUID().slice(0, 8)}`
    const definition = CONFIG.sites?.[SITE_KEY]
    if (definition === undefined) throw new Error('The test config has no site')
    const booted = boot({ handlers, bindings: { SITES: env.SITES } })
    const worker = createHollwareWith(
      defineConfig({ sites: { [site]: definition } }),
      everyHandler(handlers),
    )
    const { token } = await seedToken(env.DB, site)
    await startMove(site)

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined },
      booted.env,
      booted.ctx,
    )
    await booted.settle()

    expect(await storeOf(site)).toBe('site')
    const structure = await worker.fetch(
      new Request(new URL('/v1/ops/get_structure', PUBLIC_URL), {
        method: 'POST',
        headers: {
          host: HOST,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: '{}',
      }),
      booted.env,
      booted.ctx,
    )
    expect(structure.status).toBe(200)
    expect(await structure.json()).toMatchObject({
      version: 1,
      definition: { locales: ['en', 'es'], collections: { blog: {} } },
    })
  })

  it('carries the journal of what the site publishes, with no echo of the copy, and journals on in its SiteStore', async () => {
    const { worker, site, token } = await siteInD1()
    const listed = await op(worker, 'list_entries', token, { collection: 'blog', locale: 'en' })
    const { entries } = await listed.json<{
      entries: { id: string; slug: string; version: number }[]
    }>()
    const byslug = new Map(entries.map((entry) => [entry.slug, entry]))
    const first = byslug.get('moved-first')
    const third = byslug.get('moved-third')
    await op(worker, 'move_entry', token, {
      id: first?.id,
      version: first?.version,
      slug: 'renamed',
    })
    const journal = 'SELECT seq, subject FROM production_changes WHERE site_id = ?1 ORDER BY seq'
    const held = (await env.DB.prepare(journal).bind(site).all()).results
    await startMove(site)

    await cron(worker)
    await op(worker, 'publish', token, { id: third?.id, version: third?.version })

    expect(held).toEqual([
      { seq: 1, subject: 'entry' },
      { seq: 2, subject: 'entry' },
      { seq: 3, subject: 'redirect' },
      { seq: 4, subject: 'entry' },
    ])
    expect((await object(site).prepare(journal).bind(site).all()).results).toEqual([
      ...held,
      { seq: 5, subject: 'entry' },
    ])
  })

  it('moves a pending review without a second event of it', async () => {
    const { worker, site, token } = await siteInD1()
    const listed = await op(worker, 'list_entries', token, { collection: 'blog', locale: 'en' })
    const { entries } = await listed.json<{ entries: { id: string; version: number }[] }>()
    for (const entry of entries) {
      await op(worker, 'request_review', token, { id: entry.id, version: entry.version })
    }
    const events = 'SELECT id FROM outbox WHERE site_id = ?1 ORDER BY id'
    const held = (await env.DB.prepare(events).bind(site).all()).results
    await startMove(site)

    await cron(worker)

    expect(await storeOf(site)).toBe('site')
    expect(held.length).toBe(5)
    expect((await object(site).prepare(events).bind(site).all()).results).toEqual(held)
  })

  it('copies the site row, with its content version', async () => {
    const { site } = await siteInD1()
    await env.DB.prepare('UPDATE sites SET content_version = 41 WHERE id = ?1').bind(site).run()
    await startMove(site)

    await moveSite(env.DB, target(site), site)

    const query = 'SELECT definition, version, content_version FROM sites WHERE id = ?1'
    expect(await object(site).prepare(query).bind(site).first()).toEqual(
      await env.DB.prepare(query).bind(site).first(),
    )
    expect(
      await object(site)
        .prepare('SELECT content_version FROM sites WHERE id = ?1')
        .bind(site)
        .first<number>('content_version'),
    ).toBe(41)
  })

  it('keeps the generation and the hash of a ChangeSet, so an approval of it stays valid', async () => {
    const { worker, site, token } = await siteInD1()
    const opened = await op(worker, 'create_changeset', token, { title: 'Campaign' })
    const { changeset } = await opened.json<{ changeset: { id: string } }>()
    const listed = await op(worker, 'list_entries', token, { collection: 'blog', locale: 'en' })
    const { entries } = await listed.json<{
      entries: { id: string; slug: string; version: number }[]
    }>()
    for (const entry of entries.filter((row) => row.slug !== 'moved-third')) {
      await op(worker, 'update_draft', token, {
        id: entry.id,
        version: entry.version,
        changeset: changeset.id,
        markdown: markdown(`${entry.slug} in the campaign`),
      })
    }
    const read = async () => {
      const got = await op(worker, 'get_changeset', token, { id: changeset.id })
      const body = await got.json<{ changeset: { generation: number }; hash: string }>()
      return { generation: body.changeset.generation, hash: body.hash }
    }
    const held = await read()
    await startMove(site)

    await cron(worker)

    expect(await storeOf(site)).toBe('site')
    expect(held.generation).toBe(2)
    expect(await read()).toEqual(held)
  })

  it('resumes a move that stopped halfway, a page at a time', async () => {
    const { site } = await siteInD1()
    const held = await countsIn(env.DB, site)
    await startMove(site)
    const real = target(site)
    let batches = 0
    const failing: MoveTarget = {
      ...real,
      content: {
        prepare: (query) => real.content.prepare(query),
        batch: async (statements) => {
          batches += 1
          if (batches > 3) throw new Error('The object went away')
          return real.content.batch(statements)
        },
      },
    }

    await expect(moveSite(env.DB, failing, site, 1)).rejects.toThrow('The object went away')
    expect(await storeOf(site)).toBe('moving')
    const outcome = await moveSite(env.DB, real, site, 1)

    expect(outcome).toBe('moved')
    expect(await storeOf(site)).toBe('site')
    expect(await countsIn(object(site), site)).toEqual(held)
  })

  it('stays moving when the object holds fewer rows than D1', async () => {
    const { site } = await siteInD1()
    await startMove(site)
    const real = target(site)
    let dropped = false
    const dropping: MoveTarget = {
      ...real,
      content: {
        prepare: (query) => real.content.prepare(query),
        batch: (statements) =>
          real.content.batch(
            statements.filter((statement) => {
              const query: unknown = Reflect.get(statement, 'query')
              if (dropped || typeof query !== 'string') return true
              dropped = query.startsWith('INSERT INTO "publications"')
              return !dropped
            }),
          ),
      },
    }

    await expect(moveSite(env.DB, dropping, site, 2)).rejects.toThrow(
      `The move of the site ${site} holds 1 of the 2 rows of publications`,
    )
    expect(await storeOf(site)).toBe('moving')
  })

  it('leaves alone a site that is not moving', async () => {
    const { site } = await siteInD1()

    expect(await moveSite(env.DB, target(site), site)).toBe('not_moving')
    expect(await storeOf(site)).toBe('d1')
  })

  it('stays moving, and says why, on a Worker that binds no SITES', async () => {
    const { worker, site } = await siteInD1({})
    await startMove(site)
    const logs = captureLogs()

    await cron(worker)

    expect(await storeOf(site)).toBe('moving')
    expect(logs.entries()).toContainEqual({
      kind: 'site_move_failed',
      site,
      message: 'Error: A site moves to its SiteStore, and this Worker binds no SITES',
    })
  })
})

describe('the copy that D1 keeps of a site moved to its SiteStore', () => {
  const reviewed = async () => {
    const moved = await siteInD1()
    const listed = await op(moved.worker, 'list_entries', moved.token, {
      collection: 'blog',
      locale: 'en',
    })
    const { entries } = await listed.json<{ entries: { id: string; version: number }[] }>()
    for (const entry of entries) {
      await op(moved.worker, 'request_review', moved.token, {
        id: entry.id,
        version: entry.version,
      })
    }
    return moved
  }
  const none = Object.fromEntries(COUNTED.map((table) => [table, 0]))

  it('is retired by the cron once the site moved, and the site reads and writes on', async () => {
    const { worker, site, token } = await reviewed()
    await op(worker, 'create_changeset', token, { title: 'Planned' })
    await env.DB.prepare(
      "INSERT INTO releases (id, site_id, seq, kind, created_at, updated_at) VALUES (?1, ?2, 1, 'genesis', ?3, ?3)",
    )
      .bind(`rel_${site}`, site, '2026-12-12T00:00:00.000Z')
      .run()
    const held = await countsIn(env.DB, site)
    await startMove(site)

    await cron(worker)

    expect(held).toMatchObject({
      entries: 3,
      revisions: 3,
      reviews: 3,
      outbox: 5,
      changesets: 1,
      releases: 1,
    })
    expect(await countsIn(env.DB, site)).toEqual(none)
    expect(await countsIn(object(site), site)).toEqual(held)
    const found = await op(worker, 'search', token, { query: 'moved-first' })
    expect(await found.json()).toMatchObject({
      results: [{ entry: { path: '/blog/moved-first/' } }],
    })
    const written = await op(worker, 'create_draft', token, {
      collection: 'blog',
      locale: 'en',
      slug: 'after-the-copy',
      markdown: markdown('after-the-copy'),
    })
    expect(written.status).toBe(200)
  })

  it('is retired a page at a time, over as many runs as it takes', async () => {
    const { site } = await reviewed()
    const event = await env.DB.prepare('SELECT id FROM outbox WHERE site_id = ?1 LIMIT 1')
      .bind(site)
      .first<string>('id')
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'webhook:site', 1, ?4, ?4)`,
      ).bind(`dlv_${crypto.randomUUID()}`, site, event, '2026-12-11T00:00:00.000Z'),
      env.DB.prepare(
        'INSERT INTO anonymizations (id, site_id, user_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)',
      ).bind(`anm_${crypto.randomUUID()}`, site, 'usr_left', '2026-12-11T00:00:00.000Z'),
    ])
    await startMove(site)
    await moveSite(env.DB, target(site), site)

    const outcomes = []
    for (let run = 0; run < 40; run++) {
      const outcome = await retireCopy(env.DB, site, 2, 3)
      outcomes.push(outcome)
      if (outcome === 'retired') break
    }

    expect(outcomes.length).toBe(6)
    expect(outcomes.at(-1)).toBe('retired')
    expect(await countsIn(env.DB, site)).toEqual(none)
  })

  it('is kept while the site is in D1 or moving', async () => {
    const { site } = await siteInD1()
    const held = await countsIn(env.DB, site)

    const inD1 = await retireCopy(env.DB, site)
    await startMove(site)
    const moving = await retireCopy(env.DB, site)

    expect([inD1, moving]).toEqual(['not_moved', 'not_moved'])
    expect(await countsIn(env.DB, site)).toEqual(held)
  })

  it('leaves the history of the site append-only in its SiteStore', async () => {
    const { worker, site } = await siteInD1()
    await startMove(site)
    await cron(worker)

    await expect(
      object(site).prepare('DELETE FROM revisions WHERE site_id = ?1').bind(site).run(),
    ).rejects.toThrow('append-only: a revision is never deleted')
  })
})
