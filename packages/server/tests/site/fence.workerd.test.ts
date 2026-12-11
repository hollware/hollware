import { newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

const AT = '2026-12-10T12:00:00.000Z'
const REFUSED = 'hollware: the site keeps its content in its SiteStore, not in D1'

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

  it('refuses every write of content in D1 for a site that moves or lives in its SiteStore', async () => {
    const moving = await siteIn('moving')
    const placed = await siteIn('d1')
    const id = newId('evt')
    await event(placed, id).run()
    await moveTo(placed, 'site')

    const refusals = await Promise.all(
      [
        event(moving, newId('evt')).run(),
        event(placed, newId('evt')).run(),
        env.DB.prepare('UPDATE outbox SET sent_at = ?2 WHERE id = ?1').bind(id, AT).run(),
        env.DB.prepare('DELETE FROM outbox WHERE id = ?1').bind(id).run(),
      ].map((write) =>
        write.then(
          () => 'written',
          (error: unknown) => (String(error).includes(REFUSED) ? 'refused' : String(error)),
        ),
      ),
    )

    expect(refusals).toEqual(['refused', 'refused', 'refused', 'refused'])
    expect(
      await env.DB.prepare('SELECT sent_at FROM outbox WHERE id = ?1').bind(id).first('sent_at'),
    ).toBeNull()
  })
})
