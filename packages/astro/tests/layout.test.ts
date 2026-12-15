import { describe, expect, it } from 'vite-plus/test'

import type { EntryLayout } from '@hollware/client'

import { layoutHtml } from '../src/index.ts'

const layout: EntryLayout = {
  recipe: 'landing',
  revision: 2,
  nodes: [
    { id: 'rcn_1', depth: 0, kind: 'stack', props: { gap: 'lg' } },
    { id: 'rcn_2', depth: 1, kind: 'heading', props: { level: 1 }, text: '<script>"x"</script>' },
    {
      id: 'rcn_3',
      depth: 1,
      kind: 'slot',
      props: { name: 'intro' },
      slot: { name: 'intro', section: 'sec_b', nodes: [1, 3], html: '<p>Inside</p>' },
    },
    {
      id: 'rcn_4',
      depth: 1,
      kind: 'link',
      props: {},
      href: '/a"b?c=<d>',
      external: false,
    },
    { id: 'rcn_5', depth: 2, kind: 'text', props: {}, text: "It's & more" },
    {
      id: 'rcn_6',
      depth: 1,
      kind: 'image',
      props: {},
      image: { src: 'https://cdn.example/a.png', alt: '" onerror="x', width: 640, height: null },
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

describe('layoutHtml', () => {
  it('escapes every text and attribute, and fills a slot with the HTML Hollware made or the site gives', () => {
    expect(layoutHtml(layout, { slots: { aside: '<em>From the site</em>' } })).toBe(
      [
        '<div data-hw-layout="landing"><div data-hw="stack" data-hw-gap="lg">',
        '<h1 data-hw="heading" data-hw-level="1">&lt;script&gt;&quot;x&quot;&lt;/script&gt;</h1>',
        '<div data-hw="slot" data-hw-name="intro"><p>Inside</p></div>',
        '<a data-hw="link" href="/a&quot;b?c=&lt;d&gt;"><p data-hw="text">It&#39;s &amp; more</p></a>',
        '<img data-hw="image" src="https://cdn.example/a.png" alt="&quot; onerror=&quot;x" width="640" loading="lazy">',
        '<div data-hw="slot" data-hw-name="aside"><em>From the site</em></div>',
        '</div></div>',
      ].join(''),
    )
  })

  it('is empty for an entry without a layout', () => {
    expect(layoutHtml(null)).toBe('')
  })
})
