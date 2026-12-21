import { createSSRApp, defineComponent, h, reactive } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vite-plus/test'

import { HollwareLayout } from '../src/index.ts'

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
    ['p', {}, 'Before'],
    ['h2', { id: 'intro' }, 'Intro'],
    ['p', {}, 'Inside ', ['strong', {}, 'the intro']],
    ['p', {}, 'After'],
  ],
  frontmatter: { title: 'Hello' },
  meta: {},
}

const layout = {
  recipe: 'landing',
  revision: 2,
  nodes: [
    { id: 'rcn_1', depth: 0, kind: 'stack', props: { gap: 'lg' } },
    { id: 'rcn_2', depth: 1, kind: 'heading', props: { level: 1 }, text: '<script>x</script>' },
    {
      id: 'rcn_3',
      depth: 1,
      kind: 'slot',
      props: { name: 'intro' },
      slot: { name: 'intro', section: 'sec_b', nodes: [1, 3] },
    },
    {
      id: 'rcn_4',
      depth: 1,
      kind: 'button',
      props: { variant: 'primary' },
      href: 'https://example.com/go',
      external: true,
    },
    { id: 'rcn_5', depth: 2, kind: 'text', props: {}, text: 'Start now' },
    {
      id: 'rcn_6',
      depth: 1,
      kind: 'image',
      props: {},
      image: { src: '/cover.png', alt: 'A cover', width: 640, height: 320 },
    },
    {
      id: 'rcn_7',
      depth: 1,
      kind: 'slot',
      props: { name: 'aside' },
      slot: { name: 'aside', section: null, nodes: null },
    },
  ],
  unresolved: [],
  tags: ['site'],
}

function render(props: Record<string, unknown>, slots: Record<string, () => unknown> = {}) {
  return renderToString(createSSRApp({ render: () => h(HollwareLayout, props, slots) }))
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

describe('<HollwareLayout>', () => {
  it('binds the whole props of a block in a slot alike with its id and without, and gives the id to its component', async () => {
    const seen: unknown[] = []
    const components = { SettingsProbe: settingsProbe(seen) }

    await render({ entry: { document: bound }, layout: boundLayout, components })
    const html = await render({
      entry: { document: bound },
      layout: boundLayout,
      components,
      blocks: boundBlocks,
      blockIds: true,
    })

    expect(seen).toEqual([
      { plan: 'pro', key: '0' },
      { plan: 'pro', 'data-hw-block': 'blk_test', key: '0' },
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
      await render({
        entry: { document: scoped },
        layout: scopedLayout,
        blocks: scopedBlocks,
        blockIds: true,
      }),
    ).toContain(SCOPED_HTML)
  })

  it('renders the nodes nested, the text as text, a slot as its part of the document and one the site fills', async () => {
    const html = await render(
      { entry: { document }, layout },
      { aside: () => h('em', {}, 'From the site') },
    )

    expect(html).toBe(
      [
        '<div data-hw-layout="landing"><div data-hw="stack" data-hw-gap="lg">',
        '<h1 data-hw="heading" data-hw-level="1">&lt;script&gt;x&lt;/script&gt;</h1>',
        '<div data-hw="slot" data-hw-name="intro"><div class="comark-content"><h2 id="intro">Intro</h2><p>Inside <strong>the intro</strong></p></div></div>',
        '<a data-hw="button" data-hw-variant="primary" href="https://example.com/go" rel="noopener noreferrer"><p data-hw="text">Start now</p></a>',
        '<img data-hw="image" src="/cover.png" alt="A cover" width="640" height="320" loading="lazy">',
        '<div data-hw="slot" data-hw-name="aside"><em>From the site</em></div>',
        '</div></div>',
      ].join(''),
    )
  })

  it('renders a block in a slot with data-hw-block, its id', async () => {
    const blocks = [
      { id: 'blk_strong', name: 'strong', parent: null, slot: null, path: [2, 3], hash: 'h' },
    ]

    expect(
      await render({ entry: reactive({ document }), layout, blocks, blockIds: true }),
    ).toContain('<p>Inside <strong data-hw-block="blk_strong">the intro</strong></p>')
    expect(await render({ entry: { document }, layout, blocks })).toContain(
      '<p>Inside <strong>the intro</strong></p>',
    )
  })

  it('renders nothing for an entry without a layout', async () => {
    expect(await render({ entry: { document }, layout: null })).toBe('<!---->')
  })
})
