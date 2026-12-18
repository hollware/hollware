import { expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { createApi } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  deleteRecipe,
  readRecipe,
  recipeNodes,
  recipeSource,
  saveLayout,
  saveRecipe,
  validRecipeName,
  type StoredRecipe,
} from '../app/lib/recipes.ts'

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
      return Response.json(answer)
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

  await saveRecipe(api, CHANGESET, 'landing', RECIPE, recipeNodes(source) ?? [])
  await saveRecipe(api, CHANGESET, 'new', null, [{ depth: 0, kind: 'spacer' }])
  await deleteRecipe(api, CHANGESET, 'landing', RECIPE)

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

  await saveLayout(api, CHANGESET, 'pages', undefined, { default: 'landing', field: '  ' })
  await saveLayout(
    api,
    CHANGESET,
    'pages',
    { revision: 4, default: 'landing', field: null },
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

it('takes a recipe name as the server does', () => {
  expect(['landing', 'Landing', 'a b', ''].map(validRecipeName)).toEqual([
    true,
    false,
    false,
    false,
  ])
})
