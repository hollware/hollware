import { describe, expect, it } from 'vite-plus/test'

import { layoutAttributes, layoutTag, layoutTree } from '../src/layout.ts'

const node = (id: string, depth: number, kind = 'stack' as const) => ({
  id,
  depth,
  kind,
  props: {},
})

describe('layoutTree', () => {
  it('nests the nodes by their depth, a shallower node closing those before it', () => {
    const tree = layoutTree({
      nodes: [node('a', 0), node('b', 1), node('c', 2), node('d', 1), node('e', 0)],
    })

    const shape = (nodes: ReturnType<typeof layoutTree>): unknown =>
      nodes.map((one) => [one.id, shape([...one.children])])
    expect(shape(tree)).toEqual([
      [
        'a',
        [
          ['b', [['c', []]]],
          ['d', []],
        ],
      ],
      ['e', []],
    ])
  })
})

describe('layoutAttributes', () => {
  it('gives the kind and each token as data-hw attributes, and leaves out what is no token', () => {
    expect(
      layoutAttributes({
        kind: 'stack',
        props: {
          gap: 'md',
          columns: 3,
          ratio: '16:9',
          tone: 'red;color:x',
          'on-click': 'x',
          Width: 'full',
        },
      }),
    ).toEqual({
      'data-hw': 'stack',
      'data-hw-gap': 'md',
      'data-hw-columns': '3',
      'data-hw-ratio': '16:9',
    })
  })
})

describe('layoutTag', () => {
  it('renders a heading by its level from h1 to h4, text as a paragraph and links as anchors', () => {
    const nodes: Parameters<typeof layoutTag>[0][] = [
      { kind: 'heading', props: { level: 3 } },
      { kind: 'heading', props: { level: 9 } },
      { kind: 'heading', props: {} },
      { kind: 'text', props: {} },
      { kind: 'button', props: {} },
      { kind: 'link', props: {} },
      { kind: 'image', props: {} },
      { kind: 'grid', props: {} },
    ]

    expect(nodes.map((one) => layoutTag(one))).toEqual([
      'h3',
      'h2',
      'h2',
      'p',
      'a',
      'a',
      'img',
      'div',
    ])
  })
})
