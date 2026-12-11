import { newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { blogPost, warmUpComark } from './support.ts'
import { newWorld } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const LATER = '2026-10-13T11:00:00.000Z'

async function bornIn(changeset: string) {
  const world = await newWorld(env.DB, 'changeset-hidden')
  const site = world.tenant.key
  const born = await world.agent.createDraft({
    collection: 'blog',
    locale: 'en',
    slug: 'born',
    markdown: blogPost({ title: 'Born', translationGroup: 'shared' }),
  })
  const kept = await world.agent.createDraft({
    collection: 'blog',
    locale: 'en',
    slug: 'kept',
    markdown: blogPost({ title: 'Kept' }),
  })
  const bornId = born.entry?.id ?? ''
  const keptId = kept.entry?.id ?? ''
  const revisionId = newId('rev')
  await world.db
    .prepare('UPDATE entries SET changeset_id = ?3 WHERE site_id = ?1 AND id = ?2')
    .bind(site, bornId, changeset)
    .run()
  await world.db
    .prepare(
      `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version,
        word_count, code_words, verdict, actor_kind, actor_user_id, actor_token_id, actor_meta, changeset_id, created_at, updated_at)
      SELECT ?5, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version,
        word_count, code_words, verdict, actor_kind, actor_user_id, actor_token_id, actor_meta, ?2, ?3, ?3
      FROM revisions WHERE site_id = ?1 AND entry_id = ?4`,
    )
    .bind(site, changeset, LATER, keptId, revisionId)
    .run()
  return { world, site, bornId, keptId, revisionId }
}

describe('an entry born in a ChangeSet', () => {
  it('is not there for production reads, lists, references and translations', async () => {
    const { world, site, bornId } = await bornIn('chs_open')

    const bySlug = await world.agent.getEntry({ collection: 'blog', locale: 'en', slug: 'born' })
    const byId = await world.agent.updateDraft({
      id: bornId,
      version: 1,
      markdown: blogPost({ title: 'Born, again', translationGroup: 'shared' }),
    })
    const listed = await world.agent.listEntries({ collection: 'blog' })
    const lookup = world.store.lookup(site)
    const [referenced] = await lookup.lookupMany([
      { collection: 'blog', locale: 'en', slug: 'born' },
    ])
    const translations = await lookup.translations('blog', 'shared')
    const unpublish = await world.agent.scheduleUnpublish({ id: bornId, unpublishAt: LATER })
    const times = await world.store.sourceHeadTimes(site, 'en', [
      { collection: 'blog', group: 'shared' },
    ])

    expect([bySlug.outcome, byId.outcome]).toEqual(['not_found', 'not_found'])
    expect(listed.entries?.map((entry) => entry.slug)).toEqual(['kept'])
    expect([referenced, translations]).toEqual([null, []])
    expect(unpublish.outcome).toBe('not_found')
    expect(times.size).toBe(0)
  })

  it('leaves its slug and its translation to production', async () => {
    const { world } = await bornIn('chs_open')
    world.time.set(LATER)

    const created = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'born',
      markdown: blogPost({ title: 'Born in production', translationGroup: 'shared' }),
    })

    expect(created.outcome).toBe('saved')
  })
})

describe('a revision written in a ChangeSet', () => {
  it('is not in the history of its entry, nor read by id', async () => {
    const { world, keptId, revisionId } = await bornIn('chs_open')

    const history = await world.agent.listRevisions({ id: keptId })
    const read = await world.agent.getRevision({ id: revisionId })

    expect(history.revisions?.map((revision) => revision.id)).not.toContain(revisionId)
    expect(history.revisions).toHaveLength(1)
    expect(read.outcome).toBe('not_found')
  })
})
