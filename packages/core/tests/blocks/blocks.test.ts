import { describe, expect, it } from 'vite-plus/test'

import { ConfigError } from '../../src/config/config-error.ts'
import { blockInstances } from '../../src/blocks/instances.ts'
import { blockText } from '../../src/blocks/outline.ts'
import { migratedProps, storedBlockType } from '../../src/blocks/stored.ts'
import { FEATURE, PRICING, placement, processed, siteWith } from './support.ts'

function issues(value: unknown) {
  const parsed = storedBlockType.safeParse(value)
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
}

const BODY = `Intro

::pricing{plan="pro" :price="10"}
#title
Pro plan

#default
Some text

:::feature{name="fast"}
Fast
:::
::
`

describe('a stored block type', () => {
  it('takes props as an object schema, slots and where it goes', () => {
    expect(issues(PRICING)).toStrictEqual([])
    expect(storedBlockType.parse(FEATURE).slots).toStrictEqual({
      default: { blocks: [], markdown: true },
    })
  })

  it('refuses props that are no object, a slot whose min passes its max, and a repeated collection', () => {
    expect(
      issues({
        ...PRICING,
        props: { type: 'string' },
        slots: { default: { blocks: '*', min: 3, max: 2 }, aside: { min: 1 } },
        allowedIn: { collections: ['pages', 'pages'], topLevel: true },
      }),
    ).toStrictEqual([
      'props: The props of a block are a JSON Schema with "type": "object" and "additionalProperties": false.',
      'slots.default.min: The slot default holds at least 3 blocks and at most 2.',
      'slots.aside.min: The slot aside holds no block type, so it cannot hold 1.',
      'allowedIn.collections: A collection is named once.',
    ])
  })

  it('migrates props by renaming, then filling, then dropping', () => {
    expect(
      migratedProps(
        { cost: 10, plan: 'pro', legacy: true },
        { rename: { cost: 'price' }, defaults: { currency: 'EUR', price: 0 }, drop: ['legacy'] },
      ),
    ).toStrictEqual({ price: 10, plan: 'pro', currency: 'EUR' })
  })
})

describe('the block types of a site', () => {
  it('become components of the collections they are allowed in, tagged as blocks', () => {
    const site = siteWith({ pricing: PRICING, feature: FEATURE })
    const pages = site.collections.get('pages')
    expect([...(pages?.components.keys() ?? [])]).toStrictEqual(['note', 'pricing', 'feature'])
    expect(pages?.components.get('pricing')?.block).toStrictEqual({
      revision: 1,
      topLevel: true,
      slots: PRICING.slots,
    })
    expect(pages?.components.get('note')?.block).toBe(undefined)
    expect([...(site.collections.get('posts')?.components.keys() ?? [])]).toStrictEqual([])
    expect(Object.keys(site.blocks)).toStrictEqual(['pricing', 'feature'])
  })

  it('refuses a block named as a component of a collection, or allowed in no collection of the site', () => {
    const made = () =>
      siteWith({
        note: PRICING,
        feature: { ...FEATURE, allowedIn: { collections: ['talks'], topLevel: true } },
      })
    let problems: unknown = null
    try {
      made()
    } catch (error) {
      problems =
        error instanceof ConfigError ? error.problems.map((one) => [one.path, one.message]) : error
    }
    expect(problems).toStrictEqual([
      ['sites.demo.blocks.note', 'is the name of a component of the collection pages'],
      ['sites.demo.blocks.feature.allowedIn', 'names "talks", which is no collection of the site'],
    ])
  })
})

describe('the instances of blocks in a body', () => {
  it('lists each with its path, the block it is in, its slot and the slots holding Markdown', async () => {
    const site = siteWith({ pricing: PRICING, feature: FEATURE })
    const { value } = await processed(site, BODY)
    expect(
      blockInstances(value.document.nodes, value.extracted.components, (name) =>
        ['pricing', 'feature'].includes(name),
      ),
    ).toStrictEqual([
      {
        name: 'pricing',
        props: { plan: 'pro', price: 10 },
        line: 3,
        path: [1],
        parent: null,
        slot: null,
        markdown: ['title', 'default'],
      },
      {
        name: 'feature',
        props: { name: 'fast' },
        line: 10,
        path: [1, 3, 3],
        parent: 0,
        slot: 'default',
        markdown: ['default'],
      },
    ])
  })
})

describe('the block-placement contract', () => {
  const site = siteWith({ pricing: PRICING, feature: FEATURE })

  it('passes blocks where their types allow them', async () => {
    expect(await placement(site, BODY)).toStrictEqual([])
  })

  it('refuses a block in the body that goes only in slots', async () => {
    expect(await placement(site, 'Intro\n\n::feature{name="a"}\nA\n::\n')).toStrictEqual([
      {
        code: 'block.top-level',
        line: 3,
        message: 'The block "feature" stands in the body, where it may not.',
      },
    ])
  })

  it('refuses a block in a slot that takes none, and Markdown in a slot of blocks only', async () => {
    const only = siteWith({
      pricing: {
        ...PRICING,
        slots: { ...PRICING.slots, default: { blocks: ['feature'], markdown: false } },
      },
      feature: FEATURE,
    })
    const body = '::pricing{plan="a"}\n#title\n:::feature\nA\n:::\n\n#default\nLoose text\n::\n'
    expect(await placement(only, body)).toStrictEqual([
      {
        code: 'block.markdown',
        line: 1,
        message: 'The slot "default" of the block "pricing" holds blocks only, and Markdown here.',
      },
      {
        code: 'block.child',
        line: 3,
        message: 'The slot "title" of the block "pricing" takes no block "feature".',
      },
    ])
  })

  it('counts the blocks of a slot against its max', async () => {
    const body = `::pricing{plan="a"}\n${['a', 'b', 'c'].map((one) => `:::feature{name="${one}"}\n${one}\n:::\n`).join('\n')}::\n`
    expect(await placement(site, body)).toStrictEqual([
      {
        code: 'block.count',
        line: 1,
        message: 'The slot "default" of the block "pricing" holds 3 blocks, more than 2.',
      },
    ])
  })

  it('counts the blocks of a slot against its min', async () => {
    const strict = siteWith({
      pricing: { ...PRICING, slots: { default: { blocks: ['feature'], markdown: true, min: 1 } } },
      feature: FEATURE,
    })
    expect(await placement(strict, '::pricing{plan="a"}\nNo features.\n::\n')).toStrictEqual([
      {
        code: 'block.count',
        line: 1,
        message: 'The slot "default" of the block "pricing" holds 0 blocks, fewer than 1.',
      },
    ])
  })

  it('stops at 500 blocks in a body, and names the first one past it', async () => {
    const body = Array.from({ length: 501 }, (_, at) => `::pricing{plan="p${at}"}\n::\n`).join('\n')
    expect(await placement(site, body)).toStrictEqual([
      { code: 'block.limit', line: 1501, message: 'The body holds 501 blocks, more than 500.' },
    ])
  })

  it('names a slot the block type lacks', async () => {
    const body = '::pricing{plan="a"}\n#aside\nText\n::\n'
    expect(await placement(site, body)).toStrictEqual([
      {
        code: 'block.markdown',
        line: 1,
        message: 'The block "pricing" has no slot "aside", which holds Markdown here.',
      },
    ])
  })
})

describe('blockText', () => {
  it('reads a block by the attributes of its node and the text it holds', () => {
    expect(
      blockText(['pricing', { plan: 'pro', ':price': '10' }, 'For ', ['strong', {}, 'teams']]),
    ).toBe('{":price":"10","plan":"pro"}  For   teams')
  })
})
