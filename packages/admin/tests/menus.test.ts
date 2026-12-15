import { expect, it } from 'vite-plus/test'

import { createApi, type Output } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import { deleteMenu, editableItems, readMenu, saveMenu } from '../app/lib/menus.ts'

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
    fetch: async (input, init) => {
      sent.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null'),
      })
      return Response.json(answer)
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

  const answer = await saveMenu(api, CHANGESET, 'main', MENU, editableItems(MENU))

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

  await saveMenu(api, CHANGESET, 'footer', null, [])
  await deleteMenu(api, CHANGESET, 'main', MENU)

  expect(sent).toEqual([
    {
      url: '/v1/ops/set_menu',
      body: { changeset: CHANGESET, name: 'footer', revision: 0, items: [] },
    },
    { url: '/v1/ops/delete_menu', body: { changeset: CHANGESET, name: 'main', revision: 3 } },
  ])
})
