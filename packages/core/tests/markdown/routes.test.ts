import { describe, expect, it } from 'vite-plus/test'

import { classifyLink, compileRoutes, matchRoute, slugsTaken } from '../../src/markdown/routes.ts'

const routes = compileRoutes(
  {
    help: { en: '/help/:slug/', es: '/es/ayuda/:slug/' },
    blog: { en: '/blog/:slug/' },
    talks: { en: '/talks/:slug/slides/' },
  },
  { help: 3, talks: 2 },
)

describe('a site path, matched against the fixed routes of a singleton', () => {
  const fixed = compileRoutes({
    pages: { en: '/:slug/', es: '/es/:slug/' },
    welcome: { en: '/', es: '/es/' },
  })

  it('names the one entry of the locale, with no slug, at the root and at a locale prefix', () => {
    expect(matchRoute('/', fixed)).toEqual({
      collection: 'welcome',
      locale: 'en',
      slug: '',
      slugPath: '',
      nested: false,
    })
    expect(matchRoute('/es/', fixed)).toEqual({
      collection: 'welcome',
      locale: 'es',
      slug: '',
      slugPath: '',
      nested: false,
    })
  })

  it('leaves every other path to the routes with :slug', () => {
    expect(matchRoute('/es/pricing/', fixed)?.collection).toBe('pages')
    expect(matchRoute('/about/', fixed)?.slug).toBe('about')
  })

  it('makes a link to the fixed path an internal link to the singleton', () => {
    expect(classifyLink('/es/#top', fixed)).toEqual({
      kind: 'internal',
      target: { collection: 'welcome', locale: 'es', slug: '' },
    })
  })
})

describe('a site path, matched against routes with text around the slug', () => {
  const around = compileRoutes(
    {
      anything: { en: '/notes/:slug/' },
      notes: { en: '/notes/n-:slug.html' },
      tree: { en: '/tree/t-:slug.html' },
      words: { en: '/:slugs/:slug/' },
    },
    { tree: 2 },
  )
  const slugOf = (path: string) => {
    const matched = matchRoute(path, around)
    return matched === undefined ? null : `${matched.collection} ${matched.slugPath}`
  }

  it('names the entry by what is between the text, when no route that takes the whole segment has that slug', () => {
    expect(slugOf('/notes/n-uno.html')).toBe('notes uno')
    expect(slugOf('/notes/uno.html')).toBe('anything uno.html')
    expect(slugOf('/notes/n-lejano')).toBe('anything n-lejano')
    expect(slugOf('/notes/n-.html')).toBe('anything n-.html')
  })

  it('matches a path whatever way its letters are encoded, in the text and in the whole segments', () => {
    const accented = compileRoutes({
      notes: { es: '/año/ñ-:slug.html' },
      home: { es: '/niño/' },
    })

    for (const path of ['/año/ñ-uno.html', '/a%C3%B1o/%C3%B1-uno.html']) {
      expect(matchRoute(path, accented)).toMatchObject({ collection: 'notes', slug: 'uno' })
    }
    expect(matchRoute('/ni%C3%B1o/', accented)?.collection).toBe('home')
  })

  it('leaves a slug that starts as the text does to the route that takes the whole segment', () => {
    const items = compileRoutes({
      pages: { en: '/items/:slug/' },
      gifts: { en: '/items/g:slug/' },
      products: { en: '/items/p:slug/' },
      sales: { en: '/sales/s:slug/' },
    })

    expect(matchRoute('/items/p-one/', items)).toMatchObject({ collection: 'pages', slug: 'p-one' })
    expect(matchRoute('/items/pone/', items)).toMatchObject({ collection: 'pages', slug: 'pone' })
    expect(matchRoute('/items/gone/', items)).toMatchObject({ collection: 'pages', slug: 'gone' })
    expect(matchRoute('/sales/s-one/', items)).toBeUndefined()
    expect(matchRoute(`/items/p${'a'.repeat(199)}/`, items)?.collection).toBe('pages')
    expect(matchRoute(`/items/p${'a'.repeat(200)}/`, items)?.collection).toBe('products')
    expect(matchRoute('/sales/sone/', items)).toMatchObject({ collection: 'sales', slug: 'one' })
  })

  it('takes a longer name that starts with :slug as literal text', () => {
    expect(slugOf('/:slugs/uno/')).toBe('words uno')
    expect(slugOf('/other/uno/')).toBeNull()
  })

  it('takes the text before off the first slug and the text after off the last', () => {
    expect(slugOf('/tree/t-parent/child.html')).toBe('tree parent/child')
    expect(slugOf('/tree/t-/child.html')).toBeNull()
    expect(slugOf('/tree/t-parent/.html')).toBeNull()
  })
})

describe('a site path, matched against routes of nested collections', () => {
  it('tries the routes with the most literal segments before the slug first', () => {
    const site = compileRoutes(
      {
        docs: { en: '/docs/:slug/' },
        'docs@2': { en: '/docs/2.x/:slug/' },
        glossary: { en: '/glossary/:slug/' },
        pages: { en: '/:slug/' },
      },
      { docs: 3, pages: 3 },
    )
    expect(matchRoute('/docs/2.x/a/', site)).toMatchObject({ collection: 'docs@2', slug: 'a' })
    expect(matchRoute('/docs/guide/a/', site)).toMatchObject({ collection: 'docs', slug: 'a' })
    expect(matchRoute('/glossary/edge/', site)).toMatchObject({ collection: 'glossary' })
    expect(matchRoute('/about/team/', site)).toMatchObject({ collection: 'pages', slug: 'team' })
  })

  it('marks a match on another route of a collection as alternate', () => {
    const site = compileRoutes(
      { docs: { en: '/docs/:slug/' }, 'docs@2': { en: '/docs/2.x/:slug/' } },
      { docs: 2 },
      { docs: { en: ['/docs/1.x/:slug/'] } },
    )

    expect(matchRoute('/docs/1.x/a/', site)).toEqual({
      collection: 'docs',
      locale: 'en',
      slug: 'a',
      slugPath: 'a',
      nested: true,
      alternate: true,
    })
    expect(matchRoute('/docs/a/', site)).toEqual({
      collection: 'docs',
      locale: 'en',
      slug: 'a',
      slugPath: 'a',
      nested: true,
    })
    expect(matchRoute('/docs/2.x/a/', site)?.collection).toBe('docs@2')
  })

  it('names the entry by the last slug of a path as deep as the collection allows', () => {
    expect(matchRoute('/help/billing/payments/refunds/', routes)).toEqual({
      collection: 'help',
      locale: 'en',
      slug: 'refunds',
      slugPath: 'billing/payments/refunds',
      nested: true,
    })
    expect(matchRoute('/es/ayuda/facturacion/', routes)).toEqual({
      collection: 'help',
      locale: 'es',
      slug: 'facturacion',
      slugPath: 'facturacion',
      nested: true,
    })
  })

  it('matches nothing deeper than the depth of the collection', () => {
    expect(matchRoute('/help/a/b/c/d/', routes)).toBeUndefined()
  })

  it('keeps a flat collection to one slug', () => {
    expect(matchRoute('/blog/2026/hello/', routes)).toBeUndefined()
    expect(matchRoute('/blog/hello/', routes)?.slug).toBe('hello')
  })

  it('matches the segments of the route after the slugs', () => {
    expect(matchRoute('/talks/edge/caching/slides/', routes)).toEqual({
      collection: 'talks',
      locale: 'en',
      slug: 'caching',
      slugPath: 'edge/caching',
      nested: true,
    })
    expect(matchRoute('/talks/edge/caching/', routes)).toBeUndefined()
  })

  it('refuses an empty slug in the middle of a path', () => {
    expect(matchRoute('/help/billing//refunds/', routes)).toBeUndefined()
  })

  it('makes a flat path an internal link with no path of slugs', () => {
    expect(classifyLink('/blog/hello/', routes)).toEqual({
      kind: 'internal',
      target: { collection: 'blog', locale: 'en', slug: 'hello' },
    })
  })

  it('makes a nested path an internal link to its last slug', () => {
    expect(classifyLink('/help/billing/refunds/#steps', routes)).toEqual({
      kind: 'internal',
      target: { collection: 'help', locale: 'en', slug: 'refunds', slugPath: 'billing/refunds' },
    })
  })
})

describe('a route, read as the path it answers', () => {
  const answers = (route: string, path: string) =>
    matchRoute(path, compileRoutes({ pages: { en: route } }))?.slug

  it('takes :slug only where it is written as such, whatever the rest decodes to', () => {
    expect(answers('/%3Aslug/:slug/', '/:slug/one/')).toBe('one')
    expect(answers('/:slug%61/', '/onea/')).toBe('one')
    expect(answers('/%61/:slug/', '/a/one/')).toBe('one')
  })

  it('leaves out the query and the fragment, and answers nothing when only they hold :slug', () => {
    expect(answers('/query/:slug.html?view=all', '/query/one.html')).toBe('one')
    expect(answers('/query/:slug/#top', '/query/one/')).toBe('one')
    expect(compileRoutes({ pages: { en: '/query/?page=:slug' } })).toEqual([])
  })
})

describe('the pages of a route whose paths another takes', () => {
  const taken = (route: string, other: string, depths: Record<string, number> = {}) => {
    const [mine] = compileRoutes({ mine: { en: route } }, depths)
    const [theirs] = compileRoutes({ theirs: { en: other } }, depths)
    if (mine === undefined || theirs === undefined) throw new Error('no route')
    return slugsTaken(mine, theirs)
  }

  it.each([
    ['/docs/:slug/', '/docs/secret/:slug/', { mine: 2 }, 'secret'],
    ['/docs/:slug/', '/docs/a/b/:slug/', { mine: 3 }, 'a/b'],
    ['/docs/:slug/', '/docs/secret/', {}, 'secret'],
    ['/docs/:slug/edit/', '/docs/secret/edit/', {}, 'secret'],
    ['/docs/:slug/edit/show/', '/docs/intro/edit/:slug/', {}, 'intro'],
    ['/docs/:slug/tips/', '/docs/a/b/tips/', { mine: 3 }, 'a/b'],
    ['/items/p:slug/', '/items/:slug/', {}, ''],
    ['/items/p:slug/', '/items/pone/', {}, ''],
    ['/:slug/', '/:slug/intro/', { mine: 2 }, ''],
  ])('%s meets %s', (route, other, depths, slugs) => {
    expect(taken(route, other, depths)).toBe(slugs)
  })

  it.each([
    ['/docs/:slug/', '/docs/secret/:slug/', {}],
    ['/docs/secret/:slug/', '/docs/:slug/', { theirs: 2 }],
    ['/docs/:slug/', '/blog/:slug/', { mine: 2, theirs: 2 }],
    ['/docs/:slug/', '/docs/No.Page/', {}],
    ['/docs/:slug/a/b/', '/docs/:slug/', {}],
    ['/', '/:slug/', {}],
    ['/docs/secret/', '/docs/:slug/', {}],
  ])('%s never meets %s', (route, other, depths) => {
    expect(taken(route, other, depths)).toBeNull()
  })
})
