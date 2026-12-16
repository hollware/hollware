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
import { createPost, newWorld, START } from './ops/world.ts'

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
  const loose = (name: OperationName, input: unknown): Promise<Answer> => {
    const spec = OPERATIONS.find((one) => one.name === name)
    if (spec === undefined) throw new Error(`no operation ${name}`)
    return cross({ handlers, audit: null }, spec, input, context).then(answerOf)
  }
  return { ...world, site, agentId, grant, call, settled, loose }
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
      { outcome: 'not_found' },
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
  it('answers an unchanged write of an entry it does not cover as one of a missing entry, in its answer and its receipt', async () => {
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
        world
          .call('get_operation', { key })
          .then((answer) => Reflect.get(Object(answer['operation']), 'answer')),
      ),
    )

    expect([draft['outcome'], fields['outcome'], receipts]).toEqual([
      'not_found',
      'not_found',
      [{ outcome: 'not_found' }, { outcome: 'not_found' }],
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

    const verdict = {
      ok: false,
      phase: 'write',
      contractsHash: '',
      warnings: [],
      errors: [
        {
          contract: 'unique-slug',
          severity: 'error',
          path: '',
          message: 'Another entry of this collection and locale already has this slug.',
          fix: 'Choose another slug.',
          params: { holder: '' },
        },
      ],
    }
    expect(answer).toEqual({
      outcome: 'refused',
      verdict,
      receipt: { id: expect.any(String), key: 'held-in-trash', replayed: false },
    })
    expect(kept).toEqual({ outcome: 'refused', verdict })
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
    expect(mixedRead).toEqual({ outcome: 'not_found' })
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

describe('an entry that leaves the bounds while a bounded grant reads it', () => {
  it('answers conflict, with nothing of where it went or of what it says there', async () => {
    let reads = 0
    let intrude: (() => Promise<void>) | null = null
    const world = await bounded(
      'bounds-moved',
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
    await world.publishAll('guia')
    const opened = await world.call('create_changeset', { title: 'Own' })
    const id = String(Reflect.get(Object(opened['changeset']), 'id'))
    const read = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'guia' })
    await world.call('update_draft', {
      id: guia.id,
      version: read.entry?.version ?? 0,
      markdown: page('Guía', 'En el ChangeSet.'),
      changeset: id,
    })
    reads = 0
    intrude = async () => {
      const live = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'guia' })
      const moved = await world.writer.moveEntry({
        id: guia.id,
        version: live.entry?.version ?? 0,
        slug: 'zqxmovidoqz',
      })
      await world.writer.updateDraft({
        id: guia.id,
        version: moved.entry?.version ?? 0,
        markdown: page('Movida', 'zqxsecretqz'),
      })
      intrude = null
    }

    const answer = await world.settled('get_changeset', { id })

    expect([answer, reads >= 2]).toEqual([{ code: 'conflict' }, true])
  })
})

describe('an entry read twice in one answer of a bounded grant', () => {
  it('answers conflict when it left the bounds between the reads', async () => {
    let intrude: (() => Promise<void>) | null = null
    const world = await bounded(
      'bounds-twice',
      { collections: ['help'], paths: ['guia'] },
      (store) => ({
        ...store,
        within: (stamp) => store.within(stamp),
        findRevision: async (site, revision) => {
          if (intrude !== null) {
            const now = intrude
            intrude = null
            await now()
          }
          return store.findRevision(site, revision)
        },
      }),
    )
    const guia = await world.page('guia')
    intrude = async () => {
      await world.writer.moveEntry({ id: guia.id, version: guia.version, slug: 'afuera' })
    }

    const answer = await world.settled('get_entry', {
      collection: 'help',
      locale: 'es',
      slug: 'guia',
    })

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

describe('what lies outside a bounded grant', () => {
  it('appears in no answer, error, receipt or replay of any operation it may call', async () => {
    const secret = 'zqxsecretqz'
    const world = await bounded('bounds-secret', { collections: ['help'], paths: ['guia'] })
    const guia = await world.page('guia')
    const hidden = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: `oculto-${secret}`,
      markdown: page(
        `Oculto ${secret}`,
        `## Parte ${secret}\n\nCuerpo ${secret}, [guía](/ayuda/guia/).`,
      ),
    })
    const fuera = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'fuera',
      markdown: page(`Fuera ${secret}`, `## Clave ${secret}\n\nCuerpo ${secret}.`),
    })
    const note = await world.writer.createDraft({
      collection: 'notes',
      locale: 'es',
      slug: `nota-${secret}`,
      markdown: page(`Nota ${secret}`, `Cuerpo ${secret}.`),
    })
    if (hidden.entry === undefined || fuera.entry === undefined || note.entry === undefined) {
      throw new Error('the seeds were not saved')
    }
    const outside = fuera.entry
    await world.publishAll('guia', 'fuera', `oculto-${secret}`)
    const theirs = await world.operator.createChangeset({ title: `De una persona ${secret}` })
    const theirsId = String(theirs.changeset?.id)
    const read = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'fuera' })
    await world.operator.updateDraft({
      id: outside.id,
      version: read.entry?.version ?? 0,
      markdown: page(`Fuera ${secret}`, `## Clave ${secret}\n\nOtro ${secret}.`),
      changeset: theirsId,
    })
    const current = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'guia' })
    const asked = await world.operator.requestReview({
      id: guia.id,
      version: current.entry?.version ?? 0,
      group: [{ id: outside.id, version: read.entry?.version ?? 0 }],
    })
    await world.operator.commentReview({
      id: String(Reflect.get(Object(asked.review), 'id')),
      body: `Comentario ${secret}`,
    })
    const own = await world.call('create_changeset', { title: 'Propio' })
    const ownId = String(Reflect.get(Object(own['changeset']), 'id'))
    const inGuia = await world.call('get_entry', { collection: 'help', locale: 'es', slug: 'guia' })
    const version = Number(Reflect.get(Object(inGuia['entry']), 'version'))
    await world.call('update_draft', {
      id: guia.id,
      version,
      markdown: page('Guía', 'En el propio.'),
      changeset: ownId,
    })

    const keys: string[] = []
    const write = (key: string) => {
      keys.push(key)
      return key
    }
    const calls: [OperationName, Record<string, unknown>][] = [
      ['describe_site', {}],
      ['describe_site', { collection: 'notes' }],
      ['get_entry', { collection: 'help', locale: 'es', slug: 'fuera' }],
      ['get_entry', { collection: 'help', locale: 'es', slug: 'fuera', changeset: theirsId }],
      ['get_entry', { collection: 'help', locale: 'es', slug: 'guia' }],
      ['get_entry', { collection: 'help', locale: 'es', slug: 'guia', changeset: ownId }],
      ['list_entries', { collection: 'help' }],
      ['list_entries', { collection: 'notes' }],
      ['list_revisions', { id: outside.id }],
      ['list_revisions', { id: guia.id }],
      ['search', { query: secret, mode: 'fulltext' }],
      ['search', { query: 'Cuerpo', mode: 'fulltext' }],
      ['validate', { collection: 'help', locale: 'es', slug: 'fuera', markdown: page('Mía') }],
      [
        'validate',
        { id: outside.id, collection: 'help', locale: 'es', slug: 'fuera', markdown: page('Mía') },
      ],
      ['compare_translation', { id: outside.id }],
      ['compare_translation', { id: guia.id }],
      ['get_changeset', { id: theirsId }],
      ['get_changeset', { id: ownId }],
      ['list_changesets', {}],
      ['list_grants', {}],
      [
        'create_draft',
        {
          collection: 'help',
          locale: 'es',
          slug: 'fuera',
          parent: 'guia',
          markdown: page('Mía'),
          idempotencyKey: write('taken'),
        },
      ],
      [
        'create_draft',
        {
          collection: 'help',
          locale: 'es',
          slug: 'fuera',
          parent: 'guia',
          markdown: page('Mía'),
          changeset: ownId,
          idempotencyKey: write('taken-in'),
        },
      ],
      [
        'update_draft',
        { id: outside.id, version: 1, markdown: page('Mía'), idempotencyKey: write('draft-out') },
      ],
      [
        'update_draft',
        {
          id: outside.id,
          version: 1,
          markdown: page('Mía'),
          changeset: theirsId,
          idempotencyKey: write('draft-theirs'),
        },
      ],
      [
        'update_draft',
        {
          id: guia.id,
          version,
          markdown: page('Guía', 'Fuera del propio.'),
          idempotencyKey: write('draft-grouped'),
        },
      ],
      [
        'update_fields',
        {
          id: outside.id,
          fields: { title: { hash: null, value: 'Mía' } },
          idempotencyKey: write('fields-out'),
        },
      ],
      [
        'update_section',
        {
          id: outside.id,
          section: 'nada',
          hash: '0'.repeat(64),
          markdown: '## Mía\n\nTexto.',
          idempotencyKey: write('section-out'),
        },
      ],
      [
        'update_section',
        {
          id: guia.id,
          section: 'nada',
          hash: '0'.repeat(64),
          markdown: '## Mía\n\nTexto.',
          idempotencyKey: write('section-in'),
        },
      ],
      [
        'insert_section',
        {
          id: outside.id,
          after: null,
          markdown: '## Mía\n\nTexto.',
          idempotencyKey: write('insert-out'),
        },
      ],
      [
        'move_section',
        {
          id: outside.id,
          section: 'nada',
          hash: '0'.repeat(64),
          after: null,
          idempotencyKey: write('move-section-out'),
        },
      ],
      [
        'delete_section',
        {
          id: outside.id,
          section: 'nada',
          hash: '0'.repeat(64),
          idempotencyKey: write('delete-section-out'),
        },
      ],
      [
        'move_entry',
        { id: outside.id, version: 1, parent: 'guia', idempotencyKey: write('move-out') },
      ],
      [
        'move_entry',
        { id: guia.id, version, slug: 'guia-nueva', idempotencyKey: write('move-in') },
      ],
      ['request_review', { id: outside.id, version: 1, idempotencyKey: write('review-out') }],
      ['request_review', { changeset: theirsId, idempotencyKey: write('review-theirs') }],
      [
        'request_review',
        {
          id: guia.id,
          version,
          group: [{ id: outside.id, version: 1 }],
          idempotencyKey: write('review-group'),
        },
      ],
      ['rebase_changeset', { id: theirsId, idempotencyKey: write('rebase-theirs') }],
      ['rebase_changeset', { id: ownId, idempotencyKey: write('rebase-own') }],
      [
        'resolve_item',
        { id: theirsId, item: outside.id, generation: 1, idempotencyKey: write('resolve-theirs') },
      ],
      [
        'resolve_item',
        { id: ownId, item: outside.id, generation: 1, idempotencyKey: write('resolve-own') },
      ],
      ['abandon_changeset', { id: theirsId, idempotencyKey: write('abandon-theirs') }],
    ]
    const answers: unknown[] = []
    const answer = async (name: OperationName, input: Record<string, unknown>) =>
      world.loose(name, input).then(
        (output) => output,
        (error: unknown) => {
          if (error instanceof HollwareError) {
            return { code: error.code, message: error.message, fix: error.fix }
          }
          throw error
        },
      )
    for (const [name, input] of calls) answers.push(await answer(name, input))
    for (const [name, input] of calls) {
      if (typeof input['idempotencyKey'] === 'string') answers.push(await answer(name, input))
    }
    for (const key of keys) answers.push(await answer('get_operation', { key }))
    answers.push(await answer('list_operations', {}))
    const told = JSON.stringify(answers)

    expect(
      [
        secret,
        hidden.entry.id,
        note.entry.id,
        String(Reflect.get(Object(asked.review), 'id')),
      ].filter((one) => told.includes(one)),
    ).toEqual([])
    expect(told).toContain(guia.id)
  })
})

describe('a listing under paths that falls back to another locale', () => {
  it('keeps an entry whose translation lies outside the paths, as if it had none', async () => {
    const world = await newWorld(env.DB, 'bounds-fallback')
    await createPost(world, { slug: 'hola', locale: 'es', group: 'hola' })
    await createPost(world, { slug: 'hi', locale: 'en', group: 'hola' })

    const listed = await world.store.listEntries(world.tenant.key, {
      collection: 'blog',
      locale: 'en',
      fallbacks: ['es'],
      view: 'head',
      limit: 10,
      paths: ['hola'],
    })

    expect(listed.entries.map(({ entry }) => [entry.locale, entry.slug])).toEqual([['es', 'hola']])
  })
})
