import { describe, expect, it } from 'vite-plus/test'

import {
  factOf,
  faqOf,
  markdownPathOf,
  markdownTarget,
  ownsHead,
  pathOf,
  withFacts,
} from '../app/utils/pages.ts'

describe('the path of a page', () => {
  it('puts the home at the root, a page at its slug and an entry under its collection', () => {
    expect(pathOf('home', 'home', 'en')).toBe('/')
    expect(pathOf('home', 'whatever', 'es')).toBe('/es/')
    expect(pathOf('pages', 'home', 'en')).toBe('/home/')
    expect(pathOf('pages', 'install', 'es')).toBe('/es/install/')
    expect(pathOf('glossary', 'content-contracts', 'en')).toBe('/glossary/content-contracts/')
    expect(pathOf('pages', 'compare', 'es')).toBe('/es/compare/')
    expect(markdownPathOf('home', 'home', 'es')).toBe('/es/index.md')
    expect(markdownPathOf('glossary', 'content-contracts', 'en')).toBe(
      '/glossary/content-contracts.md',
    )
    expect(markdownPathOf('pages', 'features', 'en')).toBe('/features.md')
  })

  it('reads the entry a .md path names, and leaves every other path alone', () => {
    expect(markdownTarget('/es/glossary/content-contracts.md')).toEqual({
      collection: 'glossary',
      slug: 'content-contracts',
      locale: 'es',
    })
    expect(markdownTarget('/docs/deploy.md')).toEqual({
      collection: 'docs',
      slug: 'deploy',
      locale: 'en',
    })
    expect(markdownTarget('/install.md')).toEqual({
      collection: 'pages',
      slug: 'install',
      locale: 'en',
    })
    expect(markdownTarget('/es/index.md')).toEqual({
      collection: 'home',
      slug: '',
      locale: 'es',
    })
    for (const path of ['/llms.md', '/docs/deploy/', '/reference/events.md', '/a/b.md']) {
      expect(markdownTarget(path)).toBeNull()
    }
  })

  it('knows the pages that write their own head', () => {
    for (const path of [
      '/',
      '/es',
      '/es/',
      '/features/',
      '/es/compare/',
      '/glossary/',
      '/es/glossary/content-contracts/',
      '/install/',
      '/es/media-kit/',
      '/docs/deploy/',
      '/es/docs/deploy',
      '/docs/1.x/deploy/',
      '/es/docs/2.x/deploy/',
    ]) {
      expect(ownsHead(path), path).toBe(true)
    }
    for (const path of [
      '/docs/',
      '/es/docs/',
      '/docs/a/b/',
      '/docs/1.x/',
      '/reference/events/',
      '/featuresx/',
      '/home/',
      '/compare/wordpress/',
    ]) {
      expect(ownsHead(path), path).toBe(false)
    }
  })
})

describe('the facts of Hollware in the copy', () => {
  it('puts a known fact in place and leaves an unknown one as it was written', () => {
    expect(
      withFacts('MIT is :fact{name="license"}, :fact{name="nope"} :fact{name="constructor"}.'),
    ).toBe('MIT is MIT, :fact{name="nope"} :fact{name="constructor"}.')
    expect(factOf('license')).toBe('MIT')
    expect(factOf('toString')).toBe('')
    expect(Number(factOf('tools'))).toBeGreaterThan(30)
  })
})

describe('the questions of a page', () => {
  it('reads each h3 of a faq as a question and the paragraphs after it as its answer', () => {
    const document = {
      nodes: [
        ['p', {}, 'Before.'],
        [
          'faq',
          {},
          [
            'template',
            { name: 'default' },
            ['h3', { id: 'a' }, 'Is it ', ['code', {}, 'MIT'], '?'],
            ['p', {}, 'Yes.'],
            ['p', {}, 'All of it.'],
            ['h3', { id: 'b' }, 'Empty?'],
            ['h3', { id: 'c' }, 'Where?'],
            ['p', {}, 'In  your\naccount.'],
          ],
        ],
      ],
    }
    expect(faqOf(document)).toEqual([
      { question: 'Is it MIT?', answer: 'Yes. All of it.' },
      { question: 'Where?', answer: 'In your account.' },
    ])
    expect(faqOf({ nodes: [['p', {}, 'No faq']] })).toEqual([])
    expect(faqOf(null)).toEqual([])
  })
})
