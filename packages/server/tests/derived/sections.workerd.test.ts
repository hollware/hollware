import { collectionSchemaVersion } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { BACKFILL_BATCH, backfillSections } from '../../src/derived/sections.ts'
import { storedSections } from '../db/support.ts'
import { blogPost, warmUpComark } from '../ops/support.ts'
import { newWorld, revisionsOf, type World } from '../ops/world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const AT = '2026-12-12T12:00:00.000Z'

const BODY = 'Intro words.\n\n## Alpha\n\nAlpha text.\n\n## Alpha\n\nMore alpha text.\n'

async function olderDraft(world: World, slug: string, collection = 'blog'): Promise<string> {
  const created = await world.agent.createDraft({
    collection,
    locale: 'en',
    slug,
    markdown:
      collection === 'blog'
        ? blogPost({ translationGroup: slug }, BODY)
        : '---\ntitle: Note\n---\n# One\n\n## Two\n\nText.\n',
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  const [revision] = await revisionsOf(world.db, created.entry.id)
  const id = revision?.id ?? ''
  await world.db.batch([
    world.db.prepare('DELETE FROM revision_sections WHERE revision_id = ?1').bind(id),
    world.db
      .prepare('UPDATE revisions SET schema_version = NULL, field_hashes = NULL WHERE id = ?1')
      .bind(id),
  ])
  return id
}

const columns = (world: World, id: string) =>
  world.db
    .prepare('SELECT entry_id, schema_version, field_hashes FROM revisions WHERE id = ?1')
    .bind(id)
    .first<{ entry_id: string; schema_version: string | null; field_hashes: string | null }>()

const idsOf = async (world: World, revision: string) =>
  (await storedSections(world.db, revision)).map((row) => Reflect.get(Object(row), 'id'))

describe('the backfill of sections by the cron', () => {
  it('stores what the write stores for a revision written before, in its own site only', async () => {
    const world = await newWorld(env.DB, 'backfill')
    const other = await newWorld(env.DB, 'backfill-other')
    const mine = await olderDraft(world, 'older')
    const theirs = await olderDraft(other, 'older')
    const blog = world.tenant.site.collections.get('blog')
    if (blog === undefined) throw new Error('The site has no blog')

    expect(await backfillSections(world.db, world.tenant.site, AT)).toBe(1)

    const stored = await columns(world, mine)
    expect(stored?.schema_version).toBe(await collectionSchemaVersion(blog))
    expect(JSON.parse(stored?.field_hashes ?? '')).toMatchObject({
      title: 'eb5a62480ad4e34d2d86d299b952727490a345cdac22028ccec8565b5bd9c115',
      translationGroup: '029f8f04314df372b0b132509418f568bce4b1702f63202eb9ac6126a1622626',
    })
    expect(
      (await storedSections(world.db, mine)).map((row) => {
        const { position, heading, level, mdStart, mdEnd, nodeStart, nodeEnd } = Object(row)
        return { position, heading, level, mdStart, mdEnd, nodeStart, nodeEnd }
      }),
    ).toEqual([
      { position: 0, heading: null, level: 0, mdStart: 143, mdEnd: 158, nodeStart: 0, nodeEnd: 1 },
      {
        position: 1,
        heading: 'Alpha',
        level: 2,
        mdStart: 158,
        mdEnd: 181,
        nodeStart: 1,
        nodeEnd: 3,
      },
      {
        position: 2,
        heading: 'Alpha',
        level: 2,
        mdStart: 181,
        mdEnd: 208,
        nodeStart: 3,
        nodeEnd: 5,
      },
    ])
    expect(await columns(other, theirs)).toMatchObject({ schema_version: null, field_hashes: null })
    expect(await storedSections(other.db, theirs)).toEqual([])
    expect(await backfillSections(world.db, world.tenant.site, AT)).toBe(0)
  })

  it('gives the same ids however often it runs, from the entry and the headings', async () => {
    const world = await newWorld(env.DB, 'backfill-again')
    const revision = await olderDraft(world, 'again')
    await backfillSections(world.db, world.tenant.site, AT)
    const first = await idsOf(world, revision)
    await world.db.batch([
      world.db.prepare('DELETE FROM revision_sections WHERE revision_id = ?1').bind(revision),
      world.db.prepare('UPDATE revisions SET schema_version = NULL WHERE id = ?1').bind(revision),
    ])

    await backfillSections(world.db, world.tenant.site, AT)

    expect(await idsOf(world, revision)).toEqual(first)
    expect(new Set(first).size).toBe(3)
  })

  it('gives each entry ids of its own and splits at the level of its collection', async () => {
    const world = await newWorld(env.DB, 'backfill-entries')
    const one = await olderDraft(world, 'one')
    const two = await olderDraft(world, 'two')
    const note = await olderDraft(world, 'note', 'notes')

    await backfillSections(world.db, world.tenant.site, AT)

    expect(new Set([...(await idsOf(world, one)), ...(await idsOf(world, two))]).size).toBe(6)
    expect(
      (await storedSections(world.db, note)).map((row) => Reflect.get(Object(row), 'heading')),
    ).toEqual([null, 'One'])
  })

  it('stores no sections for a revision of a collection the config no longer has', async () => {
    const world = await newWorld(env.DB, 'backfill-gone')
    const revision = await olderDraft(world, 'gone')
    const entry = (await columns(world, revision))?.entry_id ?? ''
    await world.db.prepare("UPDATE entries SET collection = 'gone' WHERE id = ?1").bind(entry).run()

    expect(await backfillSections(world.db, world.tenant.site, AT)).toBe(1)

    expect((await columns(world, revision))?.schema_version).toBe('')
    expect(await storedSections(world.db, revision)).toEqual([])
    expect(await backfillSections(world.db, world.tenant.site, AT)).toBe(0)
  })

  it('takes at most its batch of 20 in one run', async () => {
    const world = await newWorld(env.DB, 'backfill-batch')
    for (const slug of ['one', 'two', 'three']) await olderDraft(world, slug)

    expect(BACKFILL_BATCH).toBe(20)
    expect(await backfillSections(world.db, world.tenant.site, AT, 2)).toBe(2)
    expect(await backfillSections(world.db, world.tenant.site, AT, 2)).toBe(1)
    expect(await backfillSections(world.db, world.tenant.site, AT, 2)).toBe(0)
  })
})
