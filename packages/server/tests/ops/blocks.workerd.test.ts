import { beforeAll, describe, expect, it, vi } from 'vitest'

import { reparseRevisions } from '../../src/derived/reparse.ts'
import { siteSql } from '../support/store.ts'
import { BLOCK_ID, blockWorld, page, pricing } from './block-world.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const idsOf = (blocks: readonly { readonly id: string }[]) => blocks.map((block) => block.id)

describe('the ids of blocks', () => {
  it('gives each block an id with the block and slot it is in and the path of its node', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast', 'safe'])))

    const [outer, fast, safe] = await w.blocks('plans')
    const plain = await w.read('plans')

    expect([outer, fast, safe]).toEqual([
      {
        id: expect.stringMatching(BLOCK_ID),
        name: 'pricing',
        parent: null,
        slot: null,
        path: [1],
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
      {
        id: expect.stringMatching(BLOCK_ID),
        name: 'feature',
        parent: outer?.id,
        slot: 'default',
        path: [1, 3],
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
      {
        id: expect.stringMatching(BLOCK_ID),
        name: 'feature',
        parent: outer?.id,
        slot: 'default',
        path: [1, 4],
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ])
    expect(
      new Set(idsOf([outer, fast, safe].flatMap((one) => (one === undefined ? [] : [one])))).size,
    ).toBe(3)
    expect(plain.blocks).toBeUndefined()
  })

  it('keeps the id of each block when the text around it and in it changes, or a sibling moves', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast', 'safe'])))
    const first = await w.blocks('plans')

    await w.revise(
      'plans',
      page(`Before.\n\n${pricing('pro', 'For larger teams.', ['fast', 'safe'])}`),
    )
    const edited = await w.blocks('plans')
    await w.revise('plans', page(pricing('pro', 'For larger teams.', ['safe', 'fast'])))
    const moved = await w.blocks('plans')

    expect(idsOf(edited)).toEqual(idsOf(first))
    expect(edited.map((block) => block.path)).toEqual([[2], [2, 3], [2, 4]])
    expect(idsOf(moved)).toEqual([first[0]?.id, first[2]?.id, first[1]?.id])
  })

  it('gives a new block a new id and lets the id of a deleted one go', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast', 'safe'])))
    const first = await w.blocks('plans')

    await w.revise('plans', page(pricing('pro', 'For teams.', ['fast', 'cheap'])))
    const next = await w.blocks('plans')

    expect(idsOf(next).slice(0, 2)).toEqual(idsOf(first).slice(0, 2))
    expect(next[2]?.id).toMatch(BLOCK_ID)
    expect(idsOf(first)).not.toContain(next[2]?.id)
  })

  it('publishes the ids of the draft, and a ChangeSet puts them live as its draft had them', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast'])))
    const drafted = await w.blocks('plans')
    await w.publish('plans')
    const changeset = await w.opened()
    await w.write('team', page(pricing('team', 'For all.', ['safe'])), changeset)
    const inside =
      (
        await w.call('get_entry', {
          collection: 'pages',
          locale: 'en',
          slug: 'team',
          formats: ['markdown'],
          blocks: true,
          changeset,
        })
      ).blocks ?? []

    await w.live(changeset)
    await w.revise('plans', page(pricing('pro', 'For larger teams.', ['fast'])))

    expect(idsOf(await w.blocks('plans', true))).toEqual(idsOf(drafted))
    expect(idsOf(await w.blocks('plans'))).toEqual(idsOf(drafted))
    expect(inside).toHaveLength(2)
    expect(idsOf(await w.blocks('team', true))).toEqual(idsOf(inside))
  })

  it('keeps no blocks for a collection without block types', async () => {
    const w = await blockWorld()
    await w.write('plans', page('Plain text.\n'))

    expect(await w.blocks('plans')).toEqual([])
  })

  it('keeps the ids through a rebase, those of the blocks the site published since included', async () => {
    const w = await blockWorld()
    await w.typesLive()
    const plans = (features: readonly string[]) =>
      `## Plans\n\n${pricing('pro', 'For teams.', features)}`
    await w.write('plans', page(`Intro.\n\n${plans(['fast', 'safe'])}`))
    await w.publish('plans')
    const changeset = await w.opened()
    const inside = await w.call('get_entry', {
      collection: 'pages',
      locale: 'en',
      slug: 'plans',
      formats: ['markdown'],
      changeset,
    })
    const ours = await w.call('update_draft', {
      id: inside.entry?.id ?? '',
      version: inside.entry?.version ?? 0,
      changeset,
      markdown: page(`Intro, ours.\n\n${plans(['fast', 'safe'])}`),
    })
    if (ours.outcome !== 'saved') throw new Error(JSON.stringify(ours))
    await w.revise('plans', page(`Intro.\n\n${plans(['fast', 'safe', 'cheap'])}`))
    await w.publish('plans')
    const theirs = await w.blocks('plans', true)

    const rebased = await w.call('rebase_changeset', { id: changeset })
    const merged = await w.call('get_entry', {
      collection: 'pages',
      locale: 'en',
      slug: 'plans',
      formats: ['markdown'],
      blocks: true,
      changeset,
    })

    expect(rebased.outcome).toBe('rebased')
    expect(merged.entry?.markdown).toContain('Intro, ours.')
    expect(idsOf(merged.blocks ?? [])).toEqual(idsOf(theirs))
  })

  it('keeps the ids when a newer pipeline parses the revision again', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast', 'safe'])))
    const fresh = await w.blocks('plans')
    const sql = siteSql(w.key)
    await sql
      .prepare("UPDATE revisions SET pipeline_version = '1' WHERE site_id = ?1")
      .bind(w.key)
      .run()
    await sql
      .prepare("UPDATE revision_blocks SET path = '[]', hash = 'old' WHERE site_id = ?1")
      .bind(w.key)
      .run()

    await reparseRevisions(sql, w.context().site, '2026-12-16T00:00:00.000Z', () => {})

    expect(await w.blocks('plans')).toEqual(fresh)
  })

  it('keeps the ids of two blocks of a type side by side when the text of one changes', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(`${pricing('solo', 'For one.')}\n${pricing('team', 'For all.')}`))
    const first = await w.blocks('plans')

    await w.revise(
      'plans',
      page(`${pricing('solo', 'For one person.')}\n${pricing('team', 'For all.')}`),
    )

    expect(idsOf(await w.blocks('plans'))).toEqual(idsOf(first))
  })

  it('gives a read of some sections only their blocks, each path in the document it gets', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write(
      'plans',
      page(
        `## Solo\n\n${pricing('solo', 'For one.', ['fast'])}\n## Team\n\n${pricing('team', 'For all.', ['safe', 'shared'])}`,
      ),
    )
    const all = await w.blocks('plans')
    const outline = await w.call('get_entry', {
      collection: 'pages',
      locale: 'en',
      slug: 'plans',
      outline: true,
    })
    const [, solo, team] = (outline.entry?.sections ?? []).map((section) => section.id)
    const sections = (ids: string[]) =>
      w.call('get_entry', {
        collection: 'pages',
        locale: 'en',
        slug: 'plans',
        formats: ['document'],
        sections: ids,
        blocks: true,
      })

    const read = await sections([team ?? ''])
    const both = await sections([solo ?? '', team ?? ''])

    expect(all.map(({ name, path }) => [name, path])).toEqual([
      ['pricing', [2]],
      ['feature', [2, 3]],
      ['pricing', [4]],
      ['feature', [4, 3]],
      ['feature', [4, 4]],
    ])
    expect(read.blocks).toEqual(
      all.slice(2).map((block) => ({ ...block, path: [1, ...block.path.slice(1)] })),
    )
    expect(both.blocks?.map(({ name, path }) => [name, path])).toEqual([
      ['pricing', [1]],
      ['feature', [1, 3]],
      ['pricing', [3]],
      ['feature', [3, 3]],
      ['feature', [3, 4]],
    ])
    expect(read.entry?.document?.nodes[1]).toEqual([
      'pricing',
      { plan: 'team', ':cost': '10' },
      ...Array.from({ length: 3 }, () => expect.anything()),
    ])
  })
})
