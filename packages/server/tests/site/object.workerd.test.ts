import { HollwareError } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import type { ListQuery, OperationStamp } from '../../src/ports.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { migrateSite } from '../../src/site/migrate.ts'
import { remoteSiteStore } from '../../src/site/remote.ts'
import { Transient } from '../../src/ports.ts'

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
  expect(versions).toEqual([
    { version: 38 },
    { version: 39 },
    { version: 40 },
    { version: 41 },
    { version: 42 },
    { version: 43 },
    { version: 44 },
    { version: 45 },
    { version: 46 },
  ])
})

it('refuses to open a store that an older Hollware left before version 38 of its schema', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-schema-old'))
  const refused = await runInDurableObject(stub, async (_: SiteStore, state) => {
    state.storage.sql.exec('DROP TABLE IF EXISTS site_schema')
    state.storage.sql.exec('CREATE TABLE site_schema (version integer PRIMARY KEY NOT NULL)')
    state.storage.sql.exec('INSERT INTO site_schema (version) VALUES (37)')
    return migrateSite(state.storage).then(
      () => 'opened',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
  })
  expect(refused).toBe(
    'The store of this site is at version 37 of its schema, older than 38: upgrade to Hollware 2.2.2, read or write the site once, then upgrade to this version.',
  )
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

it('hands a refusal that passes to the caller as one to retry, and any other as not', async () => {
  await inD1('object-filling', '{"collections":{}}')
  const store = remoteSiteStore(env.SITES)

  const asked = (query: Partial<ListQuery>) =>
    store
      .listEntries('object-filling', {
        collection: 'products',
        view: 'published',
        limit: 10,
        ...query,
      })
      .catch((error: unknown) => [error instanceof Transient, Object(error).message])

  const refused = [
    await asked({ orderBy: { field: 'price', column: 'number', ascending: true } }),
    await asked({ cursor: 'not-a-cursor' }),
  ]

  expect(refused).toEqual([
    [true, 'The index of "price" in "products" is still being filled.'],
    [false, 'The cursor is not valid for this listing.'],
  ])
})

it('fences a grant at the time of its site store as the change commits, whatever time the caller sends, and keeps the time of the operation', async () => {
  await inD1('object-fence', '{"collections":{}}')
  const stub = env.SITES.get(env.SITES.idFromName('object-fence'))
  const EXPIRY = '2026-12-10T10:00:01.000Z'
  const at = (clock: string) =>
    runInDurableObject(stub, (store: SiteStore) => {
      store.clock = { now: () => new Date(clock) }
    })
  const abandon = (grant: string, now: string) =>
    runInDurableObject(stub, async (store: SiteStore) => {
      const answer = await store.call(
        'abandonChangeset',
        ['object-fence', 'chs_none'],
        now,
        under(grant, EXPIRY),
      )
      return answer.ok ? 'ok' : answer.refused.code
    })
  const remote = (grant: string) =>
    remoteSiteStore(env.SITES, { now: () => new Date(T) }, under(grant, EXPIRY))
      .abandonChangeset('object-fence', 'chs_none')
      .then(
        () => 'ok',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

  await at('2026-12-10T10:00:02.000Z')
  const late = await abandon('agt_01M9PRVZEPNMS2XMNAQMBC5N80', T)
  const lateOverRpc = await remote('agt_01M9PRVZEPNMS2XMNAQMBC5N82')
  await at(T)
  const inTime = await abandon('agt_01M9PRVZEPNMS2XMNAQMBC5N81', '2026-12-11T10:00:00.000Z')
  const made = await runInDurableObject(stub, (_: SiteStore, state) =>
    state.storage.sql.exec('SELECT id, created_at FROM operations ORDER BY id').toArray(),
  )

  expect({ late, lateOverRpc, inTime, made }).toEqual({
    late: 'unauthorized',
    lateOverRpc: 'unauthorized',
    inTime: 'ok',
    made: [{ id: 'opn_agt_01M9PRVZEPNMS2XMNAQMBC5N81', created_at: T }],
  })
})
