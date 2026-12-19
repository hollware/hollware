import { describe, expect, it } from 'vite-plus/test'
import { ref, type Ref } from 'vue'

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
  alertOf,
  withStale,
  writable,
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
    ['menus', 'blocks', 'menu'],
    ['recipes', 'menus', 'recipe'],
    ['blocks', 'recipes', 'blockType'],
  ] as const)(
    'reads %s with its staleness, stale only when the ChangeSet lists it so under that kind and name',
    async (kind, other, field) => {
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
      const read = async (name: string, changeset: string | null) => ({
        at: `${name} in ${changeset}`,
        [field]: { revision: 3 },
      })

      const loaded = [
        await withStale(api, CHANGESET, kind, 'stale', read),
        await withStale(api, CHANGESET, kind, 'fresh', read),
        await withStale(api, CHANGESET, kind, 'elsewhere', read),
        await withStale(api, NEW_CHANGESET, kind, 'stale', read),
      ]

      expect([loaded, sent.map(({ body }) => body['id'])]).toEqual([
        [
          { read: { at: `stale in ${CHANGESET}`, [field]: { revision: 3 } }, stale: true },
          { read: { at: `fresh in ${CHANGESET}`, [field]: { revision: 3 } }, stale: false },
          { read: { at: `elsewhere in ${CHANGESET}`, [field]: { revision: 3 } }, stale: false },
          { read: { at: 'stale in null', [field]: { revision: 3 } }, stale: false },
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

  it.each([
    ['menus', 'menu'],
    ['recipes', 'recipe'],
    ['blocks', 'blockType'],
  ] as const)(
    'reads %s again when it answers another revision than the ChangeSet lists, a deletion as none',
    async (kind, field) => {
      const changes = [
        { name: 'main', change: 'changed', revision: 4, liveRevision: 1, stale: false },
        { name: 'gone', change: 'deleted', revision: null, liveRevision: 1, stale: false },
      ]
      const { api, sent } = world({ get_changeset: { outcome: 'ok', [kind]: changes } })
      const answers: Record<string, unknown[]> = {
        main: [{ [field]: { revision: 2 } }, { [field]: { revision: 4 } }],
        gone: [{ outcome: 'not_found' }],
        moving: [{ [field]: { revision: 2 } }],
      }
      const reads: string[] = []
      const read = async (name: string) => {
        reads.push(name)
        return answers[name]?.shift() ?? { [field]: { revision: 3 } }
      }
      const moving = world({
        get_changeset: {
          outcome: 'ok',
          [kind]: [
            { name: 'moving', change: 'changed', revision: 5, liveRevision: 1, stale: false },
          ],
        },
      })

      const loaded = [
        await withStale(api, CHANGESET, kind, 'main', read),
        await withStale(api, CHANGESET, kind, 'gone', read),
        await withStale(moving.api, CHANGESET, kind, 'moving', read),
      ]

      expect([loaded, reads, sent.length + moving.sent.length]).toEqual([
        [
          { read: { [field]: { revision: 4 } }, stale: false },
          { read: { outcome: 'not_found' }, stale: false },
          { read: { [field]: { revision: 3 } }, stale: true },
        ],
        ['main', 'main', 'gone', 'moving', 'moving', 'moving'],
        6,
      ])
    },
  )
})

describe('the writes of a definition page', () => {
  const loaded = (
    data: { stale: boolean } | undefined,
    error: unknown = null,
    asyncStatus = 'idle',
  ): {
    data: Ref<{ stale: boolean } | undefined>
    error: Ref<unknown>
    asyncStatus: Ref<string>
  } => ({ data: ref(data), error: ref(error), asyncStatus: ref(asyncStatus) })

  it('are open only while the ChangeSet is known fresh, read without error and not being read again', () => {
    const failed = new Error('offline')

    expect([
      writable(CHANGESET, loaded({ stale: false })),
      writable(CHANGESET, loaded({ stale: true })),
      writable(CHANGESET, loaded(undefined)),
      writable(CHANGESET, loaded(undefined, null, 'loading')),
      writable(CHANGESET, loaded({ stale: false }, null, 'loading')),
      writable(CHANGESET, loaded({ stale: false }, failed)),
      writable(NEW_CHANGESET, loaded({ stale: false }, null, 'loading')),
    ]).toEqual([true, false, false, false, false, false, true])
  })

  it('show why they are closed: the failed read with a way to try again, or the staleness', () => {
    const retried: string[] = []
    const retry = () => void retried.push('again')

    const failed = alertOf(loaded({ stale: false }, new Error('offline')), en, retry)
    failed?.actions?.[0]?.onClick()

    expect([
      failed?.color,
      failed?.title,
      failed?.actions?.[0]?.label,
      retried,
      alertOf(loaded({ stale: true }), en, retry),
      alertOf(loaded({ stale: false }), en, retry),
      alertOf(loaded(undefined), en, retry),
    ]).toEqual([
      'error',
      'Error: offline',
      'Try again',
      ['again'],
      { color: 'warning', title: en.definition.stale },
      null,
      null,
    ])
  })
})
