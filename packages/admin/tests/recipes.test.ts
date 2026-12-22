import { expect, it } from 'vite-plus/test'

import { es } from '../app/i18n/es.ts'
import { en } from '../app/i18n/en.ts'
import { createApi } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  deleteRecipe,
  layoutChoice,
  layoutRead,
  readLayouts,
  readRecipe,
  recipeNodes,
  recipeSource,
  saveLayout,
  saveRecipe,
  validRecipeName,
  type CollectionLayout,
  type StoredRecipe,
} from '../app/lib/recipes.ts'

import { heldOf } from './held.ts'

const CHANGESET = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
const STACK = 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
const TITLE = 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VB'

const RECIPE: StoredRecipe = {
  revision: 2,
  label: { en: 'Landing' },
  nodes: [
    { id: STACK, depth: 0, kind: 'stack', props: { gap: 'lg' } },
    { id: TITLE, depth: 1, kind: 'heading', props: {}, bind: { field: 'title' } },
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
      return Response.json(typeof answer === 'function' ? answer(sent.at(-1)?.body) : answer)
    },
    auth,
    here: () => '/admin/settings/site/recipes',
  })
  return { api, sent }
}

it('reads a recipe as the site has it, or as a ChangeSet has it', async () => {
  const { api, sent } = world({ outcome: 'not_found' })

  await readRecipe(api, 'landing', null)
  await readRecipe(api, 'landing', CHANGESET)

  expect(sent).toEqual([
    { url: '/v1/ops/get_recipe', body: { name: 'landing' } },
    { url: '/v1/ops/get_recipe', body: { name: 'landing', changeset: CHANGESET } },
  ])
})

it('edits the nodes as JSON, without empty props, and sends them back at the revision it read', async () => {
  const { api, sent } = world({ outcome: 'recorded', revision: 3 })
  const source = recipeSource(RECIPE)

  expect(JSON.parse(source)).toEqual([
    { id: STACK, depth: 0, kind: 'stack', props: { gap: 'lg' } },
    { id: TITLE, depth: 1, kind: 'heading', bind: { field: 'title' } },
  ])
  expect(recipeSource(null)).toBe('[]')
  expect([recipeNodes('[]'), recipeNodes('{"depth":0}'), recipeNodes('[{')]).toEqual([
    null,
    null,
    null,
  ])

  await saveRecipe(api, CHANGESET, 'landing', heldOf(RECIPE), recipeNodes(source) ?? [])
  await saveRecipe(api, CHANGESET, 'new', heldOf(null), [{ depth: 0, kind: 'spacer' }])
  await deleteRecipe(api, CHANGESET, 'landing', heldOf(RECIPE))

  expect(sent).toEqual([
    {
      url: '/v1/ops/set_recipe',
      body: {
        changeset: CHANGESET,
        name: 'landing',
        revision: 2,
        label: { en: 'Landing' },
        nodes: [
          { id: STACK, depth: 0, kind: 'stack', props: { gap: 'lg' } },
          { id: TITLE, depth: 1, kind: 'heading', bind: { field: 'title' } },
        ],
      },
    },
    {
      url: '/v1/ops/set_recipe',
      body: {
        changeset: CHANGESET,
        name: 'new',
        revision: 0,
        nodes: [{ depth: 0, kind: 'spacer' }],
      },
    },
    {
      url: '/v1/ops/delete_recipe',
      body: { changeset: CHANGESET, name: 'landing', revision: 2 },
    },
  ])
})

it('sets the layout of a collection at the revision it read, an empty field as none', async () => {
  const { api, sent } = world({ outcome: 'recorded', revision: 1 })

  await saveLayout(api, CHANGESET, 'pages', heldOf(null), { default: 'landing', field: '  ' })
  await saveLayout(
    api,
    CHANGESET,
    'pages',
    heldOf({ revision: 4, default: 'landing', field: null }),
    { default: null, field: ' layout ' },
  )

  expect(sent).toEqual([
    {
      url: '/v1/ops/set_layout',
      body: {
        changeset: CHANGESET,
        collection: 'pages',
        revision: 0,
        default: 'landing',
        field: null,
      },
    },
    {
      url: '/v1/ops/set_layout',
      body: {
        changeset: CHANGESET,
        collection: 'pages',
        revision: 4,
        default: null,
        field: 'layout',
      },
    },
  ])
})

const HASH = 'a'.repeat(64)
const HELD = {
  outcome: 'ok',
  hash: HASH,
  changeset: { status: 'open', generation: 3 },
  layouts: [
    { name: 'pages', stale: false },
    { name: 'blog', stale: false },
  ],
}
const isLayout = (body: unknown) => Object.hasOwn(Object(body), 'definition')
const isPages = (body: unknown) => JSON.stringify(body).includes('"pages"')

it('reads each layout a ChangeSet holds, at the hash the ChangeSet had, a deleted one as none', async () => {
  const { api, sent } = world((body: unknown) =>
    isLayout(body)
      ? {
          ...HELD,
          definition: {
            value: isPages(body) ? { revision: 4, default: 'landing', field: 'layout' } : null,
          },
        }
      : HELD,
  )

  expect(await readLayouts(api, CHANGESET, en)).toEqual({
    pages: { revision: 4, default: 'landing', field: 'layout' },
    blog: null,
  })
  expect(sent.map((one) => one.body)).toEqual([
    { id: CHANGESET },
    ...['pages', 'blog'].map((name) => ({
      id: CHANGESET,
      definition: { kind: 'layouts', name, generation: 3, hash: HASH },
    })),
  ])
})

it.each([
  {
    becomes: { revision: 2, default: 'landing', field: 'layout' },
    was: { revision: 3, default: 'plain', field: null },
    read: {
      revision: 3,
      default: 'landing',
      field: 'layout',
      over: { default: 'plain', field: '' },
      proposed: 2,
    },
  },
  {
    becomes: null,
    was: { revision: 5, default: null, field: 'kind' },
    read: {
      revision: 5,
      default: null,
      field: null,
      over: { default: null, field: 'kind' },
      proposed: 0,
    },
  },
  {
    becomes: { revision: 2, default: 'landing', field: null },
    was: null,
    read: {
      revision: 0,
      default: 'landing',
      field: null,
      over: { default: null, field: '' },
      proposed: 2,
    },
  },
])(
  'reads a layout the site moved past at the live revision $read.revision, with what is live',
  async ({ becomes, was, read }) => {
    const stale = { ...HELD, layouts: [{ name: 'pages', stale: true }] }
    const { api } = world((body: unknown) =>
      isLayout(body) ? { ...stale, definition: { value: becomes, was } } : stale,
    )

    const { pages = null } = await readLayouts(api, CHANGESET, en)

    expect(pages).toEqual(read)
    expect(layoutChoice(pages).over).toEqual(read.over)
  },
)

it('sets a layout the site moved past at the live revision, naming the proposal it read', async () => {
  const { api, sent } = world({ outcome: 'recorded', revision: 5 })
  const read = { revision: 3, default: 'landing', field: null, proposed: 2 }

  await saveLayout(api, CHANGESET, 'pages', heldOf(read), { default: 'landing', field: '' })

  expect(sent).toEqual([
    {
      url: '/v1/ops/set_layout',
      body: {
        changeset: CHANGESET,
        collection: 'pages',
        revision: 3,
        proposal: 2,
        default: 'landing',
        field: null,
      },
    },
  ])
})

it('reads no layout of a ChangeSet that was not found', async () => {
  const { api } = world({ outcome: 'not_found' })

  await expect(readLayouts(api, CHANGESET, en)).rejects.toThrow(
    'There is no such ChangeSet in this site.',
  )
})

it.each(['abandoned', 'activated'])(
  'reads no layout of a ChangeSet that is %s, so none is saved to it',
  async (status) => {
    const { api, sent } = world({ ...HELD, changeset: { status, generation: 3 } })

    await expect(readLayouts(api, CHANGESET, en)).rejects.toThrow('It was no longer open.')
    expect(sent.map((one) => one.body)).toEqual([{ id: CHANGESET }])
  },
)

it('rejects a layout when the ChangeSet closed after its summary', async () => {
  const { api } = world((body: unknown) =>
    isLayout(body) ? { ...HELD, changeset: { status: 'abandoned', generation: 3 } } : HELD,
  )
  await expect(readLayouts(api, CHANGESET, es)).rejects.toThrow('Ya no estaba abierto.')
})

it('reads no layout of a ChangeSet that changed between the two reads', async () => {
  const { api } = world((body: unknown) => (isLayout(body) ? { outcome: 'conflict' } : HELD))

  await expect(readLayouts(api, CHANGESET, en)).rejects.toThrow(
    'It changed meanwhile: read it again.',
  )
})

it('shows a collection with no layout as no recipe and no field', () => {
  expect([null, { revision: 1, default: 'landing', field: 'layout' }].map(layoutChoice)).toEqual([
    { default: null, field: '' },
    { default: 'landing', field: 'layout' },
  ])
})

it('takes a recipe name as the server does', () => {
  expect(['landing', 'Landing', 'a b', ''].map(validRecipeName)).toEqual([
    true,
    false,
    false,
    false,
  ])
})

it('saves a layout only once it holds what the site or the ChangeSet has, and says why not', () => {
  const ours: CollectionLayout = { revision: 5, default: 'stack', field: 'recipe' }
  const live: Record<string, CollectionLayout> = {
    blog: { revision: 3, default: 'landing', field: null },
  }
  const reading = { querying: true, failed: false, held: undefined }
  const failed = { querying: false, failed: true, held: { blog: ours } }
  const retried = { querying: true, failed: true, held: { blog: ours } }
  const none: Record<string, CollectionLayout | null> = { docs: null }
  const held = { querying: false, failed: false, held: none }
  const proposed = { querying: false, failed: false, held: { blog: ours, docs: null } }

  expect([
    layoutRead('blog', null, null),
    layoutRead('blog', live, null),
    layoutRead('docs', live, null),
    layoutRead('blog', live, reading),
    layoutRead('blog', live, failed),
    layoutRead('blog', live, retried),
    layoutRead('blog', live, { querying: false, failed: false, held: undefined }),
    layoutRead('blog', live, held),
    layoutRead('blog', live, proposed),
    layoutRead('docs', live, proposed),
  ]).toEqual([
    { state: 'reading' },
    { state: 'held', layout: live['blog'] },
    { state: 'held', layout: null },
    { state: 'reading' },
    { state: 'unread' },
    { state: 'reading' },
    { state: 'reading' },
    { state: 'held', layout: live['blog'] },
    { state: 'held', layout: ours },
    { state: 'held', layout: null },
  ])
})
