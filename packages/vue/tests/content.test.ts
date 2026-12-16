import { createSSRApp, defineComponent, h, reactive, type App } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vite-plus/test'
import type { EntryBlock } from '@hollware/client'

import { HollwareContent, HollwareImage } from '../src/index.ts'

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
const BOUND_HTML =
  '<group plan="pro" data-hw-block="blk_test"><output data-id="blk_probe"></output></group>'

const document = {
  nodes: [
    ['h1', { id: 'hello' }, 'Hello'],
    ['callout', { type: 'tip' }, ['p', {}, 'Mind the ', ['strong', {}, 'contracts'], '.']],
  ],
  frontmatter: { title: 'Hello' },
  meta: {},
}

const Callout = defineComponent({
  props: { type: { type: String, default: undefined } },
  setup(props, { slots }) {
    return () => h('aside', { 'data-kind': props.type, class: 'my-callout' }, slots.default?.())
  },
})

function render(props: Record<string, unknown>) {
  return renderToString(createSSRApp({ render: () => h(HollwareContent, props) }))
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

describe('<HollwareContent>', () => {
  it('binds the whole props of a block alike with its id and without, and gives the id to its component', async () => {
    const seen: unknown[] = []
    const components = { SettingsProbe: settingsProbe(seen) }

    await render({ entry: { document: bound }, components })
    const html = await render({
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
      await render({ entry: { document: scoped }, blocks: scopedBlocks, blockIds: true }),
    ).toContain(SCOPED_HTML)
  })

  it('renders the document on the server, a component of the entry as the site maps it', async () => {
    const html = await render({ entry: { document }, components: { callout: Callout } })

    expect(html).toContain('<h1 id="hello">Hello</h1>')
    expect(html).toContain(
      '<aside data-kind="tip" class="my-callout"><p>Mind the <strong>contracts</strong>.</p></aside>',
    )
  })

  it('renders an element with no mapping as the plain tag', async () => {
    const html = await render({ entry: { document } })

    expect(html).toContain(
      '<callout type="tip"><p>Mind the <strong>contracts</strong>.</p></callout>',
    )
  })

  it('renders each block with data-hw-block, its id, on a component of the site and on a plain tag', async () => {
    const blocks = [
      { id: 'blk_callout', name: 'callout', parent: null, slot: null, path: [1], hash: 'h' },
    ]

    expect(
      await render({
        entry: { document },
        components: { callout: Callout },
        blocks,
        blockIds: true,
      }),
    ).toContain('<aside data-kind="tip" class="my-callout" data-hw-block="blk_callout">')
    expect(await render({ entry: { document }, blocks, blockIds: true })).toContain(
      '<callout type="tip" data-hw-block="blk_callout">',
    )
  })

  it('renders an image with its size and copies, as Hollware gives them to a site', async () => {
    const image = {
      nodes: [
        [
          'img',
          {
            src: 'https://cms.test/assets/blog/ast_a',
            alt: 'A diagram',
            srcset:
              'https://cms.test/assets/blog/ast_a/640 640w, https://cms.test/assets/blog/ast_a 1600w',
            sizes: '(min-width: 1600px) 1600px, 100vw',
            width: '1600',
            height: '900',
          },
        ],
      ],
      frontmatter: {},
      meta: {},
    }

    const html = await render({ entry: { document: image } })

    expect(html).toContain(
      'srcset="https://cms.test/assets/blog/ast_a/640 640w, https://cms.test/assets/blog/ast_a 1600w"',
    )
    expect(html).toContain('sizes="(min-width: 1600px) 1600px, 100vw"')
    expect(html).toContain('width="1600"')
    expect(html).toContain('height="900"')
  })

  it('renders nothing for an entry without a document', async () => {
    expect(await render({ entry: { frontmatter: {} } })).toBe('<!---->')
    expect(await render({ entry: null })).toBe('<!---->')
    expect(await render({ entry: { document: { nodes: 'x' } } })).toBe('<!---->')
  })
})

describe('<HollwareImage>', () => {
  const COVER = 'https://cms.test/assets/blog/ast_a'
  const post = {
    frontmatter: { img: COVER },
    images: {
      [COVER]: { width: 1600, height: 900, srcset: `${COVER}/640 640w`, alt: 'A diagram' },
    },
  }
  const image = (props: { entry: typeof post; field: string; loading?: string; alt?: string }) =>
    renderToString(createSSRApp({ render: () => h(HollwareImage, props) }))

  it('renders the image of a frontmatter field with its alt, size and copies; an attribute given wins', async () => {
    expect(await image({ entry: post, field: 'img', loading: 'lazy' })).toBe(
      `<img src="${COVER}" alt="A diagram" srcset="${COVER}/640 640w" sizes="(min-width: 1600px) 1600px, 100vw" width="1600" height="900" loading="lazy">`,
    )
    expect(await image({ entry: post, field: 'img', alt: 'Mine' })).toContain('alt="Mine"')
    expect(await image({ entry: post, field: 'none' })).toBe('<!---->')
  })
})

describe('<HollwareContent> with blockIds', () => {
  const block = (id: string, name: string, path: number[]) => ({
    id,
    name,
    parent: null,
    slot: null,
    path,
    hash: 'h',
  })
  const callout = [block('blk_callout', 'callout', [1])]
  const withApp = (props: Record<string, unknown>, setUp: (app: App) => void) => {
    const app = createSSRApp({ render: () => h(HollwareContent, props) })
    setUp(app)
    return renderToString(app)
  }

  it('renders an entry with blocks as it renders without them, unless blockIds is set', async () => {
    expect(
      await render({ entry: { document }, components: { callout: Callout }, blocks: callout }),
    ).toBe(
      '<div class="comark-content"><h1 id="hello">Hello</h1><aside data-kind="tip" class="my-callout"><p>Mind the <strong>contracts</strong>.</p></aside></div>',
    )
  })

  it('renders a block through a component Comark is given, registered or loaded, with its id', async () => {
    const shown =
      '<aside data-kind="tip" class="my-callout" data-hw-block="blk_callout"><p>Mind the <strong>contracts</strong>.</p></aside>'
    const props = { entry: { document }, blocks: callout, blockIds: true }

    const injected = await withApp(props, (app) => {
      app.provide('comark', {
        components: { ProseCallout: Callout },
        componentManifest: () => null,
      })
    })
    const registered = await withApp(props, (app) => {
      app.component('Callout', Callout)
    })
    const prose = await withApp(props, (app) => {
      app.component('ProseCallout', Callout)
    })
    const loaded = await withApp(props, (app) => {
      app.provide('comark', {
        components: {},
        componentManifest: (name: string) => (name === 'callout' ? Promise.resolve(Callout) : null),
      })
    })

    expect([injected, registered, prose, loaded].map((html) => html.includes(shown))).toEqual([
      true,
      true,
      true,
      true,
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

    await render({ entry: { document: bound }, components })
    const html = await render({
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
        render({ entry: { document }, components, blocks, blockIds: blocks !== undefined })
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
      await render({ entry: { document: slots } }),
      await render({ entry: { document: slots }, blocks: marked, blockIds: true }),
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
        ['panel', { as: 'callout' }, 'Aliased'],
        ['panel', { as: 'aside' }, 'Plain'],
      ],
      frontmatter: {},
      meta: {},
    }
    const blocks = [
      block('blk_real', 'panel', [0]),
      block('blk_alias', 'panel', [2]),
      block('blk_plain', 'panel', [3]),
    ]

    expect(
      await render({
        entry: reactive({ document: spoofed }),
        components: { callout: Callout },
        blocks,
        blockIds: true,
      }),
    ).toBe(
      '<div class="comark-content"><panel data-hw-block="blk_real">Real</panel><panel as="hollware-block:blk_real:panel">Spoofed</panel><aside class="my-callout" as="callout" data-hw-block="blk_alias">Aliased</aside><panel as="aside" data-hw-block="blk_plain">Plain</panel></div>',
    )
  })
})
