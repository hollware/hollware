import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { reparseRevisions } from '../../src/derived/reparse.ts'
import { blogPost, warmUpComark } from '../ops/support.ts'
import { newWorld, type World } from '../ops/world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const AT = '2026-10-18T12:00:00.000Z'

async function draft(world: World, slug: string) {
  const created = await world.agent.createDraft({
    collection: 'blog',
    locale: 'en',
    slug,
    markdown: blogPost(
      {
        title: 'Parsed again',
        date: '2026-10-01',
        tags: '[cloudflare]',
        translationGroup: slug,
      },
      '\n# Parsed again\n\nThree more words.\n\n```sh\nnpx hollware dev\n```\n',
    ),
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  return created.entry.id
}

async function age(world: World, entryId: string) {
  await world.db
    .prepare(
      "UPDATE revisions SET pipeline_version = '1', document = '{}', word_count = 0, code_words = 0 WHERE entry_id = ?1",
    )
    .bind(entryId)
    .run()
}

const columns = (world: World, entryId: string) =>
  world.db
    .prepare(
      'SELECT pipeline_version, document, word_count, code_words FROM revisions WHERE entry_id = ?1',
    )
    .bind(entryId)
    .first<{ pipeline_version: string; document: string; word_count: number; code_words: number }>()

describe('the reparse of the cron', () => {
  it('rebuilds what an older pipeline made, in its own site only', async () => {
    const world = await newWorld(env.DB, 'reparse')
    const other = await newWorld(env.DB, 'reparse-other')
    const mine = await draft(world, 'parsed-again')
    const theirs = await draft(other, 'parsed-again')
    const fresh = await columns(world, mine)
    await age(world, mine)
    await age(other, theirs)

    const looked = await reparseRevisions(world.db, world.tenant.site, AT, () => {})

    expect(looked).toBe(1)
    expect(await columns(world, mine)).toEqual(fresh)
    expect(fresh?.code_words).toBe(3)
    expect(await columns(other, theirs)).toEqual({
      pipeline_version: '1',
      document: '{}',
      word_count: 0,
      code_words: 0,
    })
    expect(await reparseRevisions(world.db, world.tenant.site, AT, () => {})).toBe(0)
  })

  it('keeps the document of a revision it cannot rebuild, and does not try it again', async () => {
    const world = await newWorld(env.DB, 'reparse-gone')
    const id = await draft(world, 'in-a-gone-collection')
    await age(world, id)
    await world.db.prepare("UPDATE entries SET collection = 'gone' WHERE id = ?1").bind(id).run()
    const logged: object[] = []

    await reparseRevisions(world.db, world.tenant.site, AT, (entry) => logged.push(entry))

    expect(await columns(world, id)).toEqual({
      pipeline_version: '3',
      document: '{}',
      word_count: 0,
      code_words: 0,
    })
    expect(logged).toEqual([
      {
        kind: 'reparse',
        site: world.tenant.key,
        revisionId: expect.stringMatching(/^rev_/),
        outcome: 'kept',
      },
    ])
    expect(await reparseRevisions(world.db, world.tenant.site, AT, () => {})).toBe(0)
  })

  it('takes at most its batch in one run', async () => {
    const world = await newWorld(env.DB, 'reparse-batch')
    for (const slug of ['one', 'two', 'three']) await age(world, await draft(world, slug))

    expect(await reparseRevisions(world.db, world.tenant.site, AT, () => {}, 2)).toBe(2)
    expect(await reparseRevisions(world.db, world.tenant.site, AT, () => {}, 2)).toBe(1)
  })
})
