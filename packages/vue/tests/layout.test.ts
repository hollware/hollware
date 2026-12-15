import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vite-plus/test'

import { HollwareLayout } from '../src/index.ts'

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

describe('<HollwareLayout>', () => {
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

  it('renders nothing for an entry without a layout', async () => {
    expect(await render({ entry: { document }, layout: null })).toBe('<!---->')
  })
})
