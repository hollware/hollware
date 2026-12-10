import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { createD1Store } from '../../src/db/index.ts'
import { idFactory, insertEntries, newRevision, seedOwner, siteKey } from './support.ts'

const BLOG = { collection: 'blog', locale: 'en', slug: 'edge-caching' }

describe('a store on a D1 session', () => {
  it('reads and writes through the session it was given, not around it', async () => {
    const owner = await seedOwner(env.DB, siteKey('session'))
    const id = idFactory()
    await insertEntries(env.DB, owner, [
      { id: id('ent_a'), ...BLOG, updatedAt: '2026-10-12T10:00:00.000Z' },
    ])
    const session = env.DB.withSession('first-unconstrained')
    const store = createD1Store(session)
    expect(session.getBookmark()).toBeNull()

    const found = await store.findEntry(owner.site, BLOG, 'head')
    const afterRead = session.getBookmark()
    const created = await store.createEntry(owner.site, {
      collection: 'blog',
      locale: 'en',
      slug: 'written-through-the-session',
      translationGroup: null,
      revision: newRevision(owner.actor),
    })
    const afterWrite = session.getBookmark()

    expect(found?.entry.id).toBe(id('ent_a'))
    expect(created.outcome).toBe('saved')
    expect(afterRead).not.toBeNull()
    expect(afterWrite !== null && afterRead !== null && afterWrite > afterRead).toBe(true)
  })
})
