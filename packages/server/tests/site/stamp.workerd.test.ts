import { HollwareError } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import type { OperationStamp } from '../../src/ports.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { stamped } from '../../src/site/stamp.ts'
import { d1Over, executeIn } from '../../src/site/sql.ts'

const AT = '2026-12-13T10:00:00.000Z'

const stamp = (id: string, key: string): OperationStamp => ({
  id,
  key,
  name: 'update_site',
  argsHash: 'hash',
  actor: { kind: 'token', userId: 'usr_owner', tokenId: 'tok_owner', meta: { name: 'Claude' } },
  identity: { run: 'nightly', parent: 'opn_parent', onBehalfOf: 'usr_person', agent: 'tok_owner' },
  at: AT,
})

const FIRST = 'opn_01M9PRVZEPNMS2XMNAQMBC5N60'
const SECOND = 'opn_01M9PRVZEPNMS2XMNAQMBC5N61'

async function inStore<Result>(
  name: string,
  run: (storage: DurableObjectStorage) => Promise<Result>,
): Promise<Result> {
  const stub = env.SITES.get(env.SITES.idFromName(name))
  return runInDurableObject(stub, async (_: SiteStore, state) => {
    state.storage.sql.exec(
      "INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, '{}', 1, ?2, ?2)",
      name,
      AT,
    )
    return run(state.storage)
  })
}

const rowsOf = (storage: DurableObjectStorage, query: string) => storage.sql.exec(query).toArray()

const stampedDb = (storage: DurableObjectStorage, site: string, operation: OperationStamp) =>
  d1Over(
    stamped(
      async (statements) => executeIn(storage, statements),
      site,
      operation,
      () => AT,
    ),
  )

describe('the stamp of an operation on the batches of a site store', () => {
  it('writes the running receipt in the batch of the write, which sees it as the current operation', async () => {
    const seen = await inStore('stamp-write', async (storage) => {
      const db = stampedDb(storage, 'stamp-write', stamp(FIRST, 'cambiar'))
      const [, during] = await db.batch([
        db.prepare("UPDATE sites SET version = 2, updated_at = '2026-12-13T10:00:01.000Z'"),
        db.prepare('SELECT operation_id FROM sites'),
      ])
      return {
        during: during?.results,
        after: rowsOf(storage, 'SELECT version, operation_id FROM sites'),
        receipts: rowsOf(
          storage,
          `SELECT id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, actor_token_id,
            actor_meta, run, parent_operation_id, on_behalf_of, agent_id, created_at FROM operations`,
        ),
      }
    })

    expect(seen).toEqual({
      during: [{ operation_id: FIRST }],
      after: [{ version: 2, operation_id: null }],
      receipts: [
        {
          id: FIRST,
          key: 'cambiar',
          name: 'update_site',
          args_hash: 'hash',
          state: 'running',
          outcome: null,
          result: null,
          actor_kind: 'token',
          actor_user_id: 'usr_owner',
          actor_token_id: 'tok_owner',
          actor_meta: '{"name":"Claude"}',
          run: 'nightly',
          parent_operation_id: 'opn_parent',
          on_behalf_of: 'usr_person',
          agent_id: 'tok_owner',
          created_at: AT,
        },
      ],
    })
  })

  it('journals a redirect that a write changes under the operation of the write', async () => {
    const journal = await inStore('stamp-redirect', async (storage) => {
      storage.sql.exec(
        `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev,
          created_at, updated_at) VALUES ('ent_a', 'stamp-redirect', 'blog', 'en', 'a', 'a', 'draft', 1, 'rev_a', ?1, ?1)`,
        AT,
      )
      storage.sql.exec(
        `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
          VALUES ('red_a', 'stamp-redirect', 'blog', 'en', 'old', 'old', 'ent_a', ?1, ?1)`,
        AT,
      )
      const db = stampedDb(storage, 'stamp-redirect', stamp(FIRST, 'redirigir'))
      await db.prepare("UPDATE redirects SET from_slug = 'older', from_path = 'older'").run()
      return rowsOf(
        storage,
        "SELECT subject, operation_id FROM production_changes WHERE subject = 'redirect' ORDER BY seq",
      )
    })

    expect(journal).toEqual([
      { subject: 'redirect', operation_id: null },
      { subject: 'redirect', operation_id: FIRST },
    ])
  })

  it('runs a batch that only reads as it is, with no receipt', async () => {
    const seen = await inStore('stamp-read', async (storage) => {
      const db = stampedDb(storage, 'stamp-read', stamp(FIRST, 'leer'))
      const read = await db.prepare('SELECT version FROM sites').all()
      return { read: read.results, receipts: rowsOf(storage, 'SELECT id FROM operations') }
    })

    expect(seen).toEqual({ read: [{ version: 1 }], receipts: [] })
  })

  it('takes the key of a refused operation, which it retires, and refuses one another operation holds, writing nothing', async () => {
    const seen = await inStore('stamp-held', async (storage) => {
      storage.sql.exec(
        `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind, actor_user_id, created_at, updated_at)
          VALUES (?1, 'stamp-held', 'otra', 'update_site', 'hash', 'refused', 'conflict', '{}', 'user', 'usr_owner', ?3, ?3),
                 (?2, 'stamp-held', 'tomada', 'update_site', 'hash', 'running', NULL, NULL, 'user', 'usr_owner', ?3, ?3)`,
        'opn_01M9PRVZEPNMS2XMNAQMBC5N62',
        'opn_01M9PRVZEPNMS2XMNAQMBC5N63',
        AT,
      )
      const retry = stampedDb(storage, 'stamp-held', stamp(FIRST, 'otra'))
      await retry.prepare('UPDATE sites SET version = 2').run()
      const held = stampedDb(storage, 'stamp-held', stamp(SECOND, 'tomada'))
      const refused = await held
        .prepare('UPDATE sites SET version = 3')
        .run()
        .then(
          () => null,
          (error: unknown) => error,
        )
      return {
        refused,
        version: rowsOf(storage, 'SELECT version FROM sites'),
        receipts: rowsOf(storage, 'SELECT id, key, state, retired_at FROM operations ORDER BY id'),
      }
    })

    expect(seen.refused).toBeInstanceOf(HollwareError)
    expect(seen.refused).toMatchObject({
      code: 'conflict',
      message: 'Another change holds the idempotencyKey tomada.',
    })
    expect([seen.version, seen.receipts]).toEqual([
      [{ version: 2 }],
      [
        { id: FIRST, key: 'otra', state: 'running', retired_at: null },
        { id: 'opn_01M9PRVZEPNMS2XMNAQMBC5N62', key: 'otra', state: 'refused', retired_at: AT },
        { id: 'opn_01M9PRVZEPNMS2XMNAQMBC5N63', key: 'tomada', state: 'running', retired_at: null },
      ],
    ])
  })
})
