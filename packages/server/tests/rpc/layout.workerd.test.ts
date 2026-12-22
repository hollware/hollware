import {
  makePreviewSession,
  OPERATIONS,
  type OperationByName,
  type OperationName,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'

import { cross } from '../../src/boundary.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { createPreviewRpc, createRpc } from '../../src/rpc/index.ts'
import { NOW, setUp } from '../ops/definition-world.ts'
import { LANDING, PAGES, VERSIONED_PAGES } from '../ops/recipe-world.ts'
import { warmUpComark } from '../ops/support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const SECRET = 'l'.repeat(32)
const ORIGIN = 'https://layout.example'

const HOSTILE = `---\ntitle: <script>alert(1)</script>\nctaUrl: javascript:alert(1)\nlayout: landing\n---\n\nLead.\n\n## Intro\n\nThe intro.\n`

async function world(definition: unknown = PAGES) {
  const base = await setUp(definition)
  const call = <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ) => {
    const spec = OPERATIONS.find((one): one is OperationByName<Name> => one.name === name)
    if (spec === undefined) throw new Error(`no operation ${name}`)
    return cross({ handlers, audit: null }, spec, input, base.context())
  }
  const deps = () => ({
    sites: new Map([[base.key, base.context().site]]),
    handlers,
    clock: { now: () => NOW },
    log: () => {},
  })
  const rpcEnv = { DB: env.DB, SITES: env.SITES, HOLLWARE_SECRET: SECRET }
  const read = (slug: string, contentVersion?: string) =>
    createRpc(deps(), rpcEnv).getEntry(base.key, 'pages', slug, 'en', {
      layout: true,
      formats: ['document', 'html'],
      ...(contentVersion === undefined ? {} : { contentVersion }),
    })
  const preview = async (changeset: string, slug: string, contentVersion?: string) => {
    const generation = (await call('get_changeset', { id: changeset })).changeset?.generation ?? -1
    const { session } = await makePreviewSession({
      secret: SECRET,
      site: base.key,
      target: { changeset, generation },
      origin: ORIGIN,
      now: NOW,
    })
    return createPreviewRpc(deps(), rpcEnv).getEntry(
      { site: base.key, session, origin: ORIGIN },
      'pages',
      slug,
      'en',
      {
        layout: true,
        formats: ['document', 'html'],
        ...(contentVersion === undefined ? {} : { contentVersion }),
      },
    )
  }
  const recipe = async (changeset: string) => {
    await call('set_recipe', {
      changeset,
      name: 'landing',
      revision: 0,
      nodes: LANDING,
    })
    await call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 0,
      default: null,
      field: 'layout',
    })
  }
  const page = async (
    slug: string,
    markdown: string,
    changeset?: string,
    contentVersion?: string,
  ) => {
    const made = await call('create_draft', {
      collection: 'pages',
      locale: 'en',
      slug,
      markdown,
      ...(changeset === undefined ? {} : { changeset }),
      ...(contentVersion === undefined ? {} : { contentVersion }),
    })
    if (made.entry === undefined) throw new Error(JSON.stringify(made))
    return made.entry
  }
  return { ...base, call, read, preview, recipe, page }
}

const HOME = `---\ntitle: Home\nctaUrl: /start/\nlayout: landing\n---\n\nLead.\n\n## Intro\n\nThe intro.\n\n## More\n\nThe rest.\n`

describe('getEntry with layout over RPC', () => {
  it('answers the recipe of the entry with its fields bound and its slot as a range of its document, once its ChangeSet is live', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.recipe(changeset)
    await w.page('home', HOME, changeset)

    const before = await w.read('home')
    const previewed = await w.preview(changeset, 'home')
    await w.live(changeset)
    const after = await w.read('home')

    expect(before).toEqual({ outcome: 'not_found' })
    const layout = after.layout
    expect(previewed.layout).toEqual(layout)
    expect(layout?.recipe).toBe('landing')
    expect(layout?.tags).toEqual(['site'])
    expect(layout?.unresolved).toEqual([])
    expect(
      layout?.nodes.map(({ kind, depth, text, href, slot }) => ({ kind, depth, text, href, slot })),
    ).toEqual([
      { kind: 'stack', depth: 0, text: undefined, href: undefined, slot: undefined },
      { kind: 'heading', depth: 1, text: 'Home', href: undefined, slot: undefined },
      {
        kind: 'slot',
        depth: 1,
        text: undefined,
        href: undefined,
        slot: {
          name: 'intro',
          section: expect.stringMatching(/^sec_/),
          nodes: [1, 3],
          html: expect.stringContaining('The intro.'),
        },
      },
      { kind: 'button', depth: 1, text: undefined, href: '/start/', slot: undefined },
      { kind: 'text', depth: 2, text: 'Start now', href: undefined, slot: undefined },
    ])
    const [start, end] = layout?.nodes[2]?.slot?.nodes ?? [0, 0]
    expect(JSON.stringify(after.entry?.document?.nodes.slice(start, end))).toContain('Intro')
    expect(layout?.nodes[2]?.slot?.html).not.toContain('The rest.')
  })

  it('leaves out a link to a javascript: URL and keeps markup in a field as text, in the preview and once live', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.recipe(changeset)
    await w.page('hostile', HOSTILE, changeset)

    const previewed = await w.preview(changeset, 'hostile')
    await w.live(changeset)
    const published = await w.read('hostile')

    for (const layout of [previewed.layout, published.layout]) {
      expect(layout?.unresolved).toEqual([
        { node: expect.stringMatching(/^rcn_/), reason: 'unsafe' },
      ])
      expect(layout?.nodes.map((node) => node.kind)).toEqual(['stack', 'heading', 'slot'])
      expect(layout?.nodes[1]?.text).toBe('<script>alert(1)</script>')
      expect(layout?.nodes[2]?.slot?.html).not.toContain('<script')
    }
  })

  it('falls back to the default recipe when the one an entry names binds a field the collection lost, and to none when no recipe holds', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.recipe(changeset)
    await w.call('set_recipe', {
      changeset,
      name: 'plain',
      revision: 0,
      nodes: [{ depth: 0, kind: 'heading', props: { level: 1 }, bind: { field: 'title' } }],
    })
    await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 1,
      default: 'plain',
      field: 'layout',
    })
    await w.page('home', HOME, changeset)
    await w.live(changeset)
    const { definition, version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { ctaUrl: _ctaUrl, ...properties } = pages.schema.properties
    const lean = { pages: { ...pages, schema: { ...pages.schema, properties } } }

    await w.define({ ...definition, collections: lean }, version + 1)
    const fallen = await w.read('home')
    await w.define(
      {
        ...definition,
        collections: lean,
        layouts: { pages: { revision: 2, default: 'landing', field: 'layout' } },
      },
      version + 2,
    )
    const none = await w.read('home')

    expect([
      fallen.layout?.recipe,
      fallen.layout?.nodes.map(({ kind, text }) => [kind, text]),
      fallen.layoutFallback,
      none.layout,
      none.layoutFallback,
    ]).toEqual([
      'plain',
      [['heading', 'Home']],
      { asked: 'landing', used: 'plain' },
      null,
      { asked: 'landing', used: null },
    ])
  })

  it('chooses the recipe by what the entry says, not by the date Hollware fills in its layout field', async () => {
    const pages = PAGES.collections.pages
    const properties = { ...pages.schema.properties, date: { type: 'string', format: 'date' } }
    const w = await world({
      ...PAGES,
      collections: {
        pages: {
          ...pages,
          schema: { ...pages.schema, properties },
          automaticFields: { date: 'firstPublished' },
        },
      },
    })
    const changeset = await w.opened()
    await w.call('set_recipe', {
      changeset,
      name: 'landing',
      revision: 0,
      nodes: [{ depth: 0, kind: 'text', bind: { field: 'date' } }],
    })
    await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 0,
      default: 'landing',
      field: 'date',
    })
    await w.page('home', HOME, changeset)
    await w.live(changeset)

    const read = await w.read('home')

    expect([
      read.layout?.recipe,
      read.layout?.nodes.map((node) => node.text),
      Object.hasOwn(read, 'layoutFallback'),
    ]).toEqual(['landing', [NOW.toISOString().slice(0, 10)], false])
  })

  it('answers the layout of a later version whose first version is deleted, not before its ChangeSet is live, in its preview and once live', async () => {
    const versions = VERSIONED_PAGES.contentVersions.pages
    const w = await world({
      ...VERSIONED_PAGES,
      contentVersions: {
        pages: {
          ...versions,
          aliases: { stable: '2.x' },
          versions: {
            ...versions.versions,
            pages: { ...versions.versions.pages, state: 'deleted' },
          },
        },
      },
    })
    const changeset = await w.opened()
    await w.recipe(changeset)
    await w.page('home', HOME, changeset, '2.x')

    const before = await w.read('home', '2.x')
    const previewed = await w.preview(changeset, 'home', '2.x')
    await w.live(changeset)
    const after = await w.read('home', '2.x')

    expect([
      before.outcome,
      previewed.layout?.recipe,
      after.layout?.recipe,
      after.layout?.nodes.map(({ kind, text, href }) => [kind, text, href]),
    ]).toEqual([
      'not_found',
      'landing',
      'landing',
      [
        ['stack', undefined, undefined],
        ['heading', 'Home', undefined],
        ['slot', undefined, undefined],
        ['button', undefined, '/start/'],
        ['text', 'Start now', undefined],
      ],
    ])
  })

  it('answers null for a collection without a layout, and refuses layout with outline', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.page('plain', '---\ntitle: Plain\n---\n\nText.\n', changeset)
    await w.live(changeset)

    expect((await w.read('plain')).layout).toBeNull()
    await expect(
      createRpc(
        {
          sites: new Map([[w.key, w.context().site]]),
          handlers,
          clock: { now: () => NOW },
          log: () => {},
        },
        { DB: env.DB, SITES: env.SITES },
      ).getEntry(w.key, 'pages', 'plain', 'en', { layout: true, outline: true }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
