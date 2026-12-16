import { describe, expect, it } from 'vite-plus/test'

import { blockId, matchBlocks, type NextBlock, type PriorBlock } from '../../src/blocks/match.ts'

function prior(
  id: string,
  hash: string,
  rest: Partial<Omit<PriorBlock, 'text'>> & { text?: string } = {},
): PriorBlock {
  const text = rest.text ?? hash
  return { id, name: 'card', parent: null, slot: null, hash, ...rest, text: () => text }
}

function next(hash: string, rest: Partial<NextBlock> = {}): NextBlock {
  return { name: 'card', parent: null, slot: null, hash, text: hash, ...rest }
}

const SEED = 'ent_1:rev_1'

describe('matchBlocks', () => {
  it('keeps every id when the blocks stay as they were', () => {
    const result = matchBlocks(
      [prior('blk_a', 'h1'), prior('blk_b', 'h2')],
      [next('h1'), next('h2')],
      { seed: SEED },
    )
    expect(result).toStrictEqual({
      ok: true,
      ids: ['blk_a', 'blk_b'],
      kept: ['blk_a', 'blk_b'],
      created: [],
      deleted: [],
    })
  })

  it('keeps the ids of two different blocks that swap places', () => {
    const result = matchBlocks(
      [prior('blk_a', 'h1'), prior('blk_b', 'h2')],
      [next('h2'), next('h1')],
      { seed: SEED },
    )
    expect(result.ok && result.ids).toStrictEqual(['blk_b', 'blk_a'])
  })

  it('keeps identical blocks by position only while their group is unchanged', () => {
    const same = matchBlocks(
      [prior('blk_a', 'h1'), prior('blk_b', 'h1')],
      [next('h1'), next('h1')],
      { seed: SEED },
    )
    expect(same.ok && same.ids).toStrictEqual(['blk_a', 'blk_b'])
    const changed = matchBlocks(
      [prior('blk_a', 'h1'), prior('blk_b', 'h1'), prior('blk_c', 'h3')],
      [next('h1'), next('h1')],
      { seed: SEED },
    )
    expect(changed.ok && changed.created).toStrictEqual([
      'blk_6a469f21cb868b69',
      'blk_b82a426f7939f79c',
    ])
  })

  it('keeps an edited block whose text is like one before, and no rival is as close', () => {
    const result = matchBlocks(
      [
        prior('blk_a', 'h1', { text: 'fast global edge network for every request' }),
        prior('blk_b', 'h2', { text: 'billing in euros and dollars' }),
      ],
      [next('h9', { text: 'fast global edge network for each request' }), next('h2')],
      { seed: SEED },
    )
    expect(result.ok && result.ids).toStrictEqual(['blk_a', 'blk_b'])
  })

  it('gives new ids to edited blocks that two before resemble alike', () => {
    const result = matchBlocks(
      [
        prior('blk_a', 'h1', { text: 'one two three four' }),
        prior('blk_b', 'h2', { text: 'one two three four' }),
      ],
      [next('h3', { text: 'one two three five' })],
      { seed: SEED },
    )
    expect(result.ok && result.ids).toStrictEqual(['blk_6a469f21cb868b69'])
  })

  it('matches only within the same parent and slot, but a hash unique to both bodies moves', () => {
    const before = [
      prior('blk_p', 'p1', { name: 'pricing' }),
      prior('blk_q', 'q1', { name: 'pricing' }),
      prior('blk_a', 'h1', { parent: 'blk_p', slot: 'default', text: 'alpha beta gamma' }),
    ]
    const moved = matchBlocks(
      before,
      [
        next('p1', { name: 'pricing' }),
        next('q1', { name: 'pricing' }),
        next('h1', { parent: 1, slot: 'default' }),
      ],
      { seed: SEED },
    )
    expect(moved.ok && moved.ids).toStrictEqual(['blk_p', 'blk_q', 'blk_a'])
    const edited = matchBlocks(
      before,
      [
        next('p1', { name: 'pricing' }),
        next('q1', { name: 'pricing' }),
        next('h2', { parent: 1, slot: 'default', text: 'alpha beta gamma' }),
      ],
      { seed: SEED },
    )
    expect(edited.ok && edited.ids).toStrictEqual(['blk_p', 'blk_q', 'blk_b64f558314fcb8fb'])
  })

  it('never gives an id to a block of another type', () => {
    const result = matchBlocks([prior('blk_a', 'h1')], [next('h1', { name: 'quote' })], {
      seed: SEED,
    })
    expect(result.ok && result.ids).toStrictEqual(['blk_6a469f21cb868b69'])
  })

  it('keeps a pinned id, and refuses a pin of an unknown id or of another type', () => {
    const pinned = matchBlocks(
      [prior('blk_a', 'h1'), prior('blk_b', 'h1')],
      [next('h1'), next('h1'), next('h1')],
      { seed: SEED, pins: [{ index: 2, id: 'blk_a' }] },
    )
    expect(pinned.ok && pinned.ids[2]).toBe('blk_a')
    expect(
      matchBlocks([prior('blk_a', 'h1')], [next('h1', { name: 'quote' })], {
        seed: SEED,
        pins: [
          { index: 0, id: 'blk_a' },
          { index: 1, id: 'blk_z' },
        ],
      }),
    ).toStrictEqual({
      ok: false,
      problems: [
        { kind: 'pin_other_type', index: 0, id: 'blk_a' },
        { kind: 'pin_out_of_range', index: 1, id: 'blk_z' },
      ],
    })
  })

  it('takes the two sides of a merge as one prior, so a block keeps its id whichever side it comes from', () => {
    const result = matchBlocks(
      [
        prior('blk_a', 'ours'),
        prior('blk_b', 'h2'),
        prior('blk_a', 'theirs'),
        prior('blk_c', 'h3'),
      ],
      [next('theirs'), next('h2'), next('h3')],
      { seed: SEED },
    )
    expect(result).toStrictEqual({
      ok: true,
      ids: ['blk_a', 'blk_b', 'blk_c'],
      kept: ['blk_a', 'blk_b', 'blk_c'],
      created: [],
      deleted: [],
    })
  })

  it('makes the same new ids from the same seed, and none an id already used', () => {
    const taken = blockId(SEED, '0')
    const result = matchBlocks([prior(taken, 'h1')], [next('h2'), next('h3')], { seed: SEED })
    expect(result).toStrictEqual({
      ok: true,
      ids: ['blk_030b0a3983e87f63', 'blk_b82a426f7939f79c'],
      kept: [],
      created: ['blk_030b0a3983e87f63', 'blk_b82a426f7939f79c'],
      deleted: [taken],
    })
    expect(blockId(SEED, '0')).toMatch(/^blk_[0-9a-f]{16}$/)
    expect(blockId(SEED, '0')).not.toBe(blockId('ent_2:rev_1', '0'))
  })
})

describe('matchBlocks, by hash and by text', () => {
  const long = (last: string) =>
    `${Array.from({ length: 40 }, (_, at) => `word${at}`).join(' ')} ${last}`

  it('keeps two blocks of nearly the same text that swap places by their hashes, where their texts alone are too close to tell', () => {
    const result = matchBlocks(
      [
        prior('blk_a', 'h1', { text: long('alpha') }),
        prior('blk_b', 'h2', { text: long('beta') }),
        prior('blk_c', 'h3'),
      ],
      [next('h2', { text: long('beta') }), next('h1', { text: long('alpha') })],
      { seed: SEED },
    )
    expect(result.ok && result.ids).toStrictEqual(['blk_b', 'blk_a'])
  })

  it('gives a new id to a block whose text is no longer like the one before', () => {
    const result = matchBlocks(
      [prior('blk_a', 'h1', { text: 'for small teams that start' })],
      [next('h2', { text: 'enterprise contract with support' })],
      { seed: SEED },
    )
    expect(result.ok && result.ids).toStrictEqual(['blk_6a469f21cb868b69'])
  })

  it('keeps a block by a hash unique in its group, though another block elsewhere has the same', () => {
    const inBox = { parent: 'blk_p', slot: 'default' }
    const result = matchBlocks(
      [
        prior('blk_p', 'hp', { name: 'box' }),
        prior('blk_a', 'h1', { text: long('alpha') }),
        prior('blk_b', 'h2', { text: long('beta') }),
        prior('blk_c', 'h1', { ...inBox, text: 'inside' }),
      ],
      [
        next('hp', { name: 'box' }),
        next('h2', { text: long('beta') }),
        next('h1', { text: long('alpha') }),
        next('h1', { parent: 0, slot: 'default', text: 'inside' }),
      ],
      { seed: SEED },
    )
    expect(result.ok && result.ids).toStrictEqual(['blk_p', 'blk_b', 'blk_a', 'blk_c'])
  })
})
