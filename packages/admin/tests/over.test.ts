import { describe, expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { createApi } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  blockTypeSource,
  deleteBlockType,
  readBlockType,
  saveBlockType,
  type StoredBlockType,
} from '../app/lib/block-types.ts'
import { deleteMenu, editableItems, readMenu, saveMenu, type StoredMenu } from '../app/lib/menus.ts'
import { deleteRecipe, readRecipe, saveRecipe, type StoredRecipe } from '../app/lib/recipes.ts'

import { heldOf } from './held.ts'

const CHANGESET = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
const ABOUT = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
const BLOG = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VB'
const STACK = 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VA'

const PROPOSED_MENU: StoredMenu = {
  revision: 3,
  label: { en: 'Main' },
  items: [{ id: ABOUT, depth: 0, label: { en: 'About us' }, link: { path: '/about/' } }],
}

const LIVE_MENU: StoredMenu = {
  revision: 2,
  label: { en: 'Main' },
  items: [
    { id: ABOUT, depth: 0, label: { en: 'About' }, link: { path: '/about/' } },
    { id: BLOG, depth: 0, label: { en: 'Blog' }, link: { path: '/blog/' } },
  ],
}

const PROPOSED_RECIPE: StoredRecipe = {
  revision: 5,
  label: { en: 'Landing' },
  nodes: [{ id: STACK, depth: 0, kind: 'stack', props: { gap: 'lg' } }],
}

const LIVE_RECIPE: StoredRecipe = {
  revision: 4,
  label: { en: 'Landing' },
  nodes: [{ id: STACK, depth: 0, kind: 'stack', props: { gap: 'sm' } }],
}

const PROPOSED_BLOCK: StoredBlockType = {
  revision: 7,
  label: { en: 'Pricing' },
  props: { type: 'object', properties: { price: { type: 'number' } }, additionalProperties: false },
  slots: {},
  allowedIn: { collections: ['posts'], topLevel: true },
}

const LIVE_BLOCK: StoredBlockType = { ...PROPOSED_BLOCK, revision: 6, label: { en: 'Price' } }

interface Listed {
  readonly name: string
  readonly revision: number | null
  readonly liveRevision: number | null
  readonly stale: boolean
}

function world(answers: {
  readonly listed: Readonly<Record<'menus' | 'recipes' | 'blocks', readonly Listed[]>>
  readonly held: Readonly<Record<string, unknown>>
  readonly live: Readonly<Record<string, unknown>>
}) {
  const sent: { url: string; body: Record<string, unknown> }[] = []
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
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const body: Record<string, unknown> = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      )
      sent.push({ url, body })
      const operation = url.slice('/v1/ops/'.length)
      if (operation === 'get_changeset') {
        return Response.json({ outcome: 'ok', ...answers.listed })
      }
      if (operation.startsWith('get_')) {
        const found = ('changeset' in body ? answers.held : answers.live)[operation]
        return Response.json(found === undefined ? { outcome: 'not_found' } : found)
      }
      return Response.json({ outcome: 'recorded' })
    },
    auth,
    here: () => '/admin/settings/site/menus',
  })
  return { api, sent }
}

const NONE = { menus: [], recipes: [], blocks: [] }

describe('a definition the site changed since the ChangeSet did', () => {
  it('opens the menu the ChangeSet proposes over the live revision, and sets and deletes it with the proposal', async () => {
    const { api, sent } = world({
      listed: {
        ...NONE,
        menus: [{ name: 'main', revision: 3, liveRevision: 2, stale: true }],
      },
      held: { get_menu: { outcome: 'ok', menu: PROPOSED_MENU } },
      live: { get_menu: { outcome: 'ok', menu: LIVE_MENU } },
    })

    const { value } = await readMenu(api, 'main', CHANGESET)
    sent.length = 0
    await saveMenu(api, CHANGESET, 'main', heldOf(value), editableItems(PROPOSED_MENU))
    await deleteMenu(api, CHANGESET, 'main', heldOf(value))

    expect(value).toEqual({ ...PROPOSED_MENU, revision: 2, over: { proposed: 3, live: LIVE_MENU } })
    expect(sent.map(({ url, body }) => [url, body['revision'], body['proposal']])).toEqual([
      ['/v1/ops/set_menu', 2, 3],
      ['/v1/ops/delete_menu', 2, 3],
    ])
  })

  it('opens what the site has when the ChangeSet deletes it, to put it back over the live revision', async () => {
    const { api, sent } = world({
      listed: {
        ...NONE,
        menus: [{ name: 'main', revision: null, liveRevision: 2, stale: true }],
      },
      held: {},
      live: { get_menu: { outcome: 'ok', menu: LIVE_MENU } },
    })

    const { value } = await readMenu(api, 'main', CHANGESET)
    sent.length = 0
    await saveMenu(api, CHANGESET, 'main', heldOf(value), editableItems(LIVE_MENU))

    expect(value).toEqual({ ...LIVE_MENU, over: { proposed: 0, live: LIVE_MENU } })
    expect(sent.map(({ body }) => [body['revision'], body['proposal']])).toEqual([[2, 0]])
  })

  it('sets a recipe with the proposal, and deletes it at the revision the ChangeSet holds', async () => {
    const { api, sent } = world({
      listed: {
        ...NONE,
        recipes: [{ name: 'landing', revision: 5, liveRevision: 4, stale: true }],
      },
      held: { get_recipe: { outcome: 'ok', recipe: PROPOSED_RECIPE } },
      live: { get_recipe: { outcome: 'ok', recipe: LIVE_RECIPE } },
    })

    const { value } = await readRecipe(api, 'landing', CHANGESET)
    sent.length = 0
    await saveRecipe(api, CHANGESET, 'landing', heldOf(value), [
      { id: STACK, depth: 0, kind: 'stack', props: { gap: 'lg' } },
    ])
    await deleteRecipe(api, CHANGESET, 'landing', heldOf(value))

    expect(value).toEqual({
      ...PROPOSED_RECIPE,
      revision: 4,
      over: { proposed: 5, live: LIVE_RECIPE },
    })
    expect(sent.map(({ url, body }) => [url, body['revision'], body['proposal']])).toEqual([
      ['/v1/ops/set_recipe', 4, 5],
      ['/v1/ops/delete_recipe', 5, undefined],
    ])
  })

  it('edits the block type the ChangeSet proposes without what the site has, and sets it with the proposal', async () => {
    const { api, sent } = world({
      listed: {
        ...NONE,
        blocks: [{ name: 'pricing', revision: 7, liveRevision: 6, stale: true }],
      },
      held: { get_block_type: { outcome: 'ok', blockType: PROPOSED_BLOCK } },
      live: { get_block_type: { outcome: 'ok', blockType: LIVE_BLOCK } },
    })

    const { value } = await readBlockType(api, 'pricing', CHANGESET)
    sent.length = 0
    const { revision: _revision, ...definition } = PROPOSED_BLOCK
    await saveBlockType(api, CHANGESET, 'pricing', heldOf(value), definition)
    await deleteBlockType(api, CHANGESET, 'pricing', heldOf(value))

    expect(JSON.parse(blockTypeSource(value))).toEqual({
      label: { en: 'Pricing' },
      props: {
        type: 'object',
        properties: { price: { type: 'number' } },
        additionalProperties: false,
      },
      slots: {},
      allowedIn: { collections: ['posts'], topLevel: true },
    })
    expect(sent.map(({ url, body }) => [url, body['revision'], body['proposal']])).toEqual([
      ['/v1/ops/set_block_type', 6, 7],
      ['/v1/ops/delete_block_type', 7, undefined],
    ])
  })

  it('reads nothing live and sends no proposal for a change the site has not overtaken', async () => {
    const { api, sent } = world({
      listed: {
        ...NONE,
        menus: [
          { name: 'main', revision: 3, liveRevision: 2, stale: false },
          { name: 'footer', revision: 1, liveRevision: 0, stale: true },
        ],
        recipes: [{ name: 'main', revision: 5, liveRevision: 4, stale: true }],
      },
      held: { get_menu: { outcome: 'ok', menu: PROPOSED_MENU } },
      live: { get_menu: { outcome: 'ok', menu: LIVE_MENU } },
    })

    const { value } = await readMenu(api, 'main', CHANGESET)
    await saveMenu(api, CHANGESET, 'main', heldOf(value), [])

    expect(value).toEqual(PROPOSED_MENU)
    expect(sent.map(({ url, body }) => [url, body['revision'], body['proposal']])).toEqual([
      ['/v1/ops/get_menu', undefined, undefined],
      ['/v1/ops/get_changeset', undefined, undefined],
      ['/v1/ops/set_menu', 3, undefined],
    ])
  })
})
