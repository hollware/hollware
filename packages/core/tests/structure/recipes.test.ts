import { describe, expect, it } from 'vite-plus/test'

import { assetIdOf } from '../../src/media/index.ts'

import {
  layoutOf,
  layoutRecipeName,
  layoutViolation,
  resolveLayout,
  type LayoutInput,
} from '../../src/recipes.ts'
import {
  isSafeHref,
  layoutProblems,
  storedRecipe,
  type StoredRecipeNode,
} from '../../src/recipes/stored.ts'

const id = (n: number) => `rcn_${String(n).padStart(26, '0')}`

function node(n: number, depth: number, kind: StoredRecipeNode['kind'], rest: object = {}) {
  return { id: id(n), depth, kind, props: {}, ...rest }
}

function issues(nodes: readonly object[]) {
  const parsed = storedRecipe.safeParse({ revision: 1, nodes })
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
}

const LANDING = storedRecipe.parse({
  revision: 3,
  label: { en: 'Landing' },
  nodes: [
    node(1, 0, 'stack', { props: { gap: 'lg', tone: 'muted' } }),
    node(2, 1, 'heading', { props: { level: 1 }, bind: { field: 'title' } }),
    node(3, 1, 'image', { props: { ratio: '16:9' }, bind: { field: 'cover' } }),
    node(4, 1, 'slot', { props: { name: 'intro' }, bind: { section: 'Intro' } }),
    node(5, 1, 'button', { props: { variant: 'primary' }, bind: { field: 'ctaUrl' } }),
    node(6, 2, 'text', { bind: { text: { en: 'Start now', es: 'Empieza' } } }),
    node(7, 1, 'slot', { props: { name: 'aside' } }),
  ],
})

function input(overrides: Partial<LayoutInput> = {}): LayoutInput {
  return {
    name: 'landing',
    recipe: LANDING,
    locale: 'es',
    defaultLocale: 'en',
    frontmatter: { title: 'Hola', cover: 'https://cdn.example/a.png', ctaUrl: '/empezar/' },
    nodes: 9,
    sections: [
      { id: 'sec_a', heading: null, nodeStart: 0, nodeEnd: 2 },
      { id: 'sec_b', heading: 'Intro', nodeStart: 2, nodeEnd: 6 },
      { id: 'sec_c', heading: 'Más', nodeStart: 6, nodeEnd: 9 },
    ],
    ...overrides,
  }
}

describe('a stored recipe', () => {
  it('takes a flat tree of the vocabulary with token props', () => {
    expect(LANDING.nodes.map((one) => one.kind)).toEqual([
      'stack',
      'heading',
      'image',
      'slot',
      'button',
      'text',
      'slot',
    ])
  })

  it('refuses a node more than one level below the one before it, and a node under a leaf', () => {
    expect(
      issues([
        node(1, 0, 'stack'),
        node(2, 2, 'spacer'),
        node(3, 0, 'spacer'),
        node(4, 1, 'spacer'),
      ]),
    ).toEqual([
      'nodes.1.depth: A node is at most one level below the node before it, which is at depth 0.',
      'nodes.3.depth: A spacer holds no other node.',
    ])
  })

  it('refuses a link that holds a stack, a repeated id, a prop that is no token and a missing bind', () => {
    expect(
      issues([
        node(1, 0, 'link', { bind: { url: '/a/' } }),
        node(2, 1, 'stack'),
        node(2, 0, 'stack', { props: { gap: '13px' } }),
        node(4, 0, 'heading'),
      ]),
    ).toEqual([
      'nodes.1.kind: A link holds text, heading and image nodes only.',
      'nodes.2.id: The id rcn_00000000000000000000000002 names another node of the recipe.',
      'nodes.2.props.gap: Invalid option: expected one of "none"|"xs"|"sm"|"md"|"lg"|"xl"',
      'nodes.3.bind: A heading needs a bind: field or text.',
    ])
  })

  it('refuses a bind its kind does not take, the body twice and a section beside the body', () => {
    expect(
      issues([
        node(1, 0, 'image', { bind: { text: { en: 'x' } } }),
        node(2, 0, 'slot', { bind: { body: true } }),
        node(3, 0, 'slot', { bind: { body: true } }),
        node(4, 0, 'slot', { bind: { section: 'Intro' } }),
      ]),
    ).toEqual([
      'nodes.0.bind: A image takes a bind of field, not text.',
      'nodes.2.bind: A recipe shows the body once, and not beside a section of it.',
      'nodes.3.bind: A recipe shows each section once, and none beside the whole body.',
    ])
  })

  it('refuses a fixed URL that is no path, anchor, http, https or mailto URL', () => {
    expect(issues([node(1, 0, 'button', { bind: { url: 'javascript:alert(1)' } })])).toEqual([
      'nodes.0.bind.url: A URL of a layout is a path of the site, an anchor, or an http, https or mailto URL.',
    ])
  })
})

describe('isSafeHref', () => {
  it('takes a path, an anchor and http, https or mailto URLs, and nothing else', () => {
    const tried = [
      '/a/',
      '#top',
      'https://x.dev',
      'http://x.dev',
      'mailto:a@x.dev',
      '//evil.dev',
      '/\\evil.dev',
      'javascript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      '/a b',
      '',
    ]
    expect(tried.filter((href) => isSafeHref(href))).toEqual([
      '/a/',
      '#top',
      'https://x.dev',
      'http://x.dev',
      'mailto:a@x.dev',
    ])
  })
})

describe('resolveLayout', () => {
  it('binds fields, literal text in the locale and the section a slot names, as ranges of the document', () => {
    expect(resolveLayout(input())).toEqual({
      recipe: 'landing',
      revision: 3,
      nodes: [
        { id: id(1), depth: 0, kind: 'stack', props: { gap: 'lg', tone: 'muted' } },
        { id: id(2), depth: 1, kind: 'heading', props: { level: 1 }, text: 'Hola' },
        {
          id: id(3),
          depth: 1,
          kind: 'image',
          props: { ratio: '16:9' },
          image: { src: 'https://cdn.example/a.png', alt: '' },
        },
        {
          id: id(4),
          depth: 1,
          kind: 'slot',
          props: { name: 'intro' },
          slot: { name: 'intro', section: 'sec_b', nodes: [2, 6] },
        },
        {
          id: id(5),
          depth: 1,
          kind: 'button',
          props: { variant: 'primary' },
          href: '/empezar/',
          external: false,
        },
        { id: id(6), depth: 2, kind: 'text', props: {}, text: 'Empieza' },
        {
          id: id(7),
          depth: 1,
          kind: 'slot',
          props: { name: 'aside' },
          slot: { name: 'aside', section: null, nodes: null },
        },
      ],
      unresolved: [],
    })
  })

  it('leaves out, with its subtree, a node whose field is unsafe, missing or of another type', () => {
    const answer = resolveLayout(
      input({
        locale: 'fr',
        frontmatter: { title: { x: 1 }, cover: 'javascript:alert(1)', ctaUrl: 'data:text/html,x' },
      }),
    )
    expect(answer.nodes.map((one) => one.id)).toEqual([id(1), id(4), id(7)])
    expect(answer.unresolved).toEqual([
      { node: id(2), reason: 'type' },
      { node: id(3), reason: 'unsafe' },
      { node: id(5), reason: 'unsafe' },
    ])
  })

  it('falls back to the default locale for literal text, and leaves out text longer than the limit', () => {
    const answer = resolveLayout(
      input({ locale: 'fr', frontmatter: { title: 'x'.repeat(2001), ctaUrl: 'mailto:a@x.dev' } }),
    )
    expect(answer.unresolved).toEqual([
      { node: id(2), reason: 'long' },
      { node: id(3), reason: 'missing' },
    ])
    expect(answer.nodes.find((one) => one.id === id(6))?.text).toBe('Start now')
    expect(answer.nodes.find((one) => one.id === id(5))?.external).toBe(true)
  })

  it('names a section by its heading only when one section has it', () => {
    const twice = input({
      sections: [
        { id: 'sec_b', heading: 'Intro', nodeStart: 0, nodeEnd: 2 },
        { id: 'sec_c', heading: 'Intro', nodeStart: 2, nodeEnd: 4 },
      ],
    })
    expect(resolveLayout(twice).unresolved).toEqual([{ node: id(4), reason: 'ambiguous' }])
    expect(resolveLayout(input({ sections: [] })).unresolved).toEqual([
      { node: id(4), reason: 'section' },
    ])
  })

  it('gives a body slot every node, and an image its alt and size from the images of the entry', () => {
    const recipe = storedRecipe.parse({
      revision: 1,
      nodes: [
        node(1, 0, 'image', { bind: { field: 'cover' } }),
        node(2, 0, 'slot', { bind: { body: true } }),
      ],
    })
    const answer = resolveLayout(
      input({
        recipe,
        frontmatter: { cover: { src: '/c.png', alt: 'Own' } },
        images: { '/c.png': { alt: 'Stored', width: 10, height: 5 } },
      }),
    )
    expect(answer.nodes.map((one) => one.image ?? one.slot)).toEqual([
      { src: '/c.png', alt: 'Own', width: 10, height: 5 },
      { name: null, section: null, nodes: [0, 9] },
    ])
  })
})

describe('the image of a layout', () => {
  it('shows an asset the media writer stored, by its asset: reference, and no other id', async () => {
    const recipe = storedRecipe.parse({
      revision: 1,
      nodes: [node(1, 0, 'image', { bind: { field: 'cover' } })],
    })
    const stored = `asset:${await assetIdOf('blog', 'a'.repeat(64))}`
    const shown = resolveLayout(input({ recipe, frontmatter: { cover: stored } }))
    const other = resolveLayout(
      input({ recipe, frontmatter: { cover: 'asset:ast_01JAB3XQ8ZK4M6N2P5R7S9T0VW' } }),
    )

    expect(shown.nodes.map((one) => one.image)).toEqual([
      { src: 'asset:ast_e146556d820cda0ffcf9d85c30', alt: '' },
    ])
    expect(other.unresolved).toEqual([{ node: id(1), reason: 'unsafe' }])
  })
})

describe('the layout of an entry', () => {
  it('is the recipe its field names, else the default, else none', () => {
    const layout = { revision: 1, default: 'article', field: 'layout' }
    expect(layoutRecipeName(layout, { layout: 'landing' })).toBe('landing')
    expect(layoutRecipeName(layout, { layout: '' })).toBe('article')
    expect(layoutRecipeName({ ...layout, field: null }, { layout: 'landing' })).toBe('article')
    expect(layoutRecipeName(null, { layout: 'landing' })).toBeNull()
  })

  it('is the selection of its collection, else of its family', () => {
    const layouts = { docs: { revision: 2, default: 'guide', field: null }, bad: { revision: 0 } }
    expect(layoutOf(layouts, 'docs@2', 'docs')?.default).toBe('guide')
    expect(layoutOf(layouts, 'bad')).toBeNull()
    expect(layoutOf(layouts, 'blog')).toBeNull()
  })

  it('fails layout-exists at the field that names the recipe', () => {
    expect(layoutViolation('gone', 'layout')).toMatchObject({
      contract: 'layout-exists',
      path: '/frontmatter/layout',
      params: { recipe: 'gone' },
    })
  })
})

describe('layoutProblems', () => {
  const site = (layouts: Record<string, unknown>) => ({
    key: 'web',
    collections: new Map([['pages', { fields: { title: {}, cover: {}, ctaUrl: {}, layout: {} } }]]),
    recipes: { landing: LANDING },
    layouts,
  })

  it('names a collection, a field and a recipe the site lacks, and a field the default binds', () => {
    const bare = storedRecipe.parse({
      revision: 1,
      nodes: [node(1, 0, 'text', { bind: { field: 'subtitle' } })],
    })
    expect(
      layoutProblems({
        ...site({
          blog: { revision: 1, default: 'landing', field: null },
          pages: { revision: 1, default: 'gone', field: 'kind' },
        }),
      }).map((problem) => `${problem.path} ${problem.message}`),
    ).toEqual([
      'sites.web.layouts.blog names "blog", which is no collection of the site',
      'sites.web.layouts.pages.field is "kind", which is no field of the collection',
      'sites.web.layouts.pages.default is "gone", which is no recipe of the site',
    ])
    expect(
      layoutProblems({
        ...site({ pages: { revision: 1, default: 'bare', field: 'layout' } }),
        recipes: { bare },
      }).map((problem) => problem.message),
    ).toEqual(['is "bare", which binds "subtitle", no field of the collection'])
    expect(
      layoutProblems(site({ pages: { revision: 1, default: 'landing', field: 'layout' } })),
    ).toEqual([])
  })

  it('names a default the site lacks when the first version of the collection is deleted', () => {
    const fields = { title: {}, layout: {} }
    expect(
      layoutProblems({
        key: 'web',
        collections: new Map([
          ['pages', { fields, edition: { family: 'pages', key: '1.x', state: 'deleted' } }],
          ['pages@2', { fields, edition: { family: 'pages', key: '2.x', state: 'ready' } }],
        ]),
        recipes: { landing: LANDING },
        layouts: { pages: { revision: 1, default: 'gone', field: null } },
      }).map((problem) => `${problem.path} ${problem.message}`),
    ).toEqual(['sites.web.layouts.pages.default is "gone", which is no recipe of the site'])
  })
})
