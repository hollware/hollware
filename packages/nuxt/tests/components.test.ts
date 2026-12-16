import { createSSRApp, defineComponent, h, reactive, type App, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vite-plus/test'
import type { EntryBlock } from '@hollware/client'

import HollwareContent from '../src/runtime/components/HollwareContent.ts'
import HollwareLayout from '../src/runtime/components/HollwareLayout.ts'

const scoped = {
  nodes: [['group', { plan: 'pro' }, ['panel', {}, ['offer', { ':tier': 'props.plan' }, 'Deal']]]],
  frontmatter: {},
  meta: {},
}
const scopedBlocks = [
  { id: 'blk_group', name: 'group', parent: null, slot: null, path: [0], hash: 'h' },
  { id: 'blk_panel', name: 'panel', parent: 'blk_group', slot: 'default', path: [0, 2], hash: 'h' },
  {
    id: 'blk_offer',
    name: 'offer',
    parent: 'blk_panel',
    slot: 'default',
    path: [0, 2, 2],
    hash: 'h',
  },
]
const SCOPED_HTML =
  '<group plan="pro" data-hw-block="blk_group"><panel data-hw-block="blk_panel"><offer tier="pro" data-hw-block="blk_offer">Deal</offer></panel></group>'

const bound = {
  nodes: [['group', { plan: 'pro' }, ['settings-probe', { ':settings': 'props' }]]],
  frontmatter: {},
  meta: {},
}
const boundBlocks = [
  { id: 'blk_test', name: 'group', parent: null, slot: null, path: [0], hash: 'h' },
  {
    id: 'blk_probe',
    name: 'settings-probe',
    parent: 'blk_test',
    slot: 'default',
    path: [0, 2],
    hash: 'h',
  },
]
const boundLayout = {
  recipe: 'offer',
  revision: 1,
  nodes: [
    {
      id: 'rcn_1',
      depth: 0,
      kind: 'slot',
      props: { name: 'offer' },
      slot: { name: 'offer', section: 'sec_a', nodes: [0, 1] },
    },
  ],
  unresolved: [],
  tags: ['site'],
}
const BOUND_HTML =
  '<group plan="pro" data-hw-block="blk_test"><output data-id="blk_probe"></output></group>'

const document = {
  nodes: [
    ['h2', { id: 'plans' }, 'Plans'],
    ['pricing', { plan: 'pro' }, ['p', {}, 'Ten a month']],
  ],
  frontmatter: { title: 'Prices' },
  meta: {},
}

const blocks = [
  { id: 'blk_pricing', name: 'pricing', parent: null, slot: null, path: [1], hash: 'h' },
]

const Pricing = defineComponent({
  props: { plan: { type: String, default: undefined } },
  setup(props, { slots }) {
    return () => h('section', { class: `plan-${props.plan}` }, slots.default?.())
  },
})

function render(component: Component, props: Record<string, unknown>) {
  return renderToString(createSSRApp({ render: () => h(component, props) }))
}

function settingsProbe(seen: unknown[]) {
  return defineComponent({
    inheritAttrs: false,
    props: { settings: { type: Object, default: undefined } },
    setup(props, { attrs }) {
      return () => {
        seen.push(props.settings)
        return h('output', { 'data-id': attrs['data-hw-block'] })
      }
    },
  })
}

describe('<HollwareContent> of Nuxt', () => {
  it('binds the whole props of a block alike with its id and without, and gives the id to its component', async () => {
    const seen: unknown[] = []
    const components = { SettingsProbe: settingsProbe(seen) }

    await render(HollwareContent, { entry: { document: bound }, components })
    const html = await render(HollwareContent, {
      entry: { document: bound },
      components,
      blocks: boundBlocks,
      blockIds: true,
    })

    expect(seen).toEqual([
      { plan: 'pro', key: 0 },
      { plan: 'pro', 'data-hw-block': 'blk_test', key: 0 },
    ])
    expect(html).toContain(BOUND_HTML)
  })

  it('keeps the props a block without attributes passes on to the bindings inside it, its id rendered too', async () => {
    expect(
      await render(HollwareContent, {
        entry: { document: scoped },
        blocks: scopedBlocks,
        blockIds: true,
      }),
    ).toContain(SCOPED_HTML)
  })

  it('renders each block with data-hw-block, its id, and none without blocks', async () => {
    expect(
      await render(HollwareContent, {
        entry: { document },
        components: { pricing: Pricing },
        blocks,
        blockIds: true,
      }),
    ).toContain(
      '<section class="plan-pro" data-hw-block="blk_pricing"><p>Ten a month</p></section>',
    )
    expect(
      await render(HollwareContent, { entry: { document }, components: { pricing: Pricing } }),
    ).toContain('<section class="plan-pro"><p>Ten a month</p></section>')
  })
})

describe('<HollwareContent> of Nuxt with blockIds', () => {
  const block = (id: string, name: string, path: number[]) => ({
    id,
    name,
    parent: null,
    slot: null,
    path,
    hash: 'h',
  })
  const withApp = (props: Record<string, unknown>, setUp: (app: App) => void) => {
    const app = createSSRApp({ render: () => h(HollwareContent, props) })
    setUp(app)
    return renderToString(app)
  }

  it('renders an entry with blocks as it renders without them, unless blockIds is set', async () => {
    expect(
      await render(HollwareContent, {
        entry: { document },
        components: { pricing: Pricing },
        blocks,
      }),
    ).toBe(
      '<div class="comark-content"><h2 id="plans">Plans</h2><section class="plan-pro"><p>Ten a month</p></section></div>',
    )
  })

  it('renders a block through a component Comark is given, registered or loaded, with its id', async () => {
    const shown =
      '<section class="plan-pro" data-hw-block="blk_pricing"><p>Ten a month</p></section>'
    const props = { entry: { document }, blocks, blockIds: true }

    const rendered = await Promise.all([
      withApp(props, (app) => {
        app.provide('comark', {
          components: { ProsePricing: Pricing },
          componentManifest: () => null,
        })
      }),
      withApp(props, (app) => {
        app.component('Pricing', Pricing)
      }),
      withApp(props, (app) => {
        app.component('ProsePricing', Pricing)
      }),
      withApp(
        {
          entry: { document: { ...document, nodes: [['listed', { plan: 'pro' }, 'Ten a month']] } },
          blocks: [block('blk_listed', 'listed', [0])],
          blockIds: true,
        },
        (app) => {
          app.provide('comark', {
            components: {},
            componentManifest: (name: string) =>
              name === 'listed' ? Promise.resolve(Pricing) : null,
          })
        },
      ),
    ])

    expect(rendered).toEqual([
      expect.stringContaining(shown),
      expect.stringContaining(shown),
      expect.stringContaining(shown),
      '<div class="comark-content"><section class="plan-pro" data-hw-block="blk_listed">Ten a month</section></div>',
    ])
  })

  it('gives a block its node when its component asks for it, and the bindings inside it what Comark gives them', async () => {
    const seen: unknown[] = []
    const Group = defineComponent({
      props: { __node: { type: Array, default: undefined }, plan: { type: String, default: '' } },
      setup(props, { slots }) {
        return () => h('section', { 'data-node': props.__node?.[0] }, slots.default?.())
      },
    })
    const components = { group: Group, SettingsProbe: settingsProbe(seen) }
    const node = ['group', { plan: 'pro' }, ['settings-probe', { ':settings': 'props' }]]

    await render(HollwareContent, { entry: { document: bound }, components })
    const html = await render(HollwareContent, {
      entry: { document: bound },
      components,
      blocks: boundBlocks,
      blockIds: true,
    })

    expect(html).toContain(
      '<section data-node="group" data-hw-block="blk_test"><output data-id="blk_probe"></output></section>',
    )
    expect(seen).toEqual([
      { plan: 'pro', __node: node, key: 0 },
      { plan: 'pro', __node: node, 'data-hw-block': 'blk_test', key: 0 },
    ])
  })

  it('resolves a literal as and a bound one as Comark does, the same markup every time', async () => {
    const literal = {
      nodes: [['panel', { as: 'aside' }, ['offer', { ':title': 'props.as' }, 'Deal']]],
      frontmatter: {},
      meta: {},
    }
    const bound = {
      nodes: [['panel', { ':as': 'frontmatter.kind' }, 'Body']],
      frontmatter: { kind: 'aside' },
      meta: {},
    }
    const Aside = defineComponent({
      inheritAttrs: false,
      setup(_, { attrs, slots }) {
        return () => h('strong', { 'data-hw-block': attrs['data-hw-block'] }, slots.default?.())
      },
    })
    const panel = [block('blk_panel', 'panel', [0])]
    const both = [...panel, { ...block('blk_offer', 'offer', [0, 2]), parent: 'blk_panel' }]
    const rendered = async (
      document: typeof literal | typeof bound,
      components: Record<string, unknown>,
      blocks?: readonly EntryBlock[],
    ) => {
      const html = () =>
        render(HollwareContent, {
          entry: { document },
          components,
          blocks,
          blockIds: blocks !== undefined,
        })
      const first = await html()
      return first === (await html()) ? first : 'differs'
    }

    expect([
      await rendered(literal, {}),
      await rendered(literal, {}, both),
      await rendered(literal, { Aside }),
      await rendered(literal, { Aside }, both),
      await rendered(bound, { Aside }),
      await rendered(bound, { Aside }, panel),
    ]).toEqual([
      '<div class="comark-content"><panel as="aside"><offer title="aside">Deal</offer></panel></div>',
      '<div class="comark-content"><panel as="aside" data-hw-block="blk_panel"><offer title="aside" data-hw-block="blk_offer">Deal</offer></panel></div>',
      '<div class="comark-content"><strong><offer title="aside">Deal</offer></strong></div>',
      '<div class="comark-content"><strong data-hw-block="blk_panel"><offer title="aside" data-hw-block="blk_offer">Deal</offer></strong></div>',
      '<div class="comark-content"><panel as="aside">Body</panel></div>',
      '<div class="comark-content"><panel as="aside" data-hw-block="blk_panel">Body</panel></div>',
    ])
  })

  it('renders a plain tag, its slots, an attribute named like a slot and a binding of props.__node as without ids, the id added', async () => {
    const slots = {
      nodes: [
        ['panel', { slotTitle: 'hello' }, ['template', { 'v-slot:default': '' }, 'D'], 'z'],
        ['panel', { plan: 'pro' }, ['offer', { ':name': 'props.__node.0' }, 'x']],
      ],
      frontmatter: {},
      meta: {},
    }
    const marked = [
      block('blk_slots', 'panel', [0]),
      block('blk_plan', 'panel', [1]),
      { ...block('blk_offer', 'offer', [1, 2]), parent: 'blk_plan' },
    ]

    expect([
      await render(HollwareContent, { entry: { document: slots } }),
      await render(HollwareContent, { entry: { document: slots }, blocks: marked, blockIds: true }),
    ]).toEqual([
      '<div class="comark-content"><panel slottitle="hello">z</panel><panel plan="pro"><offer>x</offer></panel></div>',
      '<div class="comark-content"><panel slottitle="hello" data-hw-block="blk_slots">z</panel><panel plan="pro" data-hw-block="blk_plan"><offer data-hw-block="blk_offer">x</offer></panel></div>',
    ])
  })

  it('gives an id only to the node its path leads to, whatever another node names in as', async () => {
    const spoofed = {
      nodes: [
        ['panel', {}, 'Real'],
        ['panel', { as: 'hollware-block:blk_real:panel' }, 'Spoofed'],
        ['panel', { as: 'pricing' }, 'Aliased'],
        ['panel', { as: 'aside' }, 'Plain'],
      ],
      frontmatter: {},
      meta: {},
    }

    expect(
      await render(HollwareContent, {
        entry: reactive({ document: spoofed }),
        components: { pricing: Pricing },
        blocks: [
          block('blk_real', 'panel', [0]),
          block('blk_alias', 'panel', [2]),
          block('blk_plain', 'panel', [3]),
        ],
        blockIds: true,
      }),
    ).toBe(
      '<div class="comark-content"><panel data-hw-block="blk_real">Real</panel><panel as="hollware-block:blk_real:panel">Spoofed</panel><section class="plan-undefined" as="pricing" data-hw-block="blk_alias">Aliased</section><panel as="aside" data-hw-block="blk_plain">Plain</panel></div>',
    )
  })
})

describe('<HollwareLayout> of Nuxt', () => {
  it('binds the whole props of a block in a slot alike with its id and without, and gives the id to its component', async () => {
    const seen: unknown[] = []
    const components = { SettingsProbe: settingsProbe(seen) }

    await render(HollwareLayout, { entry: { document: bound }, layout: boundLayout, components })
    const html = await render(HollwareLayout, {
      entry: { document: bound },
      layout: boundLayout,
      components,
      blocks: boundBlocks,
      blockIds: true,
    })

    expect(seen).toEqual([
      { plan: 'pro', key: 0 },
      { plan: 'pro', 'data-hw-block': 'blk_test', key: 0 },
    ])
    expect(html).toContain(BOUND_HTML)
  })

  it('keeps the props a block in a slot passes on to the bindings inside it, its id rendered too', async () => {
    const scopedLayout = {
      recipe: 'offer',
      revision: 1,
      nodes: [
        {
          id: 'rcn_1',
          depth: 0,
          kind: 'slot',
          props: { name: 'offer' },
          slot: { name: 'offer', section: 'sec_a', nodes: [0, 1] },
        },
      ],
      unresolved: [],
      tags: ['site'],
    }

    expect(
      await render(HollwareLayout, {
        entry: { document: scoped },
        layout: scopedLayout,
        blocks: scopedBlocks,
        blockIds: true,
      }),
    ).toContain(SCOPED_HTML)
  })

  it('renders a block in a slot with data-hw-block, its id', async () => {
    const layout = {
      recipe: 'pricing',
      revision: 1,
      nodes: [
        {
          id: 'rcn_1',
          depth: 0,
          kind: 'slot',
          props: { name: 'plans' },
          slot: { name: 'plans', section: 'sec_a', nodes: [1, 2] },
        },
      ],
      unresolved: [],
      tags: ['site'],
    }

    expect(
      await render(HollwareLayout, {
        entry: reactive({ document }),
        layout,
        blocks,
        blockIds: true,
      }),
    ).toBe(
      '<div data-hw-layout="pricing"><div data-hw="slot" data-hw-name="plans"><div class="comark-content"><pricing plan="pro" data-hw-block="blk_pricing"><p>Ten a month</p></pricing></div></div></div>',
    )
    expect(await render(HollwareLayout, { entry: { document }, layout, blocks })).toBe(
      '<div data-hw-layout="pricing"><div data-hw="slot" data-hw-name="plans"><div class="comark-content"><pricing plan="pro"><p>Ten a month</p></pricing></div></div></div>',
    )
  })
})
