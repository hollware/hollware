import { describe, expect, it } from 'vite-plus/test'
import type { EntryBlock } from '@hollware/client'
import { renderToString } from 'react-dom/server'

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

function Callout(props: { type?: string; children?: React.ReactNode }) {
  return (
    <aside data-kind={props.type} className="my-callout">
      {props.children}
    </aside>
  )
}

describe('<HollwareContent>', () => {
  it('binds the whole props of a block alike with its id and without, and gives the id to its component', () => {
    const seen: unknown[] = []
    function SettingsProbe(props: {
      readonly settings?: unknown
      readonly 'data-hw-block'?: string
    }) {
      seen.push(props.settings)
      return <output data-id={props['data-hw-block']} />
    }
    const entry = { document: bound }

    renderToString(<HollwareContent entry={entry} components={{ SettingsProbe }} />)
    const html = renderToString(
      <HollwareContent
        entry={entry}
        components={{ SettingsProbe }}
        blocks={boundBlocks}
        blockIds
      />,
    )

    expect(seen).toEqual([
      { plan: 'pro', key: 0 },
      { plan: 'pro', 'data-hw-block': 'blk_test', key: 0 },
    ])
    expect(html).toContain(BOUND_HTML)
  })

  it('keeps the props a block without attributes passes on to the bindings inside it, its id rendered too', () => {
    expect(
      renderToString(
        <HollwareContent entry={{ document: scoped }} blocks={scopedBlocks} blockIds />,
      ),
    ).toContain(SCOPED_HTML)
  })

  it('renders the document on the server, a component of the entry as the site maps it', () => {
    const html = renderToString(
      <HollwareContent entry={{ document }} components={{ Callout }} className="post" />,
    )

    expect(html).toBe(
      '<div class="comark-content post"><h1 id="hello">Hello</h1>' +
        '<aside data-kind="tip" class="my-callout"><p>Mind the <strong>contracts</strong>.</p></aside></div>',
    )
  })

  it('renders a component nobody mapped as the plain tag, children kept', () => {
    const html = renderToString(<HollwareContent entry={{ document }} />)

    expect(html).toBe(
      '<div class="comark-content "><h1 id="hello">Hello</h1>' +
        '<callout type="tip"><p>Mind the <strong>contracts</strong>.</p></callout></div>',
    )
  })

  it('renders each block with data-hw-block, its id, as a prop of the component of the site and on a plain tag', () => {
    const blocks = [
      { id: 'blk_callout', name: 'callout', parent: null, slot: null, path: [1], hash: 'h' },
    ]
    function Marked(props: {
      type?: string
      'data-hw-block'?: string
      children?: React.ReactNode
    }) {
      return <aside data-hw-block={props['data-hw-block']}>{props.children}</aside>
    }

    expect(
      renderToString(
        <HollwareContent
          entry={{ document }}
          components={{ Callout: Marked }}
          blocks={blocks}
          blockIds
        />,
      ),
    ).toContain('<aside data-hw-block="blk_callout"><p>')
    expect(
      renderToString(<HollwareContent entry={{ document }} blocks={blocks} blockIds />),
    ).toContain('<callout type="tip" data-hw-block="blk_callout"><p>')
  })

  it('renders an image with its size and copies, as Hollware gives them to a site', () => {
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

    const html = renderToString(<HollwareContent entry={{ document: image }} />)

    expect(html).toContain(
      'srcset="https://cms.test/assets/blog/ast_a/640 640w, https://cms.test/assets/blog/ast_a 1600w"',
    )
    expect(html).toContain('sizes="(min-width: 1600px) 1600px, 100vw"')
    expect(html).toContain('width="1600"')
    expect(html).toContain('height="900"')
  })

  it('renders nothing for an entry with no document, or no entry', () => {
    expect([
      renderToString(<HollwareContent entry={undefined} />),
      renderToString(<HollwareContent entry={null} />),
      renderToString(<HollwareContent entry={{}} />),
      renderToString(<HollwareContent entry={{ document: 'not a document' }} />),
    ]).toEqual(['', '', '', ''])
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

  it('renders the image of a frontmatter field with its alt, size and copies; a prop given wins', () => {
    expect(renderToString(<HollwareImage entry={post} field="img" loading="lazy" />)).toBe(
      `<img src="${COVER}" alt="A diagram" srcSet="${COVER}/640 640w" sizes="(min-width: 1600px) 1600px, 100vw" width="1600" height="900" loading="lazy"/>`,
    )
    expect(renderToString(<HollwareImage entry={post} field="img" alt="" />)).toContain('alt=""')
    expect(renderToString(<HollwareImage entry={post} field="none" />)).toBe('')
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

  it('renders an entry with blocks as it renders without them, unless blockIds is set', () => {
    expect(
      renderToString(
        <HollwareContent entry={{ document }} components={{ Callout }} blocks={callout} />,
      ) + renderToString(<HollwareContent entry={{ document }} blocks={callout} />),
    ).toBe(
      '<div class="comark-content "><h1 id="hello">Hello</h1><aside data-kind="tip" class="my-callout"><p>Mind the <strong>contracts</strong>.</p></aside></div>' +
        '<div class="comark-content "><h1 id="hello">Hello</h1><callout type="tip"><p>Mind the <strong>contracts</strong>.</p></callout></div>',
    )
  })

  it('renders a block through the component Comark resolves for its name, with its id', () => {
    const shown =
      '<aside data-kind="tip" class="my-callout" data-hw-block="blk_callout"><p>Mind the <strong>contracts</strong>.</p></aside>'
    function Marked(props: {
      type?: string
      'data-hw-block'?: string
      children?: React.ReactNode
    }) {
      return (
        <aside data-kind={props.type} className="my-callout" data-hw-block={props['data-hw-block']}>
          {props.children}
        </aside>
      )
    }
    const as = (components: React.ComponentProps<typeof HollwareContent>['components']) =>
      renderToString(
        <HollwareContent entry={{ document }} components={components} blocks={callout} blockIds />,
      ).includes(shown)

    expect([
      as({ ProseCallout: Marked, Callout }),
      as({ Callout: Marked, callout: Callout }),
      as({ callout: Marked }),
    ]).toEqual([true, true, true])
  })

  it('gives a block its node when its component asks for it, and the bindings inside it what Comark gives them', () => {
    const seen: unknown[] = []
    function SettingsProbe(props: { readonly settings?: unknown }) {
      seen.push(props.settings)
      return <output />
    }
    function Group(props: {
      readonly __node?: readonly unknown[]
      readonly 'data-hw-block'?: string
      children?: React.ReactNode
    }) {
      return (
        <section data-node={String(props.__node?.[0])} data-hw-block={props['data-hw-block']}>
          {props.children}
        </section>
      )
    }
    Group.propTypes = { __node: () => null }
    const node = ['group', { plan: 'pro' }, ['settings-probe', { ':settings': 'props' }]]

    renderToString(
      <HollwareContent entry={{ document: bound }} components={{ Group, SettingsProbe }} />,
    )
    const html = renderToString(
      <HollwareContent
        entry={{ document: bound }}
        components={{ Group, SettingsProbe }}
        blocks={boundBlocks}
        blockIds
      />,
    )

    expect(html).toBe(
      '<div class="comark-content "><section data-node="group" data-hw-block="blk_test"><output></output></section></div>',
    )
    expect(seen).toEqual([
      { plan: 'pro', __node: node, key: 0 },
      { plan: 'pro', __node: node, 'data-hw-block': 'blk_test', key: 0 },
    ])
  })

  it('resolves a literal as and a bound one as Comark does, the same markup every time', () => {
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
    function Aside(props: { readonly 'data-hw-block'?: string; children?: React.ReactNode }) {
      return <strong data-hw-block={props['data-hw-block']}>{props.children}</strong>
    }
    const panel = [block('blk_panel', 'panel', [0])]
    const both = [...panel, { ...block('blk_offer', 'offer', [0, 2]), parent: 'blk_panel' }]
    const rendered = (
      document: typeof literal | typeof bound,
      components: React.ComponentProps<typeof HollwareContent>['components'],
      blocks?: readonly EntryBlock[],
    ) => {
      const html = () =>
        renderToString(
          <HollwareContent
            entry={{ document }}
            components={components}
            blocks={blocks}
            blockIds={blocks !== undefined}
          />,
        )
      const first = html()
      return first === html() ? first : 'differs'
    }

    expect([
      rendered(literal, {}),
      rendered(literal, {}, both),
      rendered(literal, { Aside }),
      rendered(literal, { Aside }, both),
      rendered(bound, { Aside }),
      rendered(bound, { Aside }, panel),
    ]).toEqual([
      '<div class="comark-content "><panel as="aside"><offer title="aside">Deal</offer></panel></div>',
      '<div class="comark-content "><panel as="aside" data-hw-block="blk_panel"><offer title="aside" data-hw-block="blk_offer">Deal</offer></panel></div>',
      '<div class="comark-content "><strong><offer title="aside">Deal</offer></strong></div>',
      '<div class="comark-content "><strong data-hw-block="blk_panel"><offer title="aside" data-hw-block="blk_offer">Deal</offer></strong></div>',
      '<div class="comark-content "><panel as="aside">Body</panel></div>',
      '<div class="comark-content "><panel as="aside" data-hw-block="blk_panel">Body</panel></div>',
    ])
  })

  it('keeps an attribute of a plain tag that only looks like a slot, and drops its named slots', () => {
    const titled = {
      nodes: [
        ['panel', { slotTitle: 'hello' }, 'x'],
        ['panel', {}, ['template', { name: 'title' }, 'T'], 'y'],
        ['panel', { slotDefault: 'kept' }, ['template', { name: 'default' }, 'D'], 'z'],
      ],
      frontmatter: {},
      meta: {},
    }

    expect(
      renderToString(
        <HollwareContent
          entry={{ document: titled }}
          blocks={[
            block('blk_hello', 'panel', [0]),
            block('blk_named', 'panel', [1]),
            block('blk_default', 'panel', [2]),
          ]}
          blockIds
        />,
      ),
    ).toBe(
      '<div class="comark-content "><panel slotTitle="hello" data-hw-block="blk_hello">x</panel><panel data-hw-block="blk_named">y</panel><panel slotDefault="kept" data-hw-block="blk_default">z</panel></div>',
    )
  })

  it('gives a component the props of a node that is no block as it would without ids', () => {
    const twice = {
      nodes: [
        ['callout', { type: 'tip' }, 'a'],
        ['callout', { type: 'note' }, 'b'],
      ],
      frontmatter: {},
      meta: {},
    }
    function Keys(props: Record<string, unknown>) {
      return <i>{Object.keys(props).join(',')}</i>
    }

    expect(
      renderToString(
        <HollwareContent
          entry={{ document: twice }}
          components={{ Callout: Keys }}
          blocks={callout.map((one) => ({ ...one, path: [0] }))}
          blockIds
        />,
      ),
    ).toBe(
      '<div class="comark-content "><i>type,data-hw-block,children</i><i>type,children</i></div>',
    )
  })

  it('renders a plain tag, its slots, an attribute named like a slot and a binding of props.__node as without ids, the id added', () => {
    const slots = {
      nodes: [
        ['panel', { slotTitle: 'hello' }, ['template', { '#default': '' }, 'D'], 'z'],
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
      renderToString(<HollwareContent entry={{ document: slots }} />),
      renderToString(<HollwareContent entry={{ document: slots }} blocks={marked} blockIds />),
    ]).toEqual([
      '<div class="comark-content "><panel slotTitle="hello">z</panel><panel plan="pro"><offer>x</offer></panel></div>',
      '<div class="comark-content "><panel slotTitle="hello" data-hw-block="blk_slots">z</panel><panel plan="pro" data-hw-block="blk_plan"><offer data-hw-block="blk_offer">x</offer></panel></div>',
    ])
  })

  it('gives an id only to the node its path leads to, whatever another node names in as', () => {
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
    function Shown(props: { as?: string; 'data-hw-block'?: string; children?: React.ReactNode }) {
      return (
        <aside data-as={props.as} data-hw-block={props['data-hw-block']}>
          {props.children}
        </aside>
      )
    }

    expect(
      renderToString(
        <HollwareContent
          entry={{ document: spoofed }}
          components={{ callout: Shown }}
          blocks={[
            block('blk_real', 'panel', [0]),
            block('blk_alias', 'panel', [2]),
            block('blk_plain', 'panel', [3]),
          ]}
          blockIds
        />,
      ),
    ).toBe(
      '<div class="comark-content "><panel data-hw-block="blk_real">Real</panel><panel as="hollware-block:blk_real:panel">Spoofed</panel><aside data-as="callout" data-hw-block="blk_alias">Aliased</aside><panel as="aside" data-hw-block="blk_plain">Plain</panel></div>',
    )
  })
})
