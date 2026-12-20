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
  permitted,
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
      const answer = answers[operation]
      return Response.json(
        (Array.isArray(answer) ? answer.shift() : answer) ?? { outcome: 'not_found' },
        { status },
      )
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
    'reads %s between two reads of its ChangeSet, stale only when it lists it so under that kind and name',
    async (kind, other) => {
      const change = { change: 'changed', revision: 3, liveRevision: 5 }
      const { api, sent } = world({
        get_changeset: {
          outcome: 'ok',
          changeset: { status: 'open', generation: 7 },
          [kind]: [
            { name: 'stale', ...change, stale: true },
            { name: 'fresh', ...change, stale: false },
          ],
          [other]: [{ name: 'elsewhere', ...change, stale: true }],
        },
      })
      const read = async (name: string, changeset: string | null) => {
        sent.push({ operation: 'read', body: { id: changeset } })
        return `${name} in ${changeset}`
      }

      const loaded = [
        await withStale(api, CHANGESET, kind, 'stale', read, en),
        await withStale(api, CHANGESET, kind, 'fresh', read, en),
        await withStale(api, CHANGESET, kind, 'elsewhere', read, en),
        await withStale(api, NEW_CHANGESET, kind, 'stale', read, en),
      ]

      expect([
        loaded,
        sent.map(({ operation, body }) => `${operation} ${String(body['id'])}`),
      ]).toEqual([
        [
          { read: `stale in ${CHANGESET}`, stale: true },
          { read: `fresh in ${CHANGESET}`, stale: false },
          { read: `elsewhere in ${CHANGESET}`, stale: false },
          { read: 'stale in null', stale: false },
        ],
        [
          ...Array.from({ length: 3 }, () => [
            `get_changeset ${CHANGESET}`,
            `read ${CHANGESET}`,
            `get_changeset ${CHANGESET}`,
          ]).flat(),
          'read null',
        ],
      ])
    },
  )

  it('fails to read when the ChangeSet cannot be read, or is no longer open', async () => {
    const missing = world(
      { get_changeset: { code: 'not_found', message: 'No ChangeSet.', fix: 'Pick another.' } },
      404,
    )
    const at = (status: string) => ({
      outcome: 'ok',
      changeset: { status, generation: 7 },
      base: { releaseId: null, activationSeq: 4 },
      menus: [],
    })
    const closed = world({ get_changeset: [at('open'), at('abandoned')] })
    const read = async () => {
      closed.sent.push({ operation: 'read', body: {} })
      return 'read'
    }

    await expect(withStale(missing.api, CHANGESET, 'menus', 'main', read, en)).rejects.toThrow(
      'No ChangeSet.',
    )
    await expect(withStale(closed.api, CHANGESET, 'menus', 'main', read, en)).rejects.toThrow(
      'It was no longer open',
    )
    expect(closed.sent.map(({ operation }) => operation)).toEqual([
      'get_changeset',
      'read',
      'get_changeset',
    ])
  })

  it('reads again while another write moves the ChangeSet or the site moves what it publishes, then fails', async () => {
    const at = (generation: number, activationSeq: number, menus: readonly unknown[] = []) => ({
      outcome: 'ok',
      changeset: { status: 'open', generation },
      base: { releaseId: null, activationSeq },
      menus,
    })
    const created = {
      name: 'main',
      change: 'created',
      revision: 1,
      liveRevision: null,
      stale: false,
    }
    const deleted = world({ get_changeset: [at(1, 4, [created]), at(2, 4), at(2, 4), at(2, 4)] })
    const activated = world({ get_changeset: [at(1, 4), at(1, 5), at(1, 5), at(1, 5)] })
    const moving = world({
      get_changeset: [at(1, 4), at(2, 4), at(3, 4), at(4, 4), at(5, 4), at(6, 4)],
    })
    const answers = [{ menu: { revision: 1 } }, { outcome: 'not_found' }, { menu: { revision: 1 } }]
    const reading = (sent: { operation: string; body: Record<string, unknown> }[]) => async () => {
      sent.push({ operation: 'read', body: {} })
      return answers.shift() ?? { menu: { revision: 2 } }
    }
    const attempt = ['get_changeset', 'read', 'get_changeset']

    const loaded = [
      await withStale(deleted.api, CHANGESET, 'menus', 'main', reading(deleted.sent), en),
      await withStale(activated.api, CHANGESET, 'menus', 'aside', reading(activated.sent), en),
    ]
    const failed = withStale(moving.api, CHANGESET, 'menus', 'moving', reading(moving.sent), en)

    await expect(failed).rejects.toThrow('It changed meanwhile: read it again.')
    expect([
      loaded,
      ...[deleted, activated, moving].map(({ sent }) => sent.map(({ operation }) => operation)),
    ]).toEqual([
      [
        { read: { outcome: 'not_found' }, stale: false },
        { read: { menu: { revision: 2 } }, stale: false },
      ],
      [...attempt, ...attempt],
      [...attempt, ...attempt],
      [...attempt, ...attempt, ...attempt],
    ])
  })

  it('takes the read of the last attempt once the ChangeSet holds still across it', async () => {
    const at = (generation: number, menus: readonly unknown[] = []) => ({
      outcome: 'ok',
      changeset: { status: 'open', generation },
      base: { releaseId: null, activationSeq: 4 },
      menus,
    })
    const moved = { name: 'main', change: 'changed', revision: 3, liveRevision: 2, stale: true }
    const settling = world({
      get_changeset: [at(1), at(2), at(2), at(3), at(3), at(3, [moved])],
    })
    const reads = [{ menu: { revision: 1 } }, { menu: { revision: 2 } }, { menu: { revision: 3 } }]
    const read = async () => {
      settling.sent.push({ operation: 'read', body: {} })
      return reads.shift()
    }

    const loaded = await withStale(settling.api, CHANGESET, 'menus', 'main', read, en)

    expect([loaded, settling.sent.map(({ operation }) => operation)]).toEqual([
      { read: { menu: { revision: 3 } }, stale: true },
      [
        'get_changeset',
        'read',
        'get_changeset',
        'get_changeset',
        'read',
        'get_changeset',
        'get_changeset',
        'read',
        'get_changeset',
      ],
    ])
  })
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
      writable(NEW_CHANGESET, loaded({ stale: false }, failed)),
      writable(NEW_CHANGESET, loaded({ stale: false }, failed, 'loading')),
    ]).toEqual([true, false, false, false, false, false, true, false, false])
  })

  it('show why they are closed: the failed read with a way to try again, or the staleness', () => {
    const retried: string[] = []
    const retry = () => void retried.push('again')

    const failed = alertOf(new Error('offline'), false, en, retry)
    failed?.actions?.[0]?.onClick()

    expect([
      failed?.color,
      failed?.title,
      failed?.actions?.[0]?.label,
      retried,
      alertOf(null, true, en, retry),
      alertOf(null, false, en, retry),
      alertOf(null, undefined, en, retry),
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

  it('offer to load a stale proposal again, saying when that drops what was typed', () => {
    const reloaded: string[] = []
    const reload = (typed: boolean) => ({ typed, onClick: () => void reloaded.push('reload') })

    const typed = alertOf(null, true, en, () => undefined, reload(true))
    const clean = alertOf(null, true, en, () => undefined, reload(false))
    typed?.actions?.[0]?.onClick()

    expect([typed, clean, reloaded]).toEqual([
      {
        color: 'warning',
        title: en.definition.stale,
        description: 'Loading it again drops what you typed.',
        actions: [{ label: 'Load it again', onClick: expect.any(Function) }],
      },
      {
        color: 'warning',
        title: en.definition.stale,
        actions: [{ label: 'Load it again', onClick: expect.any(Function) }],
      },
      ['reload'],
    ])
  })

  it('need the scopes of what they write, those a broad scope implies included, and to open a ChangeSet', () => {
    const reviewer = ['content:read', 'review:read', 'review:comment']

    expect([
      permitted(reviewer, ['menus:manage'], CHANGESET),
      permitted(['content:write'], ['menus:manage'], NEW_CHANGESET),
      permitted(['content:write'], ['layouts:manage', 'entries:write'], CHANGESET),
      permitted(['menus:manage'], ['menus:manage'], CHANGESET),
      permitted(['menus:manage'], ['menus:manage'], NEW_CHANGESET),
      permitted(['menus:manage', 'changesets:write'], ['menus:manage'], NEW_CHANGESET),
      permitted(['layouts:manage'], ['layouts:manage', 'entries:write'], CHANGESET),
      permitted(['schema:admin'], ['layouts:manage'], CHANGESET),
    ]).toEqual([false, true, true, true, false, true, false, false])
  })
  it('load a form again one read at a time, the page frozen until it ends', async () => {
    const busy = ref(false)
    const writer = definitionWriter({
      api: world({}).api,
      text: () => en.definition,
      chosen: () => CHANGESET,
      pick: async () => {},
      notify: () => {},
      busy,
    })
    const form = createDraft({
      read: () => 1,
      part: (read) => read,
      fill: () => {},
      values: () => 1,
    })
    form.settle()
    const gate = Promise.withResolvers<boolean>()
    let reads = 0
    const read = () => {
      reads += 1
      return gate.promise
    }

    const first = writer.reload(form, read)
    const during = busy.value
    await writer.reload(form, read)
    gate.resolve(true)
    await first

    expect([during, reads, busy.value]).toEqual([true, 1, false])
  })
})
