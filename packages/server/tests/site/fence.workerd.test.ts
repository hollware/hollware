import { newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { handlers } from '../../src/ops/index.ts'
import { isFenced } from '../../src/ops/errors.ts'
import { seedToken } from '../auth/support.ts'
import { boot, SITE_KEY } from '../http/support.ts'

const AT = '2026-12-10T12:00:00.000Z'

async function siteIn(store: string): Promise<string> {
  const site = `fence-${store}-${crypto.randomUUID().slice(0, 8)}`
  await env.DB.prepare(
    'INSERT INTO sites (id, created_at, updated_at, store) VALUES (?1, ?2, ?2, ?3)',
  )
    .bind(site, AT, store)
    .run()
  return site
}

const event = (site: string, id: string) =>
  env.DB.prepare(
    "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, '{}', NULL, ?3, ?3)",
  ).bind(id, site, AT)

const moveTo = (site: string, store: string) =>
  env.DB.prepare('UPDATE sites SET store = ?2 WHERE id = ?1').bind(site, store).run()

describe('the fence of a site in D1', () => {
  it('keeps writing the content of a site kept in D1', async () => {
    const site = await siteIn('d1')
    const id = newId('evt')

    await event(site, id).run()
    await env.DB.prepare('UPDATE outbox SET sent_at = ?2 WHERE id = ?1').bind(id, AT).run()
    await env.DB.prepare('DELETE FROM outbox WHERE id = ?1').bind(id).run()

    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM outbox WHERE site_id = ?1')
        .bind(site)
        .first<number>('n'),
    ).toBe(0)
  })

  it('refuses the inserts and updates of a site that moves or lives in its SiteStore, and the deletes of one that moves', async () => {
    const moving = await siteIn('d1')
    const placed = await siteIn('d1')
    const id = newId('evt')
    const left = newId('evt')
    const gone = newId('evt')
    await event(moving, left).run()
    await event(placed, id).run()
    await event(placed, gone).run()
    await moveTo(moving, 'moving')
    await moveTo(placed, 'site')

    const refusals = await Promise.all(
      [
        event(moving, newId('evt')).run(),
        event(placed, newId('evt')).run(),
        env.DB.prepare('UPDATE outbox SET sent_at = ?2 WHERE id = ?1').bind(id, AT).run(),
        env.DB.prepare('DELETE FROM outbox WHERE id = ?1').bind(left).run(),
        env.DB.prepare('DELETE FROM outbox WHERE id = ?1').bind(gone).run(),
      ].map((write) =>
        write.then(
          () => 'written',
          (error: unknown) => (isFenced(error) ? 'refused' : String(error)),
        ),
      ),
    )

    expect(refusals).toEqual(['refused', 'refused', 'refused', 'refused', 'written'])
    expect(
      await env.DB.prepare('SELECT sent_at FROM outbox WHERE id = ?1').bind(id).first('sent_at'),
    ).toBeNull()
  })

  it('answers a write of a site that moves as unavailable for a minute, and still reads it', async () => {
    const worker = boot({ handlers, secrets: { HOLLWARE_SECRET: 'a-secret-of-the-fence-test' } })
    await worker.ready()
    const { token } = await seedToken(env.DB, SITE_KEY)
    const call = (name: string, body: unknown) =>
      worker.send(`/v1/ops/${name}`, {
        method: 'POST',
        token,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    await call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'before-the-move',
      markdown: '---\ntitle: Before the move\n---\n\nWritten in D1.\n',
    })
    await moveTo(SITE_KEY, 'moving')

    const written = await call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'during-the-move',
      markdown: '---\ntitle: During the move\n---\n\nNot written.\n',
    })
    const read = await call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'before-the-move',
    })

    expect([written.status, written.headers.get('retry-after')]).toEqual([503, '60'])
    expect(await written.json()).toEqual({
      code: 'unavailable',
      message:
        'The content of this site is moving to its own store, and this write was not applied.',
      fix: 'Try again in a minute, with the same input.',
    })
    expect(read.status).toBe(200)
  })
})
