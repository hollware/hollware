import { describe, expect, it } from 'vite-plus/test'

import { ConfigError } from '../../src/config/config-error.ts'
import { storedMenu, type StoredMenuItem } from '../../src/menus/stored.ts'
import { buildMenuTree, type MenuTarget } from '../../src/menus/tree.ts'
import { compileSites } from '../../src/structure/compile.ts'

const BLOG = {
  locales: ['en', 'es'],
  defaultLocale: 'en',
  collections: {
    pages: { schema: { type: 'object' }, routes: { en: '/:slug/', es: '/es/:slug/' } },
  },
}

const ID = {
  docs: 'mni_00000000000000000000000001',
  guide: 'mni_00000000000000000000000002',
  api: 'mni_00000000000000000000000003',
  blog: 'mni_00000000000000000000000004',
  github: 'mni_00000000000000000000000005',
  more: 'mni_00000000000000000000000006',
  hidden: 'mni_00000000000000000000000007',
  deep: 'mni_00000000000000000000000008',
}

const ENTRY = 'ent_00000000000000000000000001'

function item(
  id: string,
  depth: number,
  label: Record<string, string>,
  link: StoredMenuItem['link'],
): StoredMenuItem {
  return { id, depth, label, link }
}

const entryLink = { entry: ENTRY, collection: 'docs' }

const ITEMS: StoredMenuItem[] = [
  item(ID.docs, 0, { en: 'Docs', es: 'Documentación' }, null),
  item(ID.guide, 1, {}, entryLink),
  item(ID.api, 2, { en: 'API' }, { path: '/docs/api/' }),
  item(ID.deep, 3, { en: 'Errors', es: 'Errores' }, { path: '/docs/api/errors/' }),
  item(ID.blog, 0, { en: 'Blog', es: 'Blog' }, { path: '/blog/' }),
  item(ID.github, 0, { en: 'GitHub', es: 'GitHub' }, { url: 'https://github.com/hollware' }),
  item(ID.more, 0, { en: 'More', es: 'Más' }, null),
  item(ID.hidden, 1, { en: 'Only in English' }, { path: '/en-only/' }),
]

const GUIDE: MenuTarget = {
  entry: { id: ENTRY, collection: 'docs', locale: 'es', slugPath: 'guia' },
  path: '/es/docs/guia/',
  title: 'Guía',
}

describe('the menus of a definition', () => {
  it('keeps them on the site as stored, and none when the definition has none', () => {
    const main = { revision: 1, items: [] }
    const config = compileSites({ web: { ...BLOG, menus: { main } }, bare: BLOG })

    expect([config.sites.get('web')?.menus, config.sites.get('bare')?.menus]).toEqual([
      { main },
      {},
    ])
  })

  it('refuses a menu whose name is not a name', () => {
    expect(() => compileSites({ web: { ...BLOG, menus: { Main: { revision: 1 } } } })).toThrow(
      ConfigError,
    )
  })
})

describe('a stored menu', () => {
  const issues = (items: unknown[]) =>
    storedMenu
      .safeParse({ revision: 1, items })
      .error?.issues.map(({ path, message }) => [path.join('.'), message])

  it('takes items one level at most below the item before them', () => {
    expect(issues(ITEMS)).toBeUndefined()
    expect(
      issues([item(ID.docs, 0, { en: 'Docs' }, null), item(ID.api, 2, { en: 'API' }, null)]),
    ).toEqual([
      [
        'items.1.depth',
        'An item is at most one level below the item before it, which is at depth 0.',
      ],
    ])
    expect(issues([item(ID.docs, 1, { en: 'Docs' }, null)])?.[0]?.[0]).toBe('items.0.depth')
  })

  it('refuses an id twice, links that leave the site unsafely and more items than it holds', () => {
    expect(
      issues([item(ID.docs, 0, { en: 'A' }, null), item(ID.docs, 0, { en: 'B' }, null)]),
    ).toEqual([['items.1.id', `The id ${ID.docs} names another item of the menu.`]])
    expect(issues([item(ID.docs, 0, { en: 'A' }, { url: 'javascript:alert(1)' })])).toEqual([
      ['items.0.link.url', 'A URL of a menu starts with http:, https: or mailto:.'],
    ])
    expect(issues([item(ID.docs, 0, { en: 'A' }, { path: '//evil.example/' })])?.length).toBe(1)
    const many = Array.from({ length: 301 }, (_, index) =>
      item(`mni_${String(index).padStart(26, '0')}`, 0, { en: 'A' }, null),
    )
    expect(issues(many)?.map(([path]) => path)).toEqual(['items'])
  })
})

describe('the tree of a menu', () => {
  it('nests the items by depth, with the title of a linked page for a label it lacks', () => {
    expect(buildMenuTree(ITEMS, 'es', new Map([[ID.guide, GUIDE]]))).toEqual([
      {
        id: ID.docs,
        label: 'Documentación',
        href: null,
        external: false,
        children: [
          {
            id: ID.guide,
            label: 'Guía',
            href: '/es/docs/guia/',
            external: false,
            entry: GUIDE.entry,
            children: [],
          },
        ],
      },
      { id: ID.blog, label: 'Blog', href: '/blog/', external: false, children: [] },
      {
        id: ID.github,
        label: 'GitHub',
        href: 'https://github.com/hollware',
        external: true,
        children: [],
      },
    ])
  })

  it('leaves out an item its page cannot serve, with the items below it and an empty heading', () => {
    expect(
      buildMenuTree(ITEMS, 'en', new Map([[ID.guide, null]])).map(({ id, children }) => [
        id,
        children.map((child) => child.id),
      ]),
    ).toEqual([
      [ID.blog, []],
      [ID.github, []],
      [ID.more, [ID.hidden]],
    ])
  })
})
