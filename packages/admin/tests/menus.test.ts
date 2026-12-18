import { describe, expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { createApi, type Output } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  addRow,
  deleteMenu,
  editableItems,
  indentRow,
  labelMissing,
  linkKind,
  menuItems,
  menuRows,
  moveRowDown,
  moveRowUp,
  NEW_CHANGESET,
  outdentRow,
  readMenu,
  removeRow,
  saveMenu,
  saveToChangeset,
  menuNames,
  validMenuName,
  type MenuRow,
} from '../app/lib/menus.ts'

import { heldOf } from './held.ts'

const CHANGESET = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
const ENTRY = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW'
const ABOUT = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
const DOCS = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VB'

const MENU: NonNullable<Output<'get_menu'>['menu']> = {
  revision: 3,
  label: { en: 'Main' },
  items: [
    { id: ABOUT, depth: 0, label: { en: 'About' }, link: { path: '/about/' } },
    {
      id: DOCS,
      depth: 1,
      label: {},
      link: { entry: ENTRY, collection: 'docs', contentVersion: '2.x' },
    },
  ],
}

function world(answer: unknown) {
  const sent: { url: string; body: unknown }[] = []
  const auth: Auth = {
    signIn: async () => {},
    switchSite: async () => {},
    complete: async () => '/',
    token: async () => 'access-1',
    forget: () => {},
    signOut: async () => {},
  }
  const api = createApi({
    text: () => en.api,
    fetch: async (input, init) => {
      sent.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null'),
      })
      return Response.json(typeof answer === 'function' ? answer(sent.at(-1)?.url) : answer)
    },
    auth,
    here: () => '/admin/settings/site/menus',
  })
  return { api, sent }
}

it('reads a menu as the site has it, or as a ChangeSet has it', async () => {
  const { api, sent } = world({ outcome: 'not_found' })

  await readMenu(api, 'main', null)
  await readMenu(api, 'main', CHANGESET)

  expect(sent).toEqual([
    { url: '/v1/ops/get_menu', body: { name: 'main' } },
    { url: '/v1/ops/get_menu', body: { name: 'main', changeset: CHANGESET } },
  ])
})

it('sends the items it read back without the collection the server fills, at the revision it read', async () => {
  const { api, sent } = world({ outcome: 'recorded', revision: 4 })

  const answer = await saveMenu(api, CHANGESET, 'main', heldOf(MENU), editableItems(MENU))

  expect(answer).toEqual({ outcome: 'recorded', revision: 4 })
  expect(sent).toEqual([
    {
      url: '/v1/ops/set_menu',
      body: {
        changeset: CHANGESET,
        name: 'main',
        revision: 3,
        label: { en: 'Main' },
        items: [
          { id: ABOUT, depth: 0, label: { en: 'About' }, link: { path: '/about/' } },
          { id: DOCS, depth: 1, label: {}, link: { entry: ENTRY, contentVersion: '2.x' } },
        ],
      },
    },
  ])
})

it('makes a new menu at revision 0, and deletes one at the revision it read', async () => {
  const { api, sent } = world({ outcome: 'recorded' })

  await saveMenu(api, CHANGESET, 'footer', heldOf(null), [])
  await deleteMenu(api, CHANGESET, 'main', heldOf(MENU))

  expect(sent).toEqual([
    {
      url: '/v1/ops/set_menu',
      body: { changeset: CHANGESET, name: 'footer', revision: 0, items: [] },
    },
    { url: '/v1/ops/delete_menu', body: { changeset: CHANGESET, name: 'main', revision: 3 } },
  ])
})

const row = (key: string, depth: number): MenuRow => ({
  key,
  depth,
  label: { en: key },
  link: null,
})
const shape = (rows: readonly MenuRow[] | null) =>
  rows === null ? null : rows.map(({ key, depth }) => `${'  '.repeat(depth)}${key}`)

const TREE = [
  row('docs', 0),
  row('guides', 1),
  row('install', 2),
  row('deploy', 2),
  row('api', 1),
  row('blog', 0),
]

describe('the items of a menu, edited as a list', () => {
  it('removes an item with the items below it, and keeps its siblings', () => {
    expect(shape(removeRow(TREE, 1))).toEqual(['docs', '  api', 'blog'])
    expect(shape(removeRow(TREE, 0))).toEqual(['blog'])
  })

  it('outdents an item with its children one level, after the siblings that followed it', () => {
    expect(shape(outdentRow(TREE, 1))).toEqual([
      'docs',
      '  api',
      'guides',
      '  install',
      '  deploy',
      'blog',
    ])
    expect(shape(outdentRow(TREE, 2))).toEqual([
      'docs',
      '  guides',
      '    deploy',
      '  install',
      '  api',
      'blog',
    ])
    expect(outdentRow(TREE, 0)).toBeNull()
  })

  it('indents an item with its children under the item before it, and no deeper than three levels', () => {
    expect(shape(indentRow(TREE, 4))).toEqual([
      'docs',
      '  guides',
      '    install',
      '    deploy',
      '    api',
      'blog',
    ])
    expect(shape(indentRow(TREE, 5))).toEqual([
      'docs',
      '  guides',
      '    install',
      '    deploy',
      '  api',
      '  blog',
    ])
    expect(indentRow(TREE, 0)).toBeNull()
    expect(indentRow(TREE, 2)).toBeNull()
    expect(indentRow([row('a', 0), row('b', 1), row('c', 2), row('d', 3), row('e', 3)], 4)).toBe(
      null,
    )
    expect(indentRow([row('a', 0), row('b', 0), row('c', 1), row('d', 2), row('e', 3)], 1)).toBe(
      null,
    )
  })

  it('moves an item with its children past the sibling before or after it, never out of its parent', () => {
    expect(shape(moveRowUp(TREE, 4))).toEqual([
      'docs',
      '  api',
      '  guides',
      '    install',
      '    deploy',
      'blog',
    ])
    expect(shape(moveRowDown(TREE, 0))).toEqual([
      'blog',
      'docs',
      '  guides',
      '    install',
      '    deploy',
      '  api',
    ])
    expect(moveRowUp(TREE, 2)).toBeNull()
    expect(moveRowDown(TREE, 3)).toBeNull()
    expect(moveRowDown(TREE, 4)).toBeNull()
  })

  it('adds an item at the end, at the top level', () => {
    expect(addRow([row('docs', 0), row('api', 1)], 'new-1')).toEqual([
      row('docs', 0),
      row('api', 1),
      { key: 'new-1', depth: 0, label: {}, link: null },
    ])
  })

  it('marks an item with no label in the default locale, but an entry, which takes its title', () => {
    const heading: MenuRow = { key: 'a', depth: 0, label: { es: 'Guías', en: ' ' }, link: null }
    const entry: MenuRow = { key: 'b', depth: 0, label: {}, link: { entry: ENTRY } }
    expect([labelMissing(heading, 'en'), labelMissing(heading, 'es')]).toEqual([true, false])
    expect(labelMissing(entry, 'en')).toBe(false)
    expect(
      [null, { entry: ENTRY }, { path: '/about/' }, { url: 'https://example.com' }].map(linkKind),
    ).toEqual(['none', 'entry', 'path', 'url'])
  })

  it('keeps the id of every item it read, sends none for a new one, and drops an empty label', () => {
    const rows = addRow(menuRows(MENU), 'new-1')
    expect(
      menuItems([...rows.slice(0, 2), { ...rows[2]!, label: { en: 'Blog', es: '' } }]),
    ).toEqual([
      { id: ABOUT, depth: 0, label: { en: 'About' }, link: { path: '/about/' } },
      { id: DOCS, depth: 1, label: {}, link: { entry: ENTRY, contentVersion: '2.x' } },
      { depth: 0, label: { en: 'Blog' }, link: null },
    ])
    expect(menuRows(null)).toEqual([])
  })
})

describe('saving a menu to a ChangeSet', () => {
  it('opens a ChangeSet with the title given, then sets the menu in it', async () => {
    const { api, sent } = world({
      outcome: 'opened',
      changeset: { id: CHANGESET },
    })

    const saved = await saveToChangeset(api, NEW_CHANGESET, 'Menu main', (changeset) =>
      saveMenu(api, changeset, 'main', heldOf(null), []),
    )

    expect(saved?.changeset).toBe(CHANGESET)
    expect(sent).toEqual([
      { url: '/v1/ops/create_changeset', body: { title: 'Menu main' } },
      {
        url: '/v1/ops/set_menu',
        body: { changeset: CHANGESET, name: 'main', revision: 0, items: [] },
      },
    ])
  })

  it('sets the menu in the open ChangeSet chosen, opening none', async () => {
    const { api, sent } = world({ outcome: 'recorded', revision: 4 })

    const saved = await saveToChangeset(api, CHANGESET, 'Menu main', (changeset) =>
      deleteMenu(api, changeset, 'main', heldOf(MENU)),
    )

    expect(saved).toEqual({ changeset: CHANGESET, answer: { outcome: 'recorded', revision: 4 } })
    expect(sent.map((one) => one.url)).toEqual(['/v1/ops/delete_menu'])
  })
})

describe('a menu, recipe or block type the site changed since the ChangeSet did', () => {
  const listed = (stale: boolean) => (url: string) =>
    url === '/v1/ops/get_changeset'
      ? {
          outcome: 'ok',
          menus: [
            { name: 'main', change: 'changed', revision: 3, liveRevision: 2, stale },
            { name: 'footer', change: 'changed', revision: 1, liveRevision: 2, stale: true },
          ],
          recipes: [{ name: 'main', change: 'changed', revision: 3, liveRevision: 2, stale: true }],
        }
      : { outcome: 'recorded', revision: 4 }

  it('is neither set nor deleted in that ChangeSet', async () => {
    const { api, sent } = world(listed(true))

    const answers = [
      await saveToChangeset(
        api,
        CHANGESET,
        'Menu main',
        (changeset) => saveMenu(api, changeset, 'main', heldOf(MENU), []),
        { kind: 'menus', name: 'main' },
      ),
      await saveToChangeset(
        api,
        CHANGESET,
        'Menu main',
        (changeset) => deleteMenu(api, changeset, 'main', heldOf(MENU)),
        { kind: 'menus', name: 'main' },
      ),
    ]

    expect(answers).toEqual([null, null])
    expect(sent).toEqual([
      { url: '/v1/ops/get_changeset', body: { id: CHANGESET, limit: 1 } },
      { url: '/v1/ops/get_changeset', body: { id: CHANGESET, limit: 1 } },
    ])
  })

  it('is set when another menu went stale, and refused when the recipe of its name did', async () => {
    const { api, sent } = world(listed(false))

    const saved = await saveToChangeset(
      api,
      CHANGESET,
      'Menu main',
      (changeset) => deleteMenu(api, changeset, 'main', heldOf(MENU)),
      { kind: 'menus', name: 'main' },
    )

    const recipe = await saveToChangeset(
      api,
      CHANGESET,
      'Recipe main',
      (changeset) => deleteMenu(api, changeset, 'main', heldOf(MENU)),
      { kind: 'recipes', name: 'main' },
    )

    expect([saved, recipe]).toEqual([
      { changeset: CHANGESET, answer: { outcome: 'recorded', revision: 4 } },
      null,
    ])
    expect(sent.map((one) => one.url)).toEqual([
      '/v1/ops/get_changeset',
      '/v1/ops/delete_menu',
      '/v1/ops/get_changeset',
    ])
  })

  it('asks nothing of a new ChangeSet, which holds no change yet', async () => {
    const { api, sent } = world((url: string) =>
      url === '/v1/ops/create_changeset'
        ? { outcome: 'opened', changeset: { id: CHANGESET } }
        : { outcome: 'recorded', revision: 1 },
    )

    await saveToChangeset(
      api,
      NEW_CHANGESET,
      'Menu main',
      (changeset) => saveMenu(api, changeset, 'main', heldOf(null), []),
      { kind: 'menus', name: 'main' },
    )

    expect(sent.map((one) => one.url)).toEqual(['/v1/ops/create_changeset', '/v1/ops/set_menu'])
  })
})

describe('the menu the page edits', () => {
  it('names a new menu as the site names one, lowercase letters, digits and hyphens', () => {
    expect(['main', 'footer-2', 'Main', '2nd', 'main menu', ''].map(validMenuName)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ])
  })

  it('offers the menus of the site, and the one a ChangeSet creates', () => {
    expect(menuNames(['main', 'footer'], 'docs')).toEqual(['main', 'footer', 'docs'])
    expect(menuNames(['main', 'footer'], 'main')).toEqual(['main', 'footer'])
    expect(menuNames([], null)).toEqual([])
  })
})
