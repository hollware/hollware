import { HollwareError, newId, OPERATIONS } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { membersOf } from '../../src/auth/members.ts'
import type { Principal } from '../../src/auth/types.ts'
import type { ContentStore, RunDeclaration } from '../../src/ports.ts'
import { inputDigestOf } from '../../src/ops/receipts.ts'
import { previewGrantsOf } from '../../src/preview/grants.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent, ALL_SCOPES, warmUpComark } from './support.ts'
import { START } from './world.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const markdown = (title: string) => `---\ntitle: ${title}\n---\n\nTexto de ${title}.\n`

const draft = (slug: string, idempotencyKey?: string) => ({
  collection: 'help',
  locale: 'es',
  slug,
  markdown: markdown(slug),
  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
})

async function rows<Row>(site: string, query: string): Promise<Row[]> {
  const { results } = await routed(env.DB, site).prepare(query).bind(site).all<Row>()
  return results
}

function withEntries(store: ContentStore, createEntry: ContentStore['createEntry']): ContentStore {
  return { ...store, within: (operation) => ({ ...store.within(operation), createEntry }) }
}

describe('receipts of the operations that change a site', () => {
  it('leave a receipt under a key of its own, which get_operation reads by id and by key', async () => {
    const world = await newHelp('receipt-read')

    const saved = await world.operator.createDraft(draft('pagos'))
    const { receipt, ...answer } = saved
    const id = receipt?.id ?? ''
    const byId = await world.operator.getOperation({ id })
    const byKey = await world.operator.getOperation({ key: id })

    expect(receipt).toEqual({ id: expect.stringMatching(/^opn_/), key: id, replayed: false })
    expect(byId).toEqual({
      outcome: 'ok',
      operation: {
        id,
        key: id,
        name: 'create_draft',
        state: 'succeeded',
        outcome: 'saved',
        actor: world.tenant.userId,
        agent: null,
        onBehalfOf: null,
        run: null,
        parent: null,
        claims: [],
        grant: null,
        inputDigest: expect.stringMatching(/^v1:[0-9a-f]{64}$/),
        resultDigest: expect.stringMatching(/^v1:[0-9a-f]{64}$/),
        createdAt: START,
        updatedAt: START,
        answer: JSON.parse(JSON.stringify(answer)),
      },
    })
    expect(byKey).toEqual(byId)
    expect(await rows(world.tenant.key, 'SELECT operation_id FROM sites WHERE id = ?1')).toEqual([
      { operation_id: null },
    ])
  })

  it('answer not_found for a receipt of no operation, and invalid_input without exactly one of id and key', async () => {
    const world = await newHelp('receipt-missing')

    expect(await world.operator.getOperation({ key: 'nunca' })).toEqual({ outcome: 'not_found' })
    await expect(world.operator.getOperation({})).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(
      world.operator.getOperation({ id: 'opn_01M9PRVZEPNMS2XMNAQMBC5N63', key: 'nunca' }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('repeat the first answer to a retry with the same key and input, and refuse the key with another input', async () => {
    const world = await newHelp('receipt-replay')

    const first = await world.operator.createDraft(draft('pagos', 'alta-pagos'))
    const again = await world.operator.createDraft(draft('pagos', 'alta-pagos'))
    const other = world.operator.createDraft(draft('envios', 'alta-pagos'))

    expect(first.receipt).toEqual({
      id: expect.stringMatching(/^opn_/),
      key: 'alta-pagos',
      replayed: false,
    })
    expect(again).toEqual({ ...first, receipt: { ...first.receipt, replayed: true } })
    expect(await world.operator.getOperation({ id: first.receipt?.id ?? '' })).toMatchObject({
      outcome: 'ok',
      operation: { key: 'alta-pagos', state: 'succeeded' },
    })
    await expect(other).rejects.toMatchObject({ code: 'conflict' })
    expect(
      await rows(world.tenant.key, 'SELECT slug FROM entries WHERE site_id = ?1 ORDER BY slug'),
    ).toEqual([{ slug: 'pagos' }])
  })

  it('run again a retry of a refused answer, under a new receipt of the same key, and keep the refused attempt', async () => {
    const world = await newHelp('receipt-refused')
    const entry = await world.page('pagos')
    const stale = {
      id: entry.id,
      version: entry.version + 1,
      markdown: markdown('Pagos'),
      idempotencyKey: 'editar-pagos',
    }

    const refused = await world.operator.updateDraft(stale)
    const kept = await world.operator.getOperation({ key: 'editar-pagos' })
    const retried = await world.operator.updateDraft(stale)
    const listed = await world.operator.listOperations({ name: 'update_draft' })

    expect([refused.outcome, kept.operation?.state, kept.operation?.outcome]).toEqual([
      'conflict',
      'refused',
      'conflict',
    ])
    expect(retried.receipt?.replayed).toBe(false)
    expect(retried.receipt?.id).not.toBe(refused.receipt?.id)
    expect(listed.operations.map((operation) => [operation.id, operation.state])).toEqual([
      [retried.receipt?.id, 'refused'],
      [refused.receipt?.id, 'refused'],
    ])
  })

  it('record a thrown error as failed, and run a retry of it again', async () => {
    const world = await newHelp('receipt-failed')
    const failing = withEntries(world.plain, () =>
      Promise.reject(new HollwareError('unavailable', 'The store is down.', 'Try again.')),
    )
    const broken = agent(world.context({ principal: world.person, receipts: true }, failing))

    await expect(broken.createDraft(draft('pagos', 'alta'))).rejects.toMatchObject({
      code: 'unavailable',
    })
    const failed = await world.operator.getOperation({ key: 'alta' })
    const retried = await world.operator.createDraft(draft('pagos', 'alta'))

    expect(failed.operation).toMatchObject({
      state: 'failed',
      outcome: 'unavailable',
      answer: { code: 'unavailable', message: 'The store is down.', fix: 'Try again.' },
    })
    expect([retried.outcome, retried.receipt?.replayed]).toEqual(['saved', false])
  })

  it('keep when an operation began and when it answered', async () => {
    const world = await newHelp('receipt-times')
    const later: ContentStore = {
      ...world.plain,
      settleOperation: async (...args) => {
        world.time.set('2026-10-13T10:00:05.000Z')
        return world.plain.settleOperation(...args)
      },
    }
    const slow = agent(world.context({ principal: world.person, receipts: true }, later))

    await slow.createDraft(draft('pagos', 'despacio'))

    expect((await world.operator.getOperation({ key: 'despacio' })).operation).toMatchObject({
      createdAt: START,
      updatedAt: '2026-10-13T10:00:05.000Z',
    })
  })

  it('refuse the key of one operation for another with the same input', async () => {
    const world = await newHelp('receipt-name', undefined, 'https://help.example')
    const entry = await world.page('pagos')
    const same = { id: entry.id, idempotencyKey: 'pagos-una-vez' }

    const previewer = agent({
      ...world.context({ principal: world.person, receipts: true }),
      previews: previewGrantsOf(env.DB, world.time.clock, 'a-secret-of-thirty-two-characters!'),
    })
    const previewed = await previewer.previewEntry(same)
    const other = world.operator.restoreEntry(same)

    expect(previewed.outcome).toBe('ok')
    await expect(other).rejects.toMatchObject({ code: 'conflict' })
  })

  it('record as failed an operation that wrote and then broke off, and an error of no code as internal', async () => {
    const world = await newHelp('receipt-wrote')
    const afterWriting: ContentStore = {
      ...world.plain,
      within: (operation) => {
        const inner = world.plain.within(operation)
        return {
          ...inner,
          createEntry: async (...args) => {
            await inner.createEntry(...args)
            throw new HollwareError('unavailable', 'The answer was lost.', 'Try again.')
          },
        }
      },
    }
    const plain = withEntries(world.plain, () => Promise.reject(new Error('disk full')))
    const as = (store: ContentStore) =>
      agent(world.context({ principal: world.person, receipts: true }, store))

    const wrote = await as(afterWriting)
      .createDraft(draft('pagos', 'escrita'))
      .then(
        () => null,
        (error: unknown) => error,
      )
    const internal = await as(plain)
      .createDraft(draft('envios', 'interna'))
      .then(
        () => null,
        (error: unknown) => error,
      )

    expect(wrote).toMatchObject({ code: 'unavailable', message: 'The answer was lost.' })
    expect((await world.operator.getOperation({ key: 'escrita' })).operation).toMatchObject({
      state: 'failed',
      outcome: 'unavailable',
    })
    expect(internal).toMatchObject({ message: 'disk full' })
    expect((await world.operator.getOperation({ key: 'interna' })).operation).toMatchObject({
      state: 'failed',
      outcome: 'internal',
      answer: { code: 'internal' },
    })
  })

  it('wait for an operation of the same key that wrote and has not answered yet, and answer what it answered', async () => {
    const world = await newHelp('receipt-running')
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = () => {}
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    const slow = (store: ContentStore): ContentStore => ({
      ...store,
      settleOperation: async (...args) => {
        started()
        await held
        return store.settleOperation(...args)
      },
    })
    const first = agent(
      world.context({ principal: world.person, receipts: true }, slow(world.plain)),
    )

    const firstCall = first.createDraft(draft('pagos', 'lento'))
    await running
    const second = world.operator.createDraft(draft('pagos', 'lento'))
    await new Promise((resolve) => setTimeout(resolve, 120))
    release()
    const [one, two] = await Promise.all([firstCall, second])

    expect(two).toEqual({ ...one, receipt: { ...one.receipt, replayed: true } })
  })

  it('refuse a retry while an operation of the same key has not answered for three seconds', async () => {
    const world = await newHelp('receipt-stuck')
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = () => {}
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    const stuck: ContentStore = {
      ...world.plain,
      settleOperation: async (...args) => {
        started()
        await held
        return world.plain.settleOperation(...args)
      },
    }
    const first = agent(world.context({ principal: world.person, receipts: true }, stuck))

    const firstCall = first.createDraft(draft('pagos', 'atascado'))
    await running
    const second = await world.operator.createDraft(draft('pagos', 'atascado')).then(
      () => null,
      (error: unknown) => error,
    )
    release()
    await firstCall

    expect(second).toMatchObject({
      code: 'conflict',
      message: 'The change named by the idempotencyKey atascado is still running.',
    })
  })

  it('answer what the holder of the key answered when a retry that wrote nothing settles after it', async () => {
    const world = await newHelp('receipt-settle-late')
    const entry = await world.page('pagos')
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = () => {}
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    const late: ContentStore = {
      ...world.plain,
      within: (operation) => {
        const inner = world.plain.within(operation)
        return {
          ...inner,
          findEntryById: async (...args) => {
            started()
            await held
            return inner.findEntryById(...args)
          },
        }
      },
    }
    const edit = {
      id: entry.id,
      version: entry.version,
      markdown: markdown('Pagos'),
      idempotencyKey: 'editar',
    }

    const second = agent(
      world.context({ principal: world.person, receipts: true }, late),
    ).updateDraft(edit)
    await reading
    const first = await world.operator.updateDraft(edit)
    release()

    expect(await second).toEqual({ ...first, receipt: { ...first.receipt, replayed: true } })
  })

  it('settle no receipt under a key another operation holds, and say so', async () => {
    const world = await newHelp('receipt-settle-held')
    const site = world.tenant.key
    await routed(env.DB, site)
      .prepare(
        `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind, actor_user_id, created_at, updated_at)
          VALUES ('opn_01M9PRVZEPNMS2XMNAQMBC5N60', ?1, 'tomada', 'rollback_release', 'h', 'running', 'user', ?2, ?3, ?3)`,
      )
      .bind(site, world.tenant.userId, START)
      .run()

    const settled = await world.plain.settleOperation(site, {
      id: 'opn_01M9PRVZEPNMS2XMNAQMBC5N61',
      key: 'tomada',
      name: 'rollback_release',
      argsHash: 'h',
      actor: { kind: 'user', userId: world.tenant.userId, tokenId: null, meta: null },
      identity: { run: null, parent: null, onBehalfOf: null, agent: null },
      at: START,
      state: 'refused',
      outcome: 'conflict',
      result: { outcome: 'conflict' },
    })

    expect(settled).toBe(false)
    expect(await rows(site, 'SELECT id, state FROM operations WHERE site_id = ?1')).toEqual([
      { id: 'opn_01M9PRVZEPNMS2XMNAQMBC5N60', state: 'running' },
    ])
  })

  it('list newest first, by pages, and by the name of the operation', async () => {
    const world = await newHelp('receipt-list')
    const ids: string[] = []
    for (const slug of ['pagos', 'envios', 'cambios']) {
      const saved = await world.operator.createDraft(draft(slug))
      ids.push(saved.receipt?.id ?? '')
    }
    const entry = await world.current('pagos')
    const published = await world.operator.publish({ id: entry.id, version: entry.version })

    const first = await world.operator.listOperations({ limit: 2 })
    const rest = await world.operator.listOperations({ limit: 2, cursor: first.nextCursor ?? '' })
    const publishes = await world.operator.listOperations({ name: 'publish' })

    expect([...first.operations, ...rest.operations].map((operation) => operation.id)).toEqual(
      [...ids, published.receipt?.id ?? ''].sort((one, other) => other.localeCompare(one)),
    )
    expect([first.nextCursor, rest.nextCursor]).toEqual([first.operations[1]?.id, null])
    expect(publishes.operations.map((operation) => operation.name)).toEqual(['publish'])
  })

  it('point the publication and the journal of production at the operation that wrote them', async () => {
    const world = await newHelp('receipt-journal')
    const entry = await world.page('pagos')

    const published = await world.operator.publish({ id: entry.id, version: entry.version })
    const away = await world.operator.moveEntry({
      id: entry.id,
      version: published.entry?.version ?? 0,
      slug: 'cobros',
    })
    const back = await world.operator.moveEntry({
      id: entry.id,
      version: away.entry?.version ?? 0,
      slug: 'pagos',
    })

    expect(
      await rows(world.tenant.key, 'SELECT operation_id FROM publications WHERE site_id = ?1'),
    ).toEqual([{ operation_id: published.receipt?.id }])
    expect(
      await rows(
        world.tenant.key,
        'SELECT subject, before IS NULL AS born, after IS NULL AS gone, operation_id FROM production_changes WHERE site_id = ?1 ORDER BY seq',
      ),
    ).toEqual([
      { subject: 'entry', born: 0, gone: 0, operation_id: published.receipt?.id },
      { subject: 'redirect', born: 1, gone: 0, operation_id: away.receipt?.id },
      { subject: 'entry', born: 0, gone: 0, operation_id: away.receipt?.id },
      { subject: 'redirect', born: 0, gone: 1, operation_id: back.receipt?.id },
      { subject: 'redirect', born: 1, gone: 0, operation_id: back.receipt?.id },
      { subject: 'entry', born: 0, gone: 0, operation_id: back.receipt?.id },
    ])
  })

  it('leave no receipt for a change of an agent with no receipts, and no reads at all', async () => {
    const world = await newHelp('receipt-none')

    await world.writer.createDraft(draft('pagos'))
    await world.operator.listEntries({ collection: 'help', locale: 'es' })

    expect(await rows(world.tenant.key, 'SELECT id FROM operations WHERE site_id = ?1')).toEqual([])
  })
})

describe('the run of an operation', () => {
  const declared = (over: Partial<RunDeclaration>): RunDeclaration => ({
    run: null,
    parent: null,
    onBehalfOf: null,
    ...over,
  })

  async function agentMember(site: string): Promise<string> {
    const userId = newId('usr')
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, role, kind, created_at, updated_at) VALUES (?1, 'Executor', 'editor', 'agent', ?2, ?2)",
      ).bind(userId, START),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
      ).bind(newId('mbr'), site, userId, START),
    ])
    return userId
  }

  it('keeps the run, parent and person its client declared and the agent it ran as, which list_operations filters by run', async () => {
    const world = await newHelp('run-kept')
    const members = membersOf(env.DB)
    const first = await world.operator.createDraft(draft('pagos'))
    const parent = first.receipt?.id ?? ''
    const inRun = agent(
      world.context({
        receipts: true,
        members,
        run: declared({ run: 'campana-verano', parent, onBehalfOf: world.tenant.userId }),
      }),
    )
    const elsewhere = agent(
      world.context({ receipts: true, members, run: declared({ run: 'otra' }) }),
    )

    const second = await inRun.createDraft(draft('envios'))
    await elsewhere.createDraft(draft('cambios'))
    const third = await inRun.createDraft(draft('devoluciones'))
    const stale = await inRun.updateDraft({
      id: third.entry?.id ?? '',
      version: 9,
      markdown: markdown('devoluciones'),
    })
    const listed = await world.operator.listOperations({ run: 'campana-verano' })
    const identities = await Promise.all(
      [second, stale].map(
        async ({ receipt }) =>
          (await world.operator.getOperation({ id: receipt?.id ?? '' })).operation,
      ),
    )

    expect(stale.outcome).toBe('conflict')
    expect(identities).toEqual(
      [second, stale].map(() =>
        expect.objectContaining({
          actor: world.tenant.userId,
          agent: world.tenant.tokenId,
          onBehalfOf: world.tenant.userId,
          run: 'campana-verano',
          parent,
        }),
      ),
    )
    expect(listed.operations.map((operation) => operation.id)).toEqual([
      stale.receipt?.id,
      third.receipt?.id,
      second.receipt?.id,
    ])
    expect((await world.operator.getOperation({ id: parent })).operation).toMatchObject({
      agent: null,
      onBehalfOf: null,
      run: null,
      parent: null,
    })
  })

  it('names as its agent the agent of a grant and the app a person allowed, and none for the person of the admin', async () => {
    const world = await newHelp('run-agents')
    const as = (principal: Principal) => agent(world.context({ principal, receipts: true }))
    const site = world.tenant.key
    const userId = world.tenant.userId

    await as({
      kind: 'token',
      userId,
      tokenId: 'agt_01M9PRVZEPNMS2XMNAQMBC5N60',
      site,
      scopes: ALL_SCOPES,
      agent: { name: 'translator', review: null },
    }).createDraft(draft('traducida'))
    await as({
      kind: 'oauth',
      userId,
      clientId: 'https://claude.example/oauth/client.json',
      site,
      scopes: ALL_SCOPES,
    }).createDraft(draft('permitida'))
    await world.operator.createDraft(draft('admin'))

    expect(
      (await world.operator.listOperations({})).operations.map((operation) => operation.agent),
    ).toEqual([null, 'https://claude.example/oauth/client.json', 'translator'])
  })

  it('refuses a parent of another site, and on behalf of an agent, of no member or unchecked, and writes nothing', async () => {
    const world = await newHelp('run-refused')
    const other = await newHelp('run-other')
    const members = membersOf(env.DB)
    const foreign = (await other.operator.createDraft(draft('ajena'))).receipt?.id ?? ''
    const executor = await agentMember(world.tenant.key)
    const outsider = (await newHelp('run-outsider')).tenant.userId
    const attempt = (run: RunDeclaration, checked = true) =>
      agent(
        world.context({
          principal: world.person,
          receipts: true,
          run,
          ...(checked ? { members } : {}),
        }),
      )
        .createDraft(draft('pagos', 'intento'))
        .then(
          () => null,
          (error: unknown) => error,
        )

    const answers = [
      await attempt(declared({ parent: foreign })),
      await attempt(declared({ onBehalfOf: executor })),
      await attempt(declared({ onBehalfOf: outsider })),
      await attempt(declared({ onBehalfOf: world.tenant.userId }), false),
    ]

    expect(answers).toEqual([
      expect.objectContaining({
        code: 'invalid_input',
        message: `The parent operation ${foreign} is no operation of this site.`,
      }),
      ...[executor, outsider, world.tenant.userId].map((id) =>
        expect.objectContaining({
          code: 'invalid_input',
          message: `${id} is no person among the members of this site: a change is made on behalf of one.`,
        }),
      ),
    ])
    expect(await rows(world.tenant.key, 'SELECT id FROM operations WHERE site_id = ?1')).toEqual([])
    expect(await rows(world.tenant.key, 'SELECT id FROM entries WHERE site_id = ?1')).toEqual([])
    expect(await attempt(declared({ onBehalfOf: world.tenant.userId }))).toBeNull()
  })
})

const MODEL = { name: 'claude-opus', version: '5.5' }

const claiming: RunDeclaration = { run: null, parent: null, onBehalfOf: null, model: MODEL }

describe('the provenance of a receipt', () => {
  it('digests its input and its answer, as v1: and the SHA-256 of their canonical JSON', async () => {
    const world = await newHelp('receipt-digests')

    await world.operator.createDraft(draft('pagos', 'firma'))
    const read = await world.operator.getOperation({ key: 'firma' })
    const listed = await world.operator.listOperations({})

    expect(read.operation?.inputDigest).toBe(
      'v1:2916afcc4e82a6319db33b2f198aee0109b02951e6ae19c766502263201e83ce',
    )
    expect(read.operation?.resultDigest).toMatch(/^v1:[0-9a-f]{64}$/)
    expect(listed.operations[0]).toMatchObject({
      inputDigest: read.operation?.inputDigest,
      resultDigest: read.operation?.resultDigest,
    })
  })

  it('digests the error of a failed operation as its answer, and leaves a receipt of before without an input digest', async () => {
    const world = await newHelp('receipt-digest-failed')
    const failing = withEntries(world.plain, () =>
      Promise.reject(new HollwareError('unavailable', 'The store is down.', 'Try again.')),
    )
    const broken = agent(world.context({ principal: world.person, receipts: true }, failing))
    await routed(env.DB, world.tenant.key)
      .prepare(
        `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, created_at, updated_at)
          VALUES ('opn_01M9PRVZEPNMS2XMNAQMBC5N60', ?1, 'antes', 'create_draft', 'ab12', 'succeeded', 'saved', '{}', 'user', ?2, ?3, ?3)`,
      )
      .bind(world.tenant.key, world.tenant.userId, START)
      .run()

    await expect(broken.createDraft(draft('pagos', 'caida'))).rejects.toMatchObject({
      code: 'unavailable',
    })

    expect((await world.operator.getOperation({ key: 'caida' })).operation?.resultDigest).toBe(
      'v1:d81f386173bb9aa4bb23d4caed28cbb7e9907b61eb5d25da45fe6e74f984119f',
    )
    expect((await world.operator.getOperation({ key: 'antes' })).operation).toMatchObject({
      inputDigest: null,
      resultDigest: null,
      claims: [],
    })
  })

  it('leaves the secrets of an input out of its digest', async () => {
    const connect = OPERATIONS.find((operation) => operation.name === 'connect_analytics')
    const input = { provider: 'plausible', settings: { site: 'help.example' } }

    const withSecret = await inputDigestOf(
      { name: 'connect_analytics', secrets: connect?.secrets ?? [] },
      { ...input, credential: 'pl_s3cret' },
    )

    expect(withSecret).toBe('v1:9ac381ef3bff9b27aaf0f0c421e690a96344f0bee94d0c07f3254dcf21982abd')
    expect(await inputDigestOf({ name: 'connect_analytics' }, input)).toBe(withSecret)
    expect(
      await inputDigestOf({ name: 'connect_analytics' }, { ...input, credential: 'pl_s3cret' }),
    ).not.toBe(withSecret)
  })

  it('records the model its client claimed, with the token, app or grant that asserted it', async () => {
    const world = await newHelp('receipt-claims')
    const grant: Principal = {
      kind: 'token',
      userId: world.tenant.userId,
      tokenId: 'agt_01M9PRVZEPNMS2XMNAQMBC5N60',
      site: world.tenant.key,
      scopes: ALL_SCOPES,
      agent: { name: 'translator', review: null },
    }
    const as = (principal: Principal | undefined) =>
      agent(
        world.context({
          ...(principal === undefined ? {} : { principal }),
          receipts: true,
          run: claiming,
        }),
      )

    await as(undefined).createDraft(draft('pagos', 'con-token'))
    await as(world.person).createDraft(draft('envios', 'con-app'))
    await as(grant).createDraft(draft('cambios', 'con-grant'))
    const claims = async (key: string) =>
      (await world.operator.getOperation({ key })).operation?.claims

    expect(await claims('con-token')).toEqual([
      { type: 'model', ...MODEL, issuer: `token:${world.tenant.tokenId}` },
    ])
    expect(await claims('con-app')).toEqual([
      { type: 'model', ...MODEL, issuer: 'oauth:https://hollware.test/admin/oauth-client.json' },
    ])
    expect(await claims('con-grant')).toEqual([
      { type: 'model', ...MODEL, issuer: 'grant:agt_01M9PRVZEPNMS2XMNAQMBC5N60' },
    ])
  })

  it('keeps the claim on the receipt of an operation that failed before it wrote', async () => {
    const world = await newHelp('receipt-claims-failed')
    const failing = withEntries(world.plain, () =>
      Promise.reject(new HollwareError('unavailable', 'The store is down.', 'Try again.')),
    )
    const broken = agent(world.context({ receipts: true, run: claiming }, failing))

    await expect(broken.createDraft(draft('pagos', 'sin-escribir'))).rejects.toMatchObject({
      code: 'unavailable',
    })

    expect((await world.operator.getOperation({ key: 'sin-escribir' })).operation).toMatchObject({
      state: 'failed',
      claims: [{ type: 'model', ...MODEL, issuer: `token:${world.tenant.tokenId}` }],
    })
  })

  type World = Awaited<ReturnType<typeof newHelp>>
  const tokenOf = (world: World, tokenId: string): Principal => ({
    kind: 'token',
    userId: world.tenant.userId,
    tokenId,
    site: world.tenant.key,
    scopes: ALL_SCOPES,
  })

  it.each([
    [
      'the app of the same person, after a token',
      'app',
      (world: World) => tokenOf(world, world.tenant.tokenId),
      (world: World) => world.person,
    ],
    [
      'another token of the same person',
      'token',
      (world: World) => tokenOf(world, world.tenant.tokenId),
      (world: World) => tokenOf(world, 'tok_01M9PRVZEPNMS2XMNAQMBC5N61'),
    ],
    [
      'another person through the same app',
      'person',
      (world: World) => world.person,
      (world: World): Principal => ({
        ...world.person,
        kind: 'oauth',
        userId: 'usr_01M9PRVZEPNMS2XMNAQMBC5N61',
      }),
    ],
    [
      'the same person through another app',
      'client',
      (world: World) => world.person,
      (world: World): Principal => ({
        ...world.person,
        kind: 'oauth',
        clientId: 'https://other.example/client.json',
      }),
    ],
  ] as const)(
    'never replays to %s the receipt another principal made under the same key and input, and writes nothing',
    async (_, label, maker, other) => {
      const world = await newHelp(`receipt-principal-${label}`)
      const as = (principal: Principal | undefined) =>
        agent(world.context({ receipts: true, ...(principal === undefined ? {} : { principal }) }))

      const first = await as(maker(world)).createDraft(draft('pagos', 'compartida'))
      const refused = await as(other(world))
        .createDraft(draft('pagos', 'compartida'))
        .then(
          () => null,
          (error: unknown) => error,
        )

      expect(first.outcome).toBe('saved')
      expect(refused).toMatchObject({
        code: 'conflict',
        message: 'The idempotencyKey compartida names a change another principal made.',
      })
      expect(await rows(world.tenant.key, 'SELECT key FROM operations WHERE site_id = ?1')).toEqual(
        [{ key: 'compartida' }],
      )
    },
  )

  it('replays to the principal that made it', async () => {
    const world = await newHelp('receipt-same-principal')

    const first = await world.operator.createDraft(draft('pagos', 'propia'))
    const again = await world.operator.createDraft(draft('pagos', 'propia'))

    expect(again).toEqual({ ...first, receipt: { ...first.receipt, replayed: true } })
  })
})
