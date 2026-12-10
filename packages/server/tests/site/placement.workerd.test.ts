import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { handlers } from '../../src/ops/index.ts'
import { contentStore } from '../../src/site/content.ts'
import { seedToken } from '../auth/support.ts'
import { adminPerson, call } from '../http/admin-session.ts'
import { boot, SITE_KEY } from '../http/support.ts'
import { siteSql } from '../support/store.ts'

const LATER = '2026-10-13T12:05:00.000Z'

const MARKDOWN = '---\ntitle: On its object\n---\n\nKept by the site.\n'

type Booted = ReturnType<typeof boot>

async function onItsObject(): Promise<{ worker: Booted; token: string }> {
  const worker = boot({
    handlers,
    bindings: { SITES: env.SITES },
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
  const { token } = await seedToken(env.DB, SITE_KEY)
  return { worker, token }
}

function op(worker: Booted, name: string, token: string, body: unknown) {
  return worker.send(`/v1/ops/${name}`, {
    method: 'POST',
    token,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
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

  it('is refused by a Worker that binds no SITES, rather than read from D1', () => {
    expect(() => contentStore({ DB: env.DB }, 'site')).toThrow(
      'A site keeps its content in a SiteStore, and this Worker binds no SITES',
    )
  })
})
