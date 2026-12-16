import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import type { GrantRecord, OperationStamp } from '../../src/ports.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { stamped } from '../../src/site/stamp.ts'
import { d1Over, executeIn } from '../../src/site/sql.ts'

const AT = '2026-12-13T10:00:00.000Z'

const AGENT = 'usr_agent'

const HASH = 'a'.repeat(64)

const REVIEW: GrantRecord = {
  id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N60',
  kind: 'changeset_review',
  agentUserId: AGENT,
  agent: 'reviewer',
  issuedBy: 'usr_owner',
  intent: 'Review the ChangeSet',
  scopes: ['content:read', 'review:read', 'review:comment'],
  expiresAt: '2026-12-14T10:00:00.000Z',
  budget: { operations: null, revisions: null, bytes: null },
  issuedAt: AT,
  target: {
    changeset: 'chs_open',
    review: 'rvw_open',
    generation: 1,
    hash: HASH,
    snapshot: HASH,
  },
}

let made = 0

function opId(): string {
  made += 1
  return `opn_01M9PRVZEPNMS2XMNAQMC${String(made).padStart(3, '0')}`
}

function under(grant: GrantRecord | undefined, id: string, name: string): OperationStamp {
  return {
    id,
    key: id,
    name,
    argsHash: 'hash',
    actor: {
      kind: 'token',
      userId: grant === undefined ? 'usr_owner' : AGENT,
      tokenId: grant?.id ?? 'tok_owner',
      meta: null,
    },
    identity: {
      run: null,
      parent: null,
      onBehalfOf: grant?.issuedBy ?? null,
      agent: grant?.agent ?? null,
    },
    at: AT,
    ...(grant === undefined ? {} : { grant }),
  }
}

const SEED = [
  `INSERT INTO changesets (id, site_id, title, status, generation, actor_kind, actor_user_id, created_at, updated_at) VALUES
    ('chs_open', ?1, 'Open', 'open', 1, 'user', 'usr_owner', ?2, ?2),
    ('chs_other', ?1, 'Other', 'open', 1, 'user', 'usr_owner', ?2, ?2),
    ('chs_mine', ?1, 'Mine', 'open', 1, 'token', 'usr_agent', ?2, ?2)`,
  `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, created_at, updated_at) VALUES
    ('ent_a', ?1, 'guides', 'en', 'a', 'a', 'draft', 1, 'rev_a', ?2, ?2)`,
]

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
    for (const statement of SEED) state.storage.sql.exec(statement, name, AT)
    return run(state.storage)
  })
}

function writer(storage: DurableObjectStorage, site: string) {
  return async (query: string, grant?: GrantRecord, name = 'update_draft', id = opId()) => {
    const db = d1Over(
      stamped(
        async (statements) => executeIn(storage, statements),
        site,
        under(grant, id, name),
        () => AT,
      ),
    )
    try {
      await db.prepare(query.replaceAll('?site', `'${site}'`)).run()
      return 'ok'
    } catch (error) {
      return /hollware: [\w ]+|append-only: [\w ,]+/.exec(String(error))?.[0] ?? String(error)
    }
  }
}

const EVIDENCE = (id: string, changeset: string, generation: number, hash: string) =>
  `INSERT INTO changeset_evidence (id, site_id, changeset_id, generation, hash, activation_seq,
    definition_version, build, "check", verdict, findings, coverage, complete, operation_id,
    producer_kind, producer_user_id, created_at, updated_at)
  SELECT '${id}', ?site, '${changeset}', ${generation}, '${hash}', 0, 1, '{}', 'links', 'pass',
    '[]', '[]', 1, s.operation_id, 'agent', 'usr_agent', '${AT}', '${AT}'
  FROM sites AS s WHERE s.id = ?site`

const ITEM = (id: string, changeset: string) =>
  `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, slug, slug_path, created_at, updated_at)
  VALUES ('${id}', ?site, '${changeset}', 'ent_a', 1, 'a', 'a', '${AT}', '${AT}')`

describe('the evidence a site store records on a ChangeSet', () => {
  it('records evidence under a grant only when it is a review grant of that ChangeSet at that generation and hash', async () => {
    const seen = await inStore('evidence-fence', async (storage) => {
      const write = writer(storage, 'evidence-fence')
      return {
        person: await write(EVIDENCE('evd_person', 'chs_open', 1, HASH)),
        review: await write(EVIDENCE('evd_review', 'chs_open', 1, HASH), REVIEW),
        generation: await write(EVIDENCE('evd_generation', 'chs_open', 2, HASH), {
          ...REVIEW,
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N61',
        }),
        hash: await write(EVIDENCE('evd_hash', 'chs_open', 1, 'b'.repeat(64)), {
          ...REVIEW,
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N62',
        }),
        other: await write(EVIDENCE('evd_other', 'chs_other', 1, HASH), {
          ...REVIEW,
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N63',
        }),
        delegation: await write(EVIDENCE('evd_delegation', 'chs_open', 1, HASH), {
          ...REVIEW,
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N64',
          kind: 'delegation',
          scopes: ['changesets:write', 'review:comment'],
          target: undefined,
        }),
        event: await write(EVIDENCE('evd_event', 'chs_open', 1, HASH), {
          ...REVIEW,
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N65',
          kind: 'event',
          target: undefined,
        }),
        kept: storage.sql
          .exec('SELECT id, producer_grant_id FROM changeset_evidence ORDER BY id')
          .toArray(),
      }
    })

    expect(seen).toEqual({
      person: 'ok',
      review: 'ok',
      generation: 'hollware: outside_grant',
      hash: 'hollware: outside_grant',
      other: 'hollware: outside_grant',
      delegation: 'hollware: outside_grant',
      event: 'hollware: outside_grant',
      kept: [
        { id: 'evd_person', producer_grant_id: null },
        { id: 'evd_review', producer_grant_id: null },
      ],
    })
  })

  it('keeps evidence and who changed a ChangeSet as they were recorded, but for the anonymization of a person', async () => {
    const seen = await inStore('evidence-append', async (storage) => {
      const write = writer(storage, 'evidence-append')
      const sql = (query: string) => {
        try {
          storage.sql.exec(query)
          return 'ok'
        } catch (error) {
          return /append-only: [\w ,]+/.exec(String(error))?.[0] ?? String(error)
        }
      }
      await write(EVIDENCE('evd_kept', 'chs_open', 1, HASH))
      await write(ITEM('chi_1', 'chs_open'))
      const before = {
        verdict: sql("UPDATE changeset_evidence SET verdict = 'fail'"),
        digest: sql(`UPDATE changeset_evidence SET digest = '${'d'.repeat(64)}'`),
        producer: sql("UPDATE changeset_evidence SET producer_user_id = 'usr_someone'"),
        evidence: sql('DELETE FROM changeset_evidence'),
        actor: sql("UPDATE changeset_contributors SET actor_user_id = 'usr_someone'"),
        former: sql(
          "UPDATE changeset_contributors SET actor_user_id = 'usr_00000000000000000000000000', actor_token_id = NULL",
        ),
        contributor: sql('DELETE FROM changeset_contributors'),
      }
      storage.sql.exec(
        "INSERT INTO anonymizations (id, site_id, user_id, created_at, updated_at) VALUES ('ano_1', 'evidence-append', 'usr_owner', ?1, ?1), ('ano_2', 'evidence-append', 'usr_agent', ?1, ?1)",
        AT,
      )
      const after = {
        someone: sql(
          "UPDATE changeset_contributors SET actor_user_id = 'usr_someone', actor_token_id = NULL WHERE actor_user_id = 'usr_owner'",
        ),
        claimed: sql("UPDATE changeset_evidence SET claims = '[]'"),
        former: sql(
          "UPDATE changeset_contributors SET actor_user_id = 'usr_00000000000000000000000000', actor_token_id = NULL WHERE actor_user_id = 'usr_owner'",
        ),
        producer: sql(
          "UPDATE changeset_evidence SET producer_user_id = 'usr_00000000000000000000000000', claims = NULL",
        ),
        verdict: sql("UPDATE changeset_evidence SET verdict = 'fail'"),
      }
      return {
        before,
        after,
        rows: storage.sql
          .exec(
            "SELECT actor_user_id, actor_token_id FROM changeset_contributors WHERE changeset_id = 'chs_open' ORDER BY rowid",
          )
          .toArray(),
      }
    })

    expect(seen).toEqual({
      before: {
        verdict: 'append-only: evidence is never changed',
        digest: 'append-only: evidence is never changed',
        producer: 'append-only: evidence is never changed',
        evidence: 'append-only: evidence is never deleted',
        actor: 'append-only: who changed a ChangeSet is never changed',
        former: 'append-only: who changed a ChangeSet is never changed',
        contributor: 'append-only: who changed a ChangeSet is never deleted',
      },
      after: {
        someone: 'append-only: who changed a ChangeSet is never changed',
        claimed: 'append-only: evidence is never changed',
        former: 'ok',
        producer: 'ok',
        verdict: 'append-only: evidence is never changed',
      },
      rows: [
        { actor_user_id: null, actor_token_id: null },
        { actor_user_id: 'usr_00000000000000000000000000', actor_token_id: null },
      ],
    })
  })

  it('records who changed a ChangeSet once per operation from the operation the change ran as, with its grant and the person it acted for, and one unknown for the changes without an operation', async () => {
    let operations: unknown[] = []
    const seen = await inStore('evidence-contributors', async (storage) => {
      const write = writer(storage, 'evidence-contributors')
      const delegated: GrantRecord = {
        ...REVIEW,
        id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N66',
        kind: 'delegation',
        scopes: ['changesets:write'],
        target: undefined,
      }
      const twice = opId()
      await write(ITEM('chi_1', 'chs_mine'), undefined, 'update_draft', twice)
      await write(
        "UPDATE changeset_items SET version = 2 WHERE id = 'chi_1'",
        undefined,
        'update_draft',
        twice,
      )
      await write(
        "UPDATE changeset_items SET version = 3 WHERE id = 'chi_1'",
        delegated,
        'rebase_changeset',
      )
      storage.sql.exec("UPDATE changeset_items SET version = 4 WHERE id = 'chi_1'")
      await write("DELETE FROM changeset_items WHERE id = 'chi_1'", undefined, 'discard_item')
      await write(
        `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
          VALUES ('chv_1', ?site, 'chs_mine', '["styleGuide"]', '"Short."', '${AT}', '${AT}')`,
        undefined,
        'update_site',
      )
      await write(
        `UPDATE changeset_versions SET value = '"Shorter."' WHERE id = 'chv_1'`,
        undefined,
        'set_menu',
      )
      await write("DELETE FROM changeset_versions WHERE id = 'chv_1'", undefined, 'delete_menu')
      await write(
        `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
          VALUES ('crv_1', ?site, 'chs_mine', 1, 'h', 'pending', 'usr_owner', '${AT}', '${AT}')`,
        undefined,
        'request_review',
      )
      await write(
        `INSERT INTO changesets (id, site_id, title, status, generation, actor_kind, actor_user_id, created_at, updated_at)
          VALUES ('chs_stamped', ?site, 'Stamped', 'open', 0, 'token', 'usr_owner', '${AT}', '${AT}')`,
        undefined,
        'create_changeset',
      )
      operations = storage.sql
        .exec(
          "SELECT changeset_id, operation FROM changeset_contributors WHERE changeset_id IN ('chs_mine', 'chs_stamped') ORDER BY rowid",
        )
        .toArray()
      return storage.sql
        .exec(
          `SELECT changeset_id, operation, actor_kind, actor_user_id, actor_token_id, grant_id,
            on_behalf_of, agent FROM changeset_contributors WHERE changeset_id = 'chs_mine'
            ORDER BY rowid LIMIT 4`,
        )
        .toArray()
    })

    expect(operations).toEqual([
      { changeset_id: 'chs_mine', operation: null },
      { changeset_id: 'chs_mine', operation: 'update_draft' },
      { changeset_id: 'chs_mine', operation: 'rebase_changeset' },
      { changeset_id: 'chs_mine', operation: 'discard_item' },
      { changeset_id: 'chs_mine', operation: 'update_site' },
      { changeset_id: 'chs_mine', operation: 'set_menu' },
      { changeset_id: 'chs_mine', operation: 'delete_menu' },
      { changeset_id: 'chs_mine', operation: 'request_review' },
      { changeset_id: 'chs_stamped', operation: 'create_changeset' },
    ])
    expect(seen).toEqual([
      {
        changeset_id: 'chs_mine',
        operation: null,
        actor_kind: null,
        actor_user_id: null,
        actor_token_id: null,
        grant_id: null,
        on_behalf_of: null,
        agent: null,
      },
      {
        changeset_id: 'chs_mine',
        operation: 'update_draft',
        actor_kind: 'token',
        actor_user_id: 'usr_owner',
        actor_token_id: 'tok_owner',
        grant_id: null,
        on_behalf_of: null,
        agent: null,
      },
      {
        changeset_id: 'chs_mine',
        operation: 'rebase_changeset',
        actor_kind: 'token',
        actor_user_id: AGENT,
        actor_token_id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N66',
        grant_id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N66',
        on_behalf_of: 'usr_owner',
        agent: 'reviewer',
      },
      {
        changeset_id: 'chs_mine',
        operation: 'discard_item',
        actor_kind: 'token',
        actor_user_id: 'usr_owner',
        actor_token_id: 'tok_owner',
        grant_id: null,
        on_behalf_of: null,
        agent: null,
      },
    ])
  })
})
