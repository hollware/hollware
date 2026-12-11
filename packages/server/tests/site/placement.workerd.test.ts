import { newId, siteDefinitionData } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import type { D1Like } from '../../src/db/d1.ts'
import { d1Catalog, d1Uploads } from '../../src/media/cloudflare.ts'
import { handlers } from '../../src/ops/index.ts'
import { createRpc } from '../../src/rpc/methods.ts'
import { contentStore, siteDb } from '../../src/site/content.ts'
import { seedToken } from '../auth/support.ts'
import { adminPerson, call } from '../http/admin-session.ts'
import { boot, CONFIG, NOW, SITE, SITE_KEY, testClock } from '../http/support.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { siteSql } from '../support/store.ts'

const LATER = '2026-10-13T12:05:00.000Z'

const MARKDOWN = '---\ntitle: On its object\n---\n\nKept by the site.\n'

type Booted = ReturnType<typeof boot>

interface Queued {
  readonly site: string
  readonly id: string
}

async function onItsObject(
  config = CONFIG,
  more: Record<string, unknown> = {},
): Promise<{ worker: Booted; token: string; userId: string; queued: Queued[] }> {
  const queued: Queued[] = []
  const worker = boot({
    config,
    handlers,
    bindings: {
      SITES: env.SITES,
      EVENTS: {
        sendBatch: async (messages: Iterable<{ readonly body: Queued }>) => {
          for (const message of messages) queued.push(message.body)
        },
      },
      ...more,
    },
    secrets: { HOLLWARE_SECRET: 'a-secret-of-the-site-placement-test' },
  })
  await worker.ready()
  await env.DB.prepare("UPDATE sites SET store = 'site' WHERE id = ?1").bind(SITE_KEY).run()
  const row = await env.DB.prepare(
    'SELECT definition, version, created_at, updated_at FROM sites WHERE id = ?1',
  )
    .bind(SITE_KEY)
    .first<{ definition: string; version: number; created_at: string; updated_at: string }>()
  if (row === null) throw new Error('The test site is not defined')
  await env.SITES.get(env.SITES.idFromName(SITE_KEY)).putSite({
    id: SITE_KEY,
    definition: row.definition,
    version: row.version,
    deletedAt: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
  const { token, userId } = await seedToken(env.DB, SITE_KEY)
  return { worker, token, userId, queued }
}

function op(worker: Booted, name: string, token: string, body: unknown) {
  return worker.send(`/v1/ops/${name}`, {
    method: 'POST',
    token,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function memoryBucket() {
  const objects = new Map<string, string>()
  return {
    objects,
    head: async (key: string) => (objects.has(key) ? { key } : null),
    put: async (key: string, value: string) => {
      objects.set(key, value)
    },
    list: async ({ prefix }: { readonly prefix: string }) => ({
      objects: [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, size: value.length, uploaded: new Date(NOW) })),
      truncated: false,
    }),
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) objects.delete(key)
    },
  }
}

const embeddingsOf = {
  AI: {
    run: async (_model: string, input: { text: string[] }) => ({
      data: input.text.map(() => [0.6, 0.8]),
    }),
  },
  VECTORIZE: {
    upsert: async () => ({}),
    deleteByIds: async () => ({}),
    getByIds: async (ids: string[]) => ids.map((id) => ({ id, values: [0.6, 0.8] })),
    query: async () => ({ matches: [] }),
  },
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

async function seedImage(userId: string): Promise<string> {
  const id = `ast_${crypto.randomUUID().replaceAll('-', '').slice(0, 26)}`
  await env.MEDIA.put(`sites/${SITE_KEY}/${id}`, PNG, {
    httpMetadata: { contentType: 'image/png' },
  })
  await env.MEDIA.put(`originals/${SITE_KEY}/${id}`, PNG, {
    httpMetadata: { contentType: 'image/png' },
  })
  await d1Catalog(siteSql(SITE_KEY)).insert({
    id,
    site: SITE_KEY,
    sha256: id.slice(4).padEnd(64, '0'),
    format: 'image/png',
    width: 640,
    height: 480,
    bytes: PNG.length,
    widths: [],
    originalFormat: 'image/png',
    originalBytes: PNG.length,
    alt: 'Kept by the site',
    filename: 'kept.png',
    createdBy: userId,
    createdAt: NOW,
  })
  return id
}

async function draft(worker: Booted, token: string, slug: string) {
  const response = await op(worker, 'create_draft', token, {
    collection: 'blog',
    locale: 'en',
    slug,
    markdown: MARKDOWN,
  })
  return response.json<{ outcome: string; entry: { id: string; version: number } }>()
}

async function statusIn(slug: string): Promise<{ d1: string[]; object: string[] }> {
  const query = 'SELECT status FROM entries WHERE site_id = ?1 AND slug = ?2'
  const d1 = await env.DB.prepare(query).bind(SITE_KEY, slug).all<{ status: string }>()
  const object = await siteSql(SITE_KEY)
    .prepare(query)
    .bind(SITE_KEY, slug)
    .all<{ status: string }>()
  return {
    d1: d1.results.map((row) => row.status),
    object: object.results.map((row) => row.status),
  }
}

function withReviewer(agent: string, binding: string) {
  const site = CONFIG.sites?.[SITE_KEY]
  if (site === undefined) throw new Error('The test config has no site')
  return {
    ...CONFIG,
    sites: {
      [SITE_KEY]: {
        ...site,
        review: { requireAgents: true },
        agents: [
          {
            name: 'reviewer',
            member: agent,
            events: ['review.requested' as const],
            delivery: { kind: 'binding' as const, binding },
          },
        ],
      },
    },
  }
}

async function seedReviewer(agent: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, role, kind, created_at, updated_at) VALUES (?1, 'reviewer', 'reviewer', 'agent', ?2, ?2)",
    ).bind(agent, NOW),
    env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
    ).bind(newId('mbr'), SITE_KEY, agent, NOW),
  ])
}

async function askReview(worker: Booted, token: string, slug: string) {
  const created = await draft(worker, token, slug)
  const asked = await (
    await op(worker, 'request_review', token, {
      id: created.entry.id,
      version: created.entry.version,
    })
  ).json<{ review: { id: string } }>()
  const { results } = await siteSql(SITE_KEY)
    .prepare(
      "SELECT id FROM outbox WHERE site_id = ?1 AND kind = 'review.requested' AND json_extract(payload, '$.review.id') = ?2",
    )
    .bind(SITE_KEY, asked.review.id)
    .all<{ id: string }>()
  const events = results.map((one) => ({
    body: { site: SITE_KEY, id: one.id },
    ack: () => undefined,
    retry: () => undefined,
  }))
  return { review: asked.review.id, events }
}

describe('a site whose store is its object', () => {
  it('writes and reads its content there, through the operations, not through D1', async () => {
    const { worker, token } = await onItsObject()

    const created = await draft(worker, token, 'written-there')
    const read = await op(worker, 'get_entry', token, {
      collection: 'blog',
      locale: 'en',
      slug: 'written-there',
    })

    expect(created.outcome).toBe('saved')
    expect((await read.json<{ entry: { id: string } }>()).entry.id).toBe(created.entry.id)
    expect(await statusIn('written-there')).toEqual({ d1: [], object: ['draft'] })
  })

  it('publishes a scheduled entry there when the cron finds it due', async () => {
    const { worker, token } = await onItsObject()
    const created = await draft(worker, token, 'scheduled-there')
    const scheduled = await op(worker, 'publish', token, {
      id: created.entry.id,
      version: created.entry.version,
      publishAt: LATER,
    })
    const before = await statusIn('scheduled-there')

    worker.clock.set(LATER)
    await worker.worker.scheduled(
      { scheduledTime: Date.parse(LATER), cron: '* * * * *', noRetry: () => undefined },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    expect(scheduled.status).toBe(200)
    expect(before).toEqual({ d1: [], object: ['scheduled'] })
    expect(await statusIn('scheduled-there')).toEqual({ d1: [], object: ['published'] })
  })

  it('serves what it published to the read API, from there', async () => {
    const { worker, token } = await onItsObject()
    const created = await draft(worker, token, 'read-there')
    await op(worker, 'publish', token, { id: created.entry.id, version: created.entry.version })
    const reader = await seedToken(env.DB, SITE_KEY, { scopes: ['content:read'] })

    const read = await worker.send('/v1/blog/en/read-there', { token: reader.token })

    expect(read.status).toBe(200)
    expect((await read.json<{ entry: { id: string } }>()).entry.id).toBe(created.entry.id)
  })

  it('finds its entries for the admin there', async () => {
    const { worker, token } = await onItsObject()
    const created = await draft(worker, token, 'found-there')
    const person = await adminPerson(worker, 'owner')
    const asked = { entryId: created.entry.id, markdown: MARKDOWN }

    const answers = []
    for (const path of ['/v1/admin/presence', '/v1/admin/preview/document', '/v1/admin/preview']) {
      answers.push((await call(worker, person.access, path, asked)).status)
    }

    expect(answers).toEqual([200, 200, 200])
  })

  it('is asked once a minute by the cron when nothing is due there, past its daily backup', async () => {
    const calls: string[] = []
    const counted = {
      idFromName: (name: string) => env.SITES.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = env.SITES.get(id)
        return {
          putSite: (row: Parameters<typeof stub.putSite>[0]) => stub.putSite(row),
          run: (statements: Parameters<typeof stub.run>[0]) => {
            calls.push('run')
            return stub.run(statements)
          },
          call: (method: string, args: readonly unknown[], now: string) => {
            calls.push(method)
            return stub.call(method, args, now)
          },
        }
      },
    }
    const { worker } = await onItsObject(CONFIG, {
      SITES: counted,
      MEDIA: env.MEDIA,
      ...embeddingsOf,
    })
    const cron = async () => {
      await worker.worker.scheduled(
        { scheduledTime: Date.parse(LATER), cron: '* * * * *', noRetry: () => undefined },
        worker.env,
        worker.ctx,
      )
      await worker.settle()
    }
    await cron()
    calls.length = 0

    await cron()

    expect(calls).toEqual(['run'])
  })

  it('runs the work of its cron there: reparses, backs up and indexes what it keeps', async () => {
    const backups = memoryBucket()
    const { worker, token } = await onItsObject(CONFIG, { BACKUPS: backups, ...embeddingsOf })
    const created = await draft(worker, token, 'cron-there')
    await op(worker, 'publish', token, { id: created.entry.id, version: created.entry.version })
    await worker.settle()
    const related = await draft(worker, token, 'related-there')
    await op(worker, 'publish', token, { id: related.entry.id, version: related.entry.version })
    await worker.settle()
    const cron = async () => {
      await worker.worker.scheduled(
        { scheduledTime: Date.parse(LATER), cron: '* * * * *', noRetry: () => undefined },
        worker.env,
        worker.ctx,
      )
      await worker.settle()
    }
    await cron()
    backups.objects.clear()
    await siteSql(SITE_KEY)
      .prepare(
        "UPDATE entry_embeddings SET related = '[]', updated_at = '2026-10-01T00:00:00.000Z' WHERE entry_id = ?1",
      )
      .bind(related.entry.id)
      .run()
    await siteSql(SITE_KEY)
      .prepare("UPDATE revisions SET pipeline_version = '1' WHERE entry_id = ?1")
      .bind(created.entry.id)
      .run()
    await siteSql(SITE_KEY)
      .prepare('DELETE FROM entry_embeddings WHERE entry_id = ?1')
      .bind(created.entry.id)
      .run()

    await cron()

    expect(
      await siteSql(SITE_KEY)
        .prepare('SELECT DISTINCT pipeline_version AS v FROM revisions WHERE entry_id = ?1')
        .bind(created.entry.id)
        .all(),
    ).toMatchObject({ results: [{ v: '3' }] })
    expect(
      await siteSql(SITE_KEY)
        .prepare('SELECT count(*) AS n FROM entry_embeddings WHERE entry_id = ?1')
        .bind(created.entry.id)
        .first<number>('n'),
    ).toBe(1)
    expect(
      await siteSql(SITE_KEY)
        .prepare('SELECT updated_at AS at FROM entry_embeddings WHERE entry_id = ?1')
        .bind(related.entry.id)
        .first<string>('at'),
    ).toBe('2026-10-13T12:00:00.000Z')
    expect(backups.objects.get(`backups/${SITE_KEY}/2026-10-13.json`)).toContain('cron-there')
  })

  it('keeps its images there, for the operations, the original and the preview of the admin', async () => {
    const { worker, token } = await onItsObject(CONFIG, { MEDIA: env.MEDIA })
    const person = await adminPerson(worker, 'owner')
    const id = await seedImage(person.userId)
    const created = await draft(worker, token, 'pictured-there')

    const got = await op(worker, 'get_asset', token, { id })
    const original = await worker.send(`/v1/assets/${id}/original`, { token })
    const previewed = await call(worker, person.access, '/v1/admin/preview/document', {
      entryId: created.entry.id,
      markdown: `${MARKDOWN}\n![Kept](asset:${id})\n`,
    })

    expect(got.status).toBe(200)
    expect(await got.json()).toMatchObject({ asset: { id, alt: 'Kept by the site' } })
    expect(original.status).toBe(200)
    expect(previewed.status).toBe(200)
    expect(JSON.stringify(await previewed.json())).toContain('"width":"640"')
  })

  it('aborts there an upload that expired, when the cron runs', async () => {
    const { worker } = await onItsObject(CONFIG, { MEDIA: env.MEDIA })
    const uploads = d1Uploads(siteSql(SITE_KEY))
    const id = newId('upl')
    const key = `uploads/${SITE_KEY}/${crypto.randomUUID()}`
    const { uploadId } = await env.MEDIA.createMultipartUpload(key)
    const started = await uploads.insert(
      {
        id,
        site: SITE_KEY,
        key,
        multipartId: uploadId,
        filename: 'late.mp4',
        alt: 'Never finished',
        bytes: 10,
        partBytes: 5_242_880,
        createdBy: newId('usr'),
        expiresAt: '2026-10-12T00:00:00.000Z',
        claimedAt: null,
        createdAt: '2026-10-11T00:00:00.000Z',
      },
      5,
    )

    await worker.worker.scheduled(
      { scheduledTime: Date.parse(LATER), cron: '* * * * *', noRetry: () => undefined },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    expect(started).toBe(true)
    expect(await uploads.byId(SITE_KEY, id)).toBeNull()
  })

  it('reads its images there for a site over RPC', async () => {
    const { worker, token } = await onItsObject(CONFIG, { MEDIA: env.MEDIA })
    const person = await adminPerson(worker, 'owner')
    const id = await seedImage(person.userId)
    const created = await op(worker, 'create_draft', token, {
      collection: 'blog',
      locale: 'en',
      slug: 'pictured-over-rpc',
      markdown: `${MARKDOWN}\n![Kept](asset:${id})\n`,
    })
    const entry = (await created.json<{ entry: { id: string; version: number } }>()).entry
    await op(worker, 'publish', token, { id: entry.id, version: entry.version })
    await worker.settle()
    const rpc = createRpc(
      {
        placement: () => 'site',
        sites: new Map([[SITE_KEY, SITE]]),
        handlers,
        clock: testClock(),
        log: () => {},
      },
      {
        DB: env.DB,
        SITES: env.SITES,
        MEDIA: env.MEDIA,
        HOLLWARE_SECRET: 's'.repeat(32),
        HOLLWARE_PUBLIC_URL: 'https://cms.example.com',
      },
    )

    const read = await rpc.getEntry(SITE_KEY, 'blog', 'pictured-over-rpc', 'en', {
      formats: ['document'],
    })

    expect(JSON.stringify(read.entry?.document)).toContain('"width":"640"')
  })

  it('deletes for ever there an entry of its trash, from the admin', async () => {
    const { worker, token } = await onItsObject()
    const created = await draft(worker, token, 'purged-there')
    await op(worker, 'delete_entry', token, {
      id: created.entry.id,
      version: created.entry.version,
    })
    const person = await adminPerson(worker, 'owner')

    const purged = await call(
      worker,
      person.access,
      `/v1/admin/entries/${created.entry.id}/purge`,
      {},
    )

    expect(purged.status).toBe(200)
    expect(await statusIn('purged-there')).toEqual({ d1: [], object: [] })
  })

  it('reads over RPC what it published last, not what the cache kept', async () => {
    const { worker, token } = await onItsObject()
    const created = await draft(worker, token, 'cached-there')
    const first = await op(worker, 'publish', token, {
      id: created.entry.id,
      version: created.entry.version,
    })
    const published = (await first.json<{ entry: { version: number } }>()).entry
    const rpc = new worker.worker.Hollware(worker.ctx, worker.env)
    const before = await rpc.getEntry(SITE_KEY, 'blog', 'cached-there', 'en')
    const updated = await op(worker, 'update_draft', token, {
      id: created.entry.id,
      version: published.version,
      markdown: MARKDOWN.replace('On its object', 'Changed on its object'),
    })
    const changed = (await updated.json<{ entry: { version: number } }>()).entry
    await op(worker, 'publish', token, { id: created.entry.id, version: changed.version })

    const after = await rpc.getEntry(SITE_KEY, 'blog', 'cached-there', 'en')

    expect([before.entry?.frontmatter['title'], after.entry?.frontmatter['title']]).toEqual([
      'On its object',
      'Changed on its object',
    ])
  })

  it('changes its structure there first, and then in D1 for the registry', async () => {
    const { worker, token, userId } = await onItsObject()
    const read = await op(worker, 'get_structure', token, {})
    const { version } = await read.json<{ version: number }>()
    const draftOf = await draft(worker, token, 'counted-there')

    const refusing = await op(worker, 'set_collection', token, {
      version,
      name: 'blog',
      collection: {
        schema: {
          type: 'object',
          required: ['subtitle'],
          properties: { subtitle: { type: 'string' } },
        },
        routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
      },
      confirm: false,
    })
    const set = await op(worker, 'set_collection', token, {
      version,
      name: 'notes',
      collection: {
        schema: { type: 'object' },
        routes: { en: '/notes/:slug/', es: '/es/notes/:slug/' },
      },
      confirm: true,
    })
    const asked = await op(worker, 'delete_site', token, { key: SITE_KEY, confirm: false })
    const trashed = await op(worker, 'delete_site', token, { key: SITE_KEY, confirm: true })
    const inTrash = await env.DB.prepare('SELECT deleted_at FROM sites WHERE id = ?1')
      .bind(SITE_KEY)
      .first<string | null>('deleted_at')
    const restored = await createStructureStore(
      env.DB,
      () => new Date(LATER),
      () => siteSql(SITE_KEY),
    ).restore(SITE_KEY, { userId, meta: null })
    const rowOf = (db: D1Like) =>
      db
        .prepare(
          "SELECT version, json_type(definition, '$.collections.notes') AS notes, deleted_at FROM sites WHERE id = ?1",
        )
        .bind(SITE_KEY)
        .first()

    expect(draftOf.outcome).toBe('saved')
    expect(await refusing.json()).toMatchObject({
      outcome: 'needs_confirmation',
      impact: {
        refused: [{ collection: 'blog', examples: expect.arrayContaining(['counted-there']) }],
      },
    })
    expect(await set.json()).toEqual({ outcome: 'updated', version: version + 1 })
    expect(await asked.json()).toEqual({
      outcome: 'needs_confirmation',
      entries: expect.any(Number),
    })
    expect([trashed.status, inTrash, restored]).toEqual([200, NOW, true])
    const row = { version: version + 3, notes: 'object', deleted_at: null }
    expect([await rowOf(siteSql(SITE_KEY)), await rowOf(env.DB)]).toEqual([row, row])
    expect(
      await env.DB.prepare(
        'SELECT version, after IS NULL AS gone FROM site_changes WHERE site_id = ?1 AND version > ?2 ORDER BY version',
      )
        .bind(SITE_KEY, version)
        .all(),
    ).toMatchObject({
      results: [
        { version: version + 1, gone: 0 },
        { version: version + 2, gone: 1 },
        { version: version + 3, gone: 0 },
      ],
    })
    expect(
      await siteSql(SITE_KEY)
        .prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'site.changed' AND created_at = ?1")
        .bind(NOW)
        .first<number>('n'),
    ).toBe(1)
    expect(
      await createStructureStore(
        siteSql('tests:no-site'),
        () => new Date(NOW),
        () => siteSql(SITE_KEY),
      ).read(SITE_KEY),
    ).toMatchObject({ version: version + 3, deletedAt: null })
  })

  it('refuses there a structure that would leave an entry too deep', async () => {
    const key = 'deep-there'
    await env.SITES.get(env.SITES.idFromName(key)).putSite({
      id: key,
      definition: '{}',
      version: 1,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    })
    await siteSql(key)
      .prepare(
        "INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev, created_at, updated_at, slug_path) VALUES (?1, ?2, 'docs', 'en', 'child', 'draft', 1, ?3, ?4, ?4, 'parent/child')",
      )
      .bind(newId('ent'), key, newId('rev'), NOW)
      .run()

    const written = await createStructureStore(
      siteSql('tests:no-site'),
      () => new Date(LATER),
      () => siteSql(key),
    ).write({
      site: key,
      expected: 1,
      definition: siteDefinitionData.parse({
        locales: ['en'],
        defaultLocale: 'en',
        collections: {},
      }),
      actor: { userId: newId('usr'), meta: null },
      depths: [{ collection: 'docs', maxDepth: 1 }],
    })

    expect(written).toBe('too_deep')
  })

  it('reads a site that moves from D1, which refuses its writes, with no SiteStore', () => {
    expect(siteDb({ DB: env.DB }, 'moving', SITE_KEY)).toBe(env.DB)
    expect(() => contentStore({ DB: env.DB }, 'moving')).not.toThrow()
  })

  it('is refused by a Worker that binds no SITES, rather than read from D1', () => {
    expect(() => contentStore({ DB: env.DB }, 'site')).toThrow(
      'A site keeps its content in a SiteStore, and this Worker binds no SITES',
    )
    expect(() => siteDb({ DB: env.DB }, 'site', SITE_KEY)).toThrow(
      'A site keeps its content in a SiteStore, and this Worker binds no SITES',
    )
  })

  it('keeps its events there: sent to the queue, given up on, listed and sent again in the admin', async () => {
    const { worker, token, queued } = await onItsObject()
    const created = await draft(worker, token, 'events-there')
    await op(worker, 'publish', token, { id: created.entry.id, version: created.entry.version })
    await worker.settle()
    const event = queued.find((message) => message.site === SITE_KEY)?.id ?? ''
    const object = siteSql(SITE_KEY)
    const sent = await object
      .prepare(
        'SELECT count(*) AS n FROM outbox WHERE site_id = ?1 AND id = ?2 AND sent_at IS NOT NULL',
      )
      .bind(SITE_KEY, event)
      .first<number>('n')
    await object
      .prepare(
        `INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, last_error, created_at, updated_at)
          VALUES ('dlv_hook', ?1, ?2, 'webhook:site', 6, NULL, 'down', ?3, ?3),
                 ('dlv_agent', ?1, ?2, 'agent:reviewer', 1, NULL, 'down', ?3, ?3)`,
      )
      .bind(SITE_KEY, event, '2026-10-13T12:00:00.000Z')
      .run()
    await worker.worker.queue(
      {
        queue: 'hollware-events-dlq',
        messages: [
          { body: { site: SITE_KEY, id: event }, ack: () => undefined, retry: () => undefined },
        ],
      },
      worker.env,
      worker.ctx,
    )
    const abandoned = await object
      .prepare('SELECT abandoned_at IS NOT NULL AS gone FROM outbox WHERE id = ?1')
      .bind(event)
      .first<number>('gone')
    const person = await adminPerson(worker, 'owner')
    const failed = await (
      await call(worker, person.access, '/v1/admin/deliveries')
    ).json<{ deliveries: { event: string }[] }>()
    const agents = await (
      await call(worker, person.access, '/v1/admin/agents/deliveries')
    ).json<{ deliveries: { event: string; agent: string }[] }>()
    const again = await call(worker, person.access, `/v1/admin/events/${event}/retry`, {})

    expect([sent, abandoned]).toEqual([1, 1])
    expect(failed.deliveries.map((one) => one.event)).toEqual([event, event])
    expect(agents.deliveries.map((one) => [one.event, one.agent])).toEqual([[event, 'reviewer']])
    expect(again.status).toBe(200)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM outbox').first<number>('n')).toBe(0)
  })

  it('delivers to its agents with a grant kept in D1 that lets them in, and records the delivery there', async () => {
    const agent = newId('usr')
    const handled: string[] = []
    const { worker, token } = await onItsObject(withReviewer(agent, 'AGENTS'), {
      AGENTS: {
        handle: async (_payload: unknown, grant: { readonly token: string }) =>
          void handled.push(grant.token),
      },
    })
    await seedReviewer(agent)
    const { events } = await askReview(worker, token, 'delivered-there')

    await worker.worker.queue(
      { queue: 'hollware-events', messages: events },
      worker.env,
      worker.ctx,
    )
    const grant = handled[0] ?? ''
    const listed = await op(worker, 'list_entries', grant, { collection: 'blog' })
    const bound = await new worker.worker.HollwareOps(worker.ctx, worker.env).ops(
      'list_entries',
      { collection: 'blog' },
      { token: grant },
    )

    expect(handled).toHaveLength(1)
    expect(listed.status).toBe(200)
    expect(bound).toMatchObject({ entries: expect.any(Array) })
    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM agent_grants WHERE user_id = ?1')
        .bind(agent)
        .first<number>('n'),
    ).toBe(1)
    expect(
      await siteSql(SITE_KEY)
        .prepare(
          "SELECT count(*) AS n FROM deliveries WHERE subscriber = 'agent:reviewer' AND delivered_at IS NOT NULL",
        )
        .first<number>('n'),
    ).toBe(1)
  })

  it('marks there the run of an agent whose event was given up on', async () => {
    const agent = newId('usr')
    const { worker, token } = await onItsObject(withReviewer(agent, 'MISSING'))
    await seedReviewer(agent)
    const { review, events } = await askReview(worker, token, 'reviewed-there')

    await worker.worker.queue(
      { queue: 'hollware-events', messages: events },
      worker.env,
      worker.ctx,
    )
    await worker.worker.queue(
      { queue: 'hollware-events-dlq', messages: events },
      worker.env,
      worker.ctx,
    )

    expect(
      await siteSql(SITE_KEY)
        .prepare('SELECT agent, status FROM review_agent_runs WHERE review_id = ?1')
        .bind(review)
        .all(),
    ).toMatchObject({ results: [{ agent: 'reviewer', status: 'failed' }] })
  })
})
