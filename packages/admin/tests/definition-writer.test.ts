import { describe, expect, it } from 'vite-plus/test'
import { ref } from 'vue'

import { en } from '../app/i18n/en.ts'
import { createApi } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  blockDefinition,
  blockTypeSource,
  deleteBlockType,
  saveBlockType,
  type StoredBlockType,
} from '../app/lib/block-types.ts'
import { definitionWriter, type Notice } from '../app/lib/definition-writer.ts'
import { createDraft } from '../app/lib/draft.ts'
import {
  deleteMenu,
  menuItems,
  menuRows,
  NEW_CHANGESET,
  saveMenu,
  withStale,
  type StoredMenu,
} from '../app/lib/menus.ts'
import {
  deleteRecipe,
  recipeNodes,
  recipeSource,
  saveRecipe,
  type StoredRecipe,
} from '../app/lib/recipes.ts'

const CHANGESET = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
const ABOUT = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
const STACK = 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VA'

const MENU: StoredMenu = {
  revision: 3,
  label: { en: 'Main' },
  items: [{ id: ABOUT, depth: 0, label: { en: 'About' }, link: { path: '/about/' } }],
}

const RECIPE: StoredRecipe = {
  revision: 4,
  label: { en: 'Landing' },
  nodes: [{ id: STACK, depth: 0, kind: 'stack', props: { gap: 'lg' } }],
}

const PRICING: StoredBlockType = {
  revision: 5,
  label: { en: 'Pricing' },
  props: { type: 'object', properties: {}, additionalProperties: false },
  slots: {},
  allowedIn: { collections: ['posts'], topLevel: true },
}

function world(answers: Readonly<Record<string, unknown>>, status = 200) {
  const sent: { operation: string; body: Record<string, unknown> }[] = []
  const notices: Notice[] = []
  const reads: string[] = []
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
      const operation = url.slice('/v1/ops/'.length)
      sent.push({ operation, body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') })
      return Response.json(answers[operation] ?? { outcome: 'not_found' }, { status })
    },
    auth,
    here: () => '/admin/settings/site/menus',
  })
  const writer = definitionWriter({
    api,
    text: () => en.definition,
    chosen: () => CHANGESET,
    pick: async () => {},
    notify: (notice) => void notices.push(notice),
    busy: ref(false),
  })
  const formOf = <Read, Part>(read: Read, part: (read: Read) => Part) => {
    const form = createDraft({ read: () => read, part, fill: () => {}, values: () => part(read) })
    form.settle()
    return form
  }
  const submit = <Read>(
    read: Read,
    part: (read: Read) => unknown,
    send: Parameters<typeof writer.write<Read, { outcome: string }>>[0]['send'],
  ) =>
    writer.write({
      form: formOf(read, part),
      reads: async () => {
        reads.push('read')
        return true
      },
      revision: () => 0,
      title: 'A definition',
      done: en.definition.saved,
      send,
      refusal: () => null,
      start: () => {},
    })
  return { api, sent, notices, reads, submit }
}

const STALE = {
  set_menu: { outcome: 'conflict', currentRevision: 3 },
  delete_menu: { outcome: 'conflict', currentRevision: 3 },
  set_recipe: { outcome: 'conflict', currentRevision: 4 },
  delete_recipe: { outcome: 'conflict', currentRevision: 4 },
  set_block_type: { outcome: 'conflict', currentRevision: 5 },
  delete_block_type: { outcome: 'conflict', currentRevision: 5 },
}

describe('a menu, recipe or block type the site changed since the ChangeSet did', () => {
  it('is set and deleted at the revision read, and the conflict the server answers is told with a reload', async () => {
    const { api, sent, notices, reads, submit } = world(STALE)

    await submit(MENU, menuRows, (changeset, held) =>
      saveMenu(api, changeset, 'main', held, menuItems(menuRows(MENU))),
    )
    await submit(MENU, menuRows, (changeset, held) => deleteMenu(api, changeset, 'main', held))
    await submit(RECIPE, recipeSource, (changeset, held) =>
      saveRecipe(api, changeset, 'landing', held, recipeNodes(recipeSource(RECIPE)) ?? []),
    )
    await submit(RECIPE, recipeSource, (changeset, held) =>
      deleteRecipe(api, changeset, 'landing', held),
    )
    const definition = blockDefinition(blockTypeSource(PRICING))
    await submit(PRICING, blockTypeSource, (changeset, held) =>
      definition === null
        ? Promise.reject(new Error('no definition'))
        : saveBlockType(api, changeset, 'pricing', held, definition),
    )
    await submit(PRICING, blockTypeSource, (changeset, held) =>
      deleteBlockType(api, changeset, 'pricing', held),
    )

    expect(
      sent.map(({ operation, body }) => [operation, body['revision'], body['proposal']]),
    ).toEqual([
      ['set_menu', 3, undefined],
      ['delete_menu', 3, undefined],
      ['set_recipe', 4, undefined],
      ['delete_recipe', 4, undefined],
      ['set_block_type', 5, undefined],
      ['delete_block_type', 5, undefined],
    ])
    expect(
      notices.map(({ title, description, color, actions }) => [
        title,
        description,
        color,
        actions?.map(({ label }) => label),
      ]),
    ).toEqual(
      [3, 3, 4, 4, 5, 5].map((revision) => [
        'Not saved',
        `It is at revision ${String(revision)} since you read it: load it again, then change it.`,
        'warning',
        ['Load it again'],
      ]),
    )
    expect(reads).toEqual([])
  })

  it('reads again what was saved and offers its ChangeSet once the server records it', async () => {
    const { api, notices, reads, submit } = world({
      set_menu: { outcome: 'recorded', revision: 4 },
    })

    await submit(MENU, menuRows, (changeset, held) => saveMenu(api, changeset, 'main', held, []))

    expect([reads, notices]).toEqual([
      ['read'],
      [
        {
          title: 'Saved to the ChangeSet. It goes live with it.',
          color: 'success',
          actions: [
            { label: 'Open the ChangeSet', to: { path: '/changesets', query: { id: CHANGESET } } },
          ],
        },
      ],
    ])
  })

  it.each([
    ['menus', 'blocks'],
    ['recipes', 'menus'],
    ['blocks', 'recipes'],
  ] as const)(
    'reads %s with its staleness, stale only when the ChangeSet lists it so under that kind and name',
    async (kind, other) => {
      const change = { change: 'changed', revision: 3, liveRevision: 5 }
      const { api, sent } = world({
        get_changeset: {
          outcome: 'ok',
          [kind]: [
            { name: 'stale', ...change, stale: true },
            { name: 'fresh', ...change, stale: false },
          ],
          [other]: [{ name: 'elsewhere', ...change, stale: true }],
        },
      })
      const read = async (name: string, changeset: string | null) => `${name} in ${changeset}`

      const loaded = [
        await withStale(api, CHANGESET, kind, 'stale', read),
        await withStale(api, CHANGESET, kind, 'fresh', read),
        await withStale(api, CHANGESET, kind, 'elsewhere', read),
        await withStale(api, NEW_CHANGESET, kind, 'stale', read),
      ]

      expect([loaded, sent.map(({ body }) => body['id'])]).toEqual([
        [
          { read: `stale in ${CHANGESET}`, stale: true },
          { read: `fresh in ${CHANGESET}`, stale: false },
          { read: `elsewhere in ${CHANGESET}`, stale: false },
          { read: 'stale in null', stale: false },
        ],
        [CHANGESET, CHANGESET, CHANGESET],
      ])
    },
  )

  it('fails to read when the staleness of the ChangeSet cannot be read, so nothing is shown to save', async () => {
    const { api } = world(
      { get_changeset: { code: 'not_found', message: 'No ChangeSet.', fix: 'Pick another.' } },
      404,
    )

    await expect(withStale(api, CHANGESET, 'menus', 'main', async () => 'read')).rejects.toThrow(
      'No ChangeSet.',
    )
  })
})
