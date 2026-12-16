import { describe, expect, it } from 'vite-plus/test'

import { blockIdMarker, withBlockIds } from '../src/blocks.ts'

const pricing: unknown[] = [
  'pricing',
  { plan: 'pro' },
  ['template', { name: 'title' }, ['p', {}, 'Pro']],
  ['template', { name: 'default' }, ['p', {}, 'Text'], ['feature', { name: 'fast' }, 'Fast']],
]
const note: unknown[] = ['note']

const document = {
  nodes: [['p', {}, 'Intro'], pricing, note],
  frontmatter: { title: 'Prices' },
  meta: {},
}

const BLOCKS = [
  { id: 'blk_pricing', name: 'pricing', path: [1] },
  { id: 'blk_feature', name: 'feature', path: [1, 3, 3] },
  { id: 'blk_note', name: 'note', path: [2] },
]

describe('withBlockIds', () => {
  it('marks the node of each block with its id, nested ones too, and leaves the document it got as it was', () => {
    const before = JSON.stringify(document)
    expect(withBlockIds(document, BLOCKS)).toStrictEqual({
      nodes: [
        ['p', {}, 'Intro'],
        [
          'pricing',
          { plan: 'pro', 'data-hw-block': 'blk_pricing' },
          ['template', { name: 'title' }, ['p', {}, 'Pro']],
          [
            'template',
            { name: 'default' },
            ['p', {}, 'Text'],
            ['feature', { name: 'fast', 'data-hw-block': 'blk_feature' }, 'Fast'],
          ],
        ],
        ['note', { 'data-hw-block': 'blk_note' }],
      ],
      frontmatter: { title: 'Prices' },
      meta: {},
    })
    expect(JSON.stringify(document)).toBe(before)
  })

  it('leaves a block whose path leads to another node, past the end or into the attributes', () => {
    const marked = withBlockIds(document, [
      { id: 'blk_moved', name: 'pricing', path: [0] },
      { id: 'blk_gone', name: 'pricing', path: [7] },
      { id: 'blk_deeper', name: 'pricing', path: [7, 2] },
      { id: 'blk_props', name: 'pricing', path: [1, 1] },
    ])
    expect(marked).toStrictEqual(document)
    const text = { nodes: ['pricing', ['p', {}, 'ten']] }
    expect(
      withBlockIds(text, [
        { id: 'blk_root', name: 'pricing', path: [] },
        { id: 'blk_text', name: 't', path: [1, 2] },
      ]),
    ).toStrictEqual({ nodes: ['pricing', ['p', {}, 'ten']] })
  })

  it('gives back the same document without blocks, or without nodes', () => {
    expect(withBlockIds(document, undefined)).toBe(document)
    expect(withBlockIds(document, [])).toBe(document)
    const text = { nodes: '<p>x</p>' }
    expect(withBlockIds(text, BLOCKS)).toBe(text)
    expect(withBlockIds(null, BLOCKS)).toBe(null)
  })
})

describe('blockIdMarker', () => {
  it('adds the id of each block to the props of the node its path leads to, and changes nothing else', () => {
    const aside: unknown[] = ['note', { as: 'aside' }, 'Aside']
    const intro: unknown[] = ['p', {}, 'Intro']
    const mark = blockIdMarker({ nodes: [intro, pricing, note, aside] }, [
      ...BLOCKS,
      { id: 'blk_moved', name: 'pricing', path: [0] },
      { id: 'blk_twice', name: 'note', path: [2] },
      { id: 'blk_root', name: 'pricing', path: [] },
      { id: 'blk_props', name: 'pricing', path: [1, 1] },
      { id: 'blk_aside', name: 'note', path: [3] },
    ])
    const marked = (node: unknown) => {
      const props: Record<string, unknown> = { kept: 1 }
      return [mark?.({ node, props }), props]
    }

    expect([
      marked(pricing),
      marked(note),
      marked(aside),
      marked(['note']),
      marked(intro),
      marked('note'),
    ]).toEqual([
      [undefined, { kept: 1, 'data-hw-block': 'blk_pricing' }],
      [undefined, { kept: 1, 'data-hw-block': 'blk_note' }],
      [undefined, { kept: 1, 'data-hw-block': 'blk_aside' }],
      [undefined, { kept: 1 }],
      [undefined, { kept: 1 }],
      [undefined, { kept: 1 }],
    ])
  })

  it('is null without blocks or without nodes', () => {
    expect([
      blockIdMarker(document, undefined),
      blockIdMarker(document, []),
      blockIdMarker({ nodes: '<p>x</p>' }, BLOCKS),
      blockIdMarker(null, BLOCKS),
    ]).toEqual([null, null, null, null])
  })
})
