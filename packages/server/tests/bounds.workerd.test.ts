import {
  HollwareError,
  newId,
  OPERATIONS,
  type OperationByName,
  type OperationName,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'

import { membersOf } from '../src/auth/members.ts'
import type { Principal } from '../src/auth/types.ts'
import { cross } from '../src/boundary.ts'
import { handlers } from '../src/ops/index.ts'
import type { ContentStore, GrantRecord } from '../src/ports.ts'
import { newHelp } from './ops/help.ts'
import { ALL_SCOPES, warmUpComark } from './ops/support.ts'
import { START } from './ops/world.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body = 'Texto.') => `---\ntitle: ${title}\n---\n\n${body}\n`

async function agentMember(site: string): Promise<string> {
  const userId = newId('usr')
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, role, kind, created_at, updated_at) VALUES (?1, 'Translator', 'editor', 'agent', ?2, ?2)",
    ).bind(userId, START),
    env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
    ).bind(newId('mbr'), site, userId, START),
  ])
  return userId
}

type Answer = Readonly<Record<string, unknown>>

const answerOf = (value: unknown): Answer =>
  typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {}

async function bounded(
  label: string,
  bound: {
    readonly collections: readonly string[] | null
    readonly paths: readonly string[] | null
  },
  wrap: (store: ContentStore) => ContentStore = (one) => one,
) {
  const world = await newHelp(label, wrap)
  const site = world.tenant.key
  const agentId = await agentMember(site)
  const grant: GrantRecord = {
    id: newId('agt'),
    kind: 'delegation',
    agentUserId: agentId,
    agent: 'translator',
    issuedBy: world.tenant.userId,
    intent: 'Translate the guide',
    scopes: ALL_SCOPES,
    collections: bound.collections,
    paths: bound.paths,
    expiresAt: '2030-01-01T00:00:00.000Z',
    budget: { operations: null, revisions: null, bytes: null },
    issuedAt: START,
  }
  await world.plain.recordGrant(site, grant)
  const principal: Principal = {
    kind: 'token',
    userId: agentId,
    tokenId: grant.id,
    site,
    scopes: ALL_SCOPES,
    agent: { name: 'translator', review: null, grant },
  }
  const context = world.context({ principal, receipts: true, members: membersOf(env.DB) })
  const call = <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ): Promise<Answer> => {
    const spec = OPERATIONS.find((one): one is OperationByName<Name> => one.name === name)
    if (spec === undefined) throw new Error(`no operation ${name}`)
    return cross({ handlers, audit: null }, spec, input, context).then(answerOf)
  }
  const settled = async <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ): Promise<Answer> =>
    call(name, input).then(
      (output) => output,
      (error: unknown) => {
        if (error instanceof HollwareError) return { code: error.code }
        throw error
      },
    )
  return { ...world, site, agentId, grant, call, settled }
}

const idsOf = (listed: unknown): unknown[] =>
  Array.isArray(listed) ? listed.map((one) => Reflect.get(Object(one), 'id')) : []

const namesOf = (listed: unknown): unknown[] =>
  Array.isArray(listed) ? listed.map((one) => Reflect.get(Object(one), 'name')) : []

const sorted = (values: readonly unknown[]): string[] =>
  values.map(String).sort((one, other) => one.localeCompare(other))

describe('a grant bound to paths only', () => {
  it('lists, reads and creates only under its paths, in every collection', async () => {
    const world = await bounded('bounds-paths', { collections: null, paths: ['guia'] })
    const guia = await world.page('guia')
    const dentro = await world.page('dentro', 'guia')
    const fuera = await world.page('fuera')
    const nota = await world.page('guia', undefined, 'notes')

    const listed = await world.call('list_entries', { collection: 'help' })
    const notes = await world.call('list_entries', { collection: 'notes' })
    const outside = await world.settled('get_entry', {
      collection: 'help',
      locale: 'es',
      slug: 'fuera',
    })
    const root = await world.settled('create_draft', {
      collection: 'help',
      locale: 'es',
      slug: 'raiz',
      markdown: page('Raíz'),
    })
    const under = await world.settled('create_draft', {
      collection: 'help',
      locale: 'es',
      slug: 'nueva',
      parent: 'guia',
      markdown: page('Nueva'),
    })

    expect(sorted(idsOf(listed['entries']))).toEqual(sorted([dentro.id, guia.id]))
    expect(idsOf(notes['entries'])).toEqual([nota.id])
    expect([outside, root, under['outcome']]).toEqual([
      { code: 'insufficient_scope' },
      { code: 'insufficient_scope' },
      'saved',
    ])
    expect(fuera.slugPath).toBe('fuera')
  })
})

describe('a listing under a bounded grant', () => {
  it('pages past rows it may not read: each page holds only rows it covers, and its cursor one of them', async () => {
    const world = await bounded('bounds-cursor', { collections: ['help'], paths: ['guia'] })
    world.time.set('2026-10-13T10:00:00.000Z')
    await world.page('guia')
    world.time.set('2026-10-13T10:01:00.000Z')
    const older = await world.page('primera', 'guia')
    world.time.set('2026-10-13T10:02:00.000Z')
    const newer = await world.page('segunda', 'guia')
    for (const [at, slug] of [
      ['2026-10-13T10:03:00.000Z', 'otra-1'],
      ['2026-10-13T10:04:00.000Z', 'otra-2'],
      ['2026-10-13T10:05:00.000Z', 'otra-3'],
    ] as const) {
      world.time.set(at)
      await world.page(slug)
    }

    const first = await world.call('list_entries', { collection: 'help', limit: 1 })
    const second = await world.call('list_entries', {
      collection: 'help',
      limit: 1,
      cursor: String(first['nextCursor']),
    })
    const third = await world.call('list_entries', {
      collection: 'help',
      limit: 1,
      cursor: String(second['nextCursor']),
    })

    expect([idsOf(first['entries']), idsOf(second['entries'])]).toEqual([[newer.id], [older.id]])
    expect(idsOf(third['entries'])).toHaveLength(1)
    expect(third['nextCursor']).toBeNull()
  })

  it('finds by search only the entries it covers', async () => {
    const world = await bounded('bounds-search', { collections: ['help'], paths: ['guia'] })
    await world.page('guia')
    const dentro = await world.page('faro', 'guia')
    await world.page('faro-nota', undefined, 'notes')
    await world.page('faro-fuera')

    await world.publishAll('guia', 'faro', 'faro-fuera')

    const found = await world.call('search', { query: 'faro', limit: 5, mode: 'fulltext' })

    expect(
      (Array.isArray(found['results']) ? found['results'] : []).map((one: unknown) =>
        Reflect.get(Object(Reflect.get(Object(one), 'entry')), 'id'),
      ),
    ).toEqual([dentro.id])
  })
})

describe('the writes of a bounded grant', () => {
  it('refuses an unchanged write of an entry it does not cover before its handler, so no answer and no receipt holds its Markdown', async () => {
    const world = await bounded('bounds-unchanged', { collections: ['help'], paths: ['guia'] })
    const fuera = await world.page('fuera', undefined, 'help')
    const read = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'fuera' })
    const markdown = read.entry?.markdown ?? ''

    const draft = await world.settled('update_draft', {
      id: fuera.id,
      version: fuera.version,
      markdown,
      idempotencyKey: 'unchanged-draft',
    })
    const fields = await world.settled('update_fields', {
      id: fuera.id,
      fields: {},
      idempotencyKey: 'unchanged-fields',
    })
    const receipts = await Promise.all(
      ['unchanged-draft', 'unchanged-fields'].map((key) =>
        world.call('get_operation', { key }).then((answer) => answer['outcome']),
      ),
    )

    expect([draft, fields, receipts]).toEqual([
      { code: 'insufficient_scope' },
      { code: 'insufficient_scope' },
      ['not_found', 'not_found'],
    ])
  })

  it('keeps out of the answer and of its receipt an entry outside the grant that holds the slug', async () => {
    const world = await bounded('bounds-receipt', { collections: ['help'], paths: ['guia'] })
    await world.page('guia')
    const fuera = await world.page('fuera')
    await world.writer.deleteEntry({ id: fuera.id, version: fuera.version })

    const answer = await world.call('create_draft', {
      collection: 'help',
      locale: 'es',
      slug: 'fuera',
      parent: 'guia',
      markdown: page('Fuera'),
      idempotencyKey: 'held-in-trash',
    })
    const receipt = await world.call('get_operation', { key: 'held-in-trash' })
    const kept = Reflect.get(Object(receipt['operation']), 'answer')

    expect(answer).toEqual({
      outcome: 'in_trash',
      receipt: { id: expect.any(String), key: 'held-in-trash', replayed: false },
    })
    expect(kept).toEqual({ outcome: 'in_trash' })
  })

  it('lists exactly the receipts of its own grant', async () => {
    const world = await bounded('bounds-operations', { collections: ['help'], paths: ['guia'] })
    await world.page('guia')
    await world.operator.createChangeset({ title: 'Of a person', idempotencyKey: 'person' })
    const first = await world.call('create_changeset', { title: 'One', idempotencyKey: 'one' })
    const second = await world.call('create_changeset', { title: 'Two', idempotencyKey: 'two' })

    const listed = await world.call('list_operations', {})

    expect(idsOf(listed['operations'])).toEqual([
      Reflect.get(Object(second['receipt']), 'id'),
      Reflect.get(Object(first['receipt']), 'id'),
    ])
  })
})

describe('the ChangeSets of a bounded grant', () => {
  it('lists only the ChangeSets its agent opened that hold nothing outside it, before the limit', async () => {
    const world = await bounded('bounds-changesets', { collections: ['help'], paths: ['guia'] })
    await world.page('guia')
    const fuera = await world.page('fuera')
    world.time.set('2026-10-13T10:01:00.000Z')
    const own = await world.call('create_changeset', { title: 'Own' })
    const ownId = String(Reflect.get(Object(own['changeset']), 'id'))
    world.time.set('2026-10-13T10:02:00.000Z')
    const mixed = await world.call('create_changeset', { title: 'Mixed' })
    const mixedId = String(Reflect.get(Object(mixed['changeset']), 'id'))
    await world.operator.updateDraft({
      id: fuera.id,
      version: fuera.version,
      markdown: page('Fuera', 'Otro.'),
      changeset: mixedId,
    })
    world.time.set('2026-10-13T10:03:00.000Z')
    await world.operator.createChangeset({ title: 'Of a person' })

    const listed = await world.call('list_changesets', { limit: 1 })
    const mixedRead = await world.settled('get_changeset', { id: mixedId })

    expect([idsOf(listed['changesets']), listed['nextCursor']]).toEqual([[ownId], null])
    expect(mixedRead).toEqual({ code: 'insufficient_scope' })
  })

  it('refuses a read of its ChangeSet that a person changed between the check of the grant and the read', async () => {
    let reads = 0
    let intrude: (() => Promise<void>) | null = null
    const world = await bounded(
      'bounds-race',
      { collections: ['help'], paths: ['guia'] },
      (store) => ({
        ...store,
        within: (stamp) => store.within(stamp),
        changesetItems: async (site, id) => {
          reads += 1
          if (reads === 2 && intrude !== null) await intrude()
          return store.changesetItems(site, id)
        },
      }),
    )
    const guia = await world.page('guia')
    const fuera = await world.page('fuera')
    const opened = await world.call('create_changeset', { title: 'Own' })
    const id = String(Reflect.get(Object(opened['changeset']), 'id'))
    await world.call('update_draft', {
      id: guia.id,
      version: guia.version,
      markdown: page('Guía', 'En el ChangeSet.'),
      changeset: id,
    })
    reads = 0
    intrude = async () => {
      await world.writer.updateDraft({
        id: fuera.id,
        version: fuera.version,
        markdown: page('Fuera', 'Secreto.'),
        changeset: id,
      })
    }

    const answer = await world.settled('get_changeset', { id })

    expect(answer).toEqual({ code: 'conflict' })
  })
})

describe('what a bounded grant reads of the site and of reviews', () => {
  it('describes only the collections it covers, with no menu, recipe, block type or layout', async () => {
    const world = await bounded('bounds-describe', { collections: ['help'], paths: null })

    const described = await world.call('describe_site', {})
    const site = Object(described['site'])

    expect([namesOf(Reflect.get(site, 'collections')), Object.keys(site).sort()]).toEqual([
      ['help'],
      [
        'collections',
        'contracts',
        'defaultLocale',
        'key',
        'localeFallbacks',
        'locales',
        'styleGuide',
        'url',
      ],
    ])
  })

  it('reads no review that holds an entry outside it, nor comments on one', async () => {
    const world = await bounded('bounds-reviews', { collections: ['help'], paths: ['guia'] })
    const guia = await world.page('guia')
    const fuera = await world.page('fuera')
    const asked = await world.operator.requestReview({
      id: guia.id,
      version: guia.version,
      group: [{ id: fuera.id, version: fuera.version }],
    })
    const review = String(Reflect.get(Object(asked.review), 'id'))

    const answers = [
      await world.settled('get_review', { id: review }),
      await world.settled('list_reviews', {}),
      await world.settled('comment_review', { id: review, body: 'Claro.' }),
    ]

    expect([asked.outcome, answers]).toEqual([
      'pending_review',
      [
        { code: 'insufficient_scope' },
        { code: 'insufficient_scope' },
        { code: 'insufficient_scope' },
      ],
    ])
  })
})
