import { HollwareError } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import type { OperationStamp } from '../../src/ports.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { migrateSite } from '../../src/site/migrate.ts'
import { remoteSiteStore } from '../../src/site/remote.ts'
import { SITE_MIGRATIONS } from '../../src/site/migrations.ts'

const T = '2026-12-10T10:00:00.000Z'
const LATER = '2026-12-11T10:00:00.000Z'

const inD1 = (id: string, definition: string | null) =>
  env.DB.prepare(
    `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, ?2, 3, ?3, ?3)
      ON CONFLICT (id) DO UPDATE SET definition = ?2, version = 4, updated_at = ?4`,
  )
    .bind(id, definition, T, LATER)
    .run()

const under = (grant: string, expiresAt: string): OperationStamp => ({
  id: `opn_${grant}`,
  key: `key_${grant}`,
  name: 'abandon_changeset',
  argsHash: 'hash',
  actor: { kind: 'token', userId: 'usr_agent', tokenId: grant, meta: null },
  identity: { run: null, parent: null, onBehalfOf: null, agent: null },
  at: T,
  grant: {
    id: grant,
    kind: 'delegation',
    agentUserId: 'usr_agent',
    agent: 'translator',
    issuedBy: 'usr_owner',
    intent: null,
    scopes: ['changesets:write'],
    collections: null,
    paths: null,
    expiresAt,
    budget: { operations: null, revisions: null, bytes: null },
    issuedAt: T,
  },
})

const heldBy = (stub: DurableObjectStub<SiteStore>) =>
  runInDurableObject(stub, (_: SiteStore, state) =>
    state.storage.sql
      .exec('SELECT id, definition, version, created_at, updated_at FROM sites')
      .toArray(),
  )

it('holds its site as D1 has it the first time it is asked about it, and answers only about that site', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-held'))
  const asked = (site: string) =>
    runInDurableObject(stub, (store: SiteStore) =>
      store.call('findEntryById', [site, 'ent_none', 'draft'], T),
    )

  await expect(asked('object-held')).rejects.toThrow(
    'There is no site object-held for its store to hold',
  )
  await inD1('object-held', '{"collections":{}}')
  await expect(asked('object-held')).resolves.toEqual({ ok: true, value: null })
  await inD1('object-other', '{"collections":{}}')
  await expect(asked('object-other')).rejects.toThrow('object-held is asked about')
  expect(await heldBy(stub)).toEqual([
    {
      id: 'object-held',
      definition: '{"collections":{}}',
      version: 3,
      created_at: T,
      updated_at: T,
    },
  ])
})

it('refuses a site other than the one it is named for, before it holds any', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-named'))
  await inD1('object-stranger', '{"collections":{}}')

  await expect(
    runInDurableObject(stub, (store: SiteStore) => store.run('object-stranger', [])),
  ).rejects.toThrow('The store named object-named is asked about the site object-stranger')
  expect(await heldBy(stub)).toEqual([])
})

it('answers, without a name, only about the site it holds first', async () => {
  const stub = env.SITES.get(env.SITES.newUniqueId())
  await inD1('object-first', '{"collections":{}}')
  await inD1('object-second', '{"collections":{}}')
  const run = (site: string) => runInDurableObject(stub, (store: SiteStore) => store.run(site, []))

  await run('object-first')
  await expect(run('object-second')).rejects.toThrow(
    'The store of the site object-first is asked about object-second',
  )
  expect((await heldBy(stub)).map((row) => row['id'])).toEqual(['object-first'])
})

it('takes the definition D1 gives a site it holds without one, and keeps its own once it has one', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-defined'))
  const run = () =>
    runInDurableObject(stub, (store: SiteStore) =>
      store.run('object-defined', [{ query: 'SELECT count(*) AS n FROM entries', params: [] }]),
    )
  await inD1('object-defined', null)

  await expect(run()).resolves.toMatchObject([{ columns: ['n'], rows: [[0]] }])
  const undefinedHeld = await heldBy(stub)
  await inD1('object-defined', '{"collections":{"blog":{}}}')
  await run()
  const defined = await heldBy(stub)
  await inD1('object-defined', '{"collections":{"docs":{}}}')
  await run()
  await env.DB.prepare("DELETE FROM sites WHERE id = 'object-defined'").run()
  await expect(run()).resolves.toMatchObject([{ rows: [[0]] }])

  expect(undefinedHeld).toEqual([
    { id: 'object-defined', definition: null, version: 3, created_at: T, updated_at: T },
  ])
  expect(defined).toEqual([
    {
      id: 'object-defined',
      definition: '{"collections":{"blog":{}}}',
      version: 4,
      created_at: T,
      updated_at: LATER,
    },
  ])
  expect(await heldBy(stub)).toEqual(defined)
})

it('builds the schema of a site once, however often it starts', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-schema'))
  const versions = await runInDurableObject(stub, async (_: SiteStore, state) => {
    await migrateSite(state.storage)
    await migrateSite(state.storage)
    return state.storage.sql.exec('SELECT version FROM site_schema').toArray()
  })
  expect(versions).toEqual(SITE_MIGRATIONS.map((_, index) => ({ version: index + 1 })))
  expect(versions).toHaveLength(35)
})

it('hands a refusal of its store to the caller as the HollwareError it was', async () => {
  await inD1('object-refused', '{"collections":{}}')

  const refused = await remoteSiteStore(env.SITES)
    .listEntries('object-refused', {
      collection: 'blog',
      view: 'published',
      limit: 10,
      cursor: 'not-a-cursor',
    })
    .catch((error: unknown) => error)

  expect(refused).toBeInstanceOf(HollwareError)
  expect(refused).toMatchObject({
    code: 'invalid_input',
    message: 'The cursor is not valid for this listing.',
    fix: 'Pass the nextCursor of the previous answer unchanged, to the same operation, or leave cursor out to start from the first page.',
  })
})

it('fences a grant at the time the change commits, the time of the caller plus what passed since it sent the change, and keeps the time it was made', async () => {
  await inD1('object-fence', '{"collections":{}}')
  const stub = env.SITES.get(env.SITES.idFromName('object-fence'))
  const abandon = (operation: OperationStamp, sent: number) =>
    runInDurableObject(stub, async (store: SiteStore) => {
      const answer = await store.call(
        'abandonChangeset',
        ['object-fence', 'chs_none'],
        T,
        operation,
        sent,
      )
      return answer.ok ? 'ok' : answer.refused.code
    })
  const ASECOND_LATER = '2026-12-10T10:00:01.000Z'

  const waited = await abandon(
    under('agt_01M9PRVZEPNMS2XMNAQMBC5N80', ASECOND_LATER),
    Date.now() - 60_000,
  )
  const atOnce = await abandon(under('agt_01M9PRVZEPNMS2XMNAQMBC5N81', ASECOND_LATER), Date.now())
  const made = await runInDurableObject(stub, (_: SiteStore, state) =>
    state.storage.sql.exec('SELECT id, created_at FROM operations ORDER BY id').toArray(),
  )

  expect({ waited, atOnce, made }).toEqual({
    waited: 'unauthorized',
    atOnce: 'ok',
    made: [{ id: 'opn_agt_01M9PRVZEPNMS2XMNAQMBC5N81', created_at: T }],
  })
})

it('sends each change with the time it sent it, so a change delayed on its way is fenced as it commits', async () => {
  await inD1('object-sent', '{"collections":{}}')
  const delayed = new Proxy(env.SITES, {
    get(target, property) {
      if (property === 'idFromName') return (name: string) => target.idFromName(name)
      if (property !== 'get') return undefined
      return (id: DurableObjectId) =>
        new Proxy(target.get(id), {
          get(stub, name) {
            if (name !== 'call') return undefined
            return async (...args: Parameters<SiteStore['call']>) => {
              await new Promise((resolve) => setTimeout(resolve, 1000))
              return stub.call(...args)
            }
          },
        })
    },
  })
  const clock = { now: () => new Date(T) }
  const HALF_A_SECOND_LATER = '2026-12-10T10:00:00.500Z'
  const answer = (store: ReturnType<typeof remoteSiteStore>) =>
    store.abandonChangeset('object-sent', 'chs_none').then(
      () => 'ok',
      (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
    )

  const late = await answer(
    remoteSiteStore(delayed, clock, under('agt_01M9PRVZEPNMS2XMNAQMBC5N90', HALF_A_SECOND_LATER)),
  )
  const prompt = await answer(
    remoteSiteStore(env.SITES, clock, under('agt_01M9PRVZEPNMS2XMNAQMBC5N91', HALF_A_SECOND_LATER)),
  )

  expect({ late, prompt }).toEqual({ late: 'unauthorized', prompt: 'ok' })
})
