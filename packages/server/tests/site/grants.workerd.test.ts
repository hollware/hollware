import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { listEvidence } from '../../src/db/evidence.ts'
import { dropOperations } from '../../src/db/operations.ts'
import { refusalOf } from '../../src/db/refusals.ts'
import type { GrantRecord, OperationStamp } from '../../src/ports.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { stamped } from '../../src/site/stamp.ts'
import { d1Over, executeIn, sqlStorageD1 } from '../../src/site/sql.ts'

const AT = '2026-12-13T10:00:00.000Z'

const LATER = '2026-12-14T10:00:00.000Z'

const AGENT = 'usr_agent'

const GRANT: GrantRecord = {
  id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N60',
  kind: 'delegation',
  agentUserId: AGENT,
  agent: 'translator',
  issuedBy: 'usr_owner',
  intent: 'Translate the docs of the guides',
  scopes: ['entries:write', 'changesets:write'],
  expiresAt: LATER,
  budget: { operations: null, revisions: null, bytes: null },
  issuedAt: AT,
}

let made = 0

function opId(): string {
  made += 1
  return `opn_01M9PRVZEPNMS2XMNAQMB${String(made).padStart(3, '0')}`
}

function under(grant: GrantRecord | undefined, id = opId()): OperationStamp {
  return {
    id,
    key: id,
    name: 'update_draft',
    argsHash: 'hash',
    actor: {
      kind: 'token',
      userId: grant === undefined ? 'usr_owner' : AGENT,
      tokenId: grant?.id ?? 'tok_owner',
      meta: null,
    },
    identity: { run: null, parent: null, onBehalfOf: null, agent: null },
    at: AT,
    ...(grant === undefined ? {} : { grant }),
  }
}

const SEED = [
  `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, created_at, updated_at) VALUES
    ('ent_in', ?1, 'guides', 'en', 'a', 'docs/a', 'draft', 1, 'rev_in', ?2, ?2),
    ('ent_next', ?1, 'guides', 'en', 'b', 'docsx/b', 'draft', 1, 'rev_next', ?2, ?2),
    ('ent_blog', ?1, 'blog', 'en', 'c', 'docs/c', 'draft', 1, 'rev_blog', ?2, ?2),
    ('ent_v2', ?1, 'guides@v2', 'es', 'd', 'docs/d', 'draft', 1, 'rev_v2', ?2, ?2),
    ('ent_e', ?1, 'guides', 'en', 'e', 'docs/e', 'draft', 1, 'rev_e', ?2, ?2),
    ('ent_f', ?1, 'guides', 'en', 'f', 'docs/f', 'draft', 1, 'rev_f', ?2, ?2),
    ('ent_z', ?1, 'guides', 'en', 'z', 'docs/z', 'draft', 1, 'rev_z', ?2, ?2)`,
  `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, created_at, updated_at) VALUES
    ('rev_in', ?1, 'ent_in', '# A', '{}', '{}', '0.7.0', '1', 1, '{}', 'user', 'usr_owner', ?2, ?2),
    ('rev_blog', ?1, 'ent_blog', '# C', '{}', '{}', '0.7.0', '1', 1, '{}', 'user', 'usr_owner', ?2, ?2)`,
  `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at) VALUES
    ('chs_mine', ?1, 'Mine', 'open', 'token', 'usr_agent', ?2, ?2),
    ('chs_theirs', ?1, 'Theirs', 'open', 'user', 'usr_owner', ?2, ?2),
    ('chs_empty', ?1, 'Empty', 'open', 'user', 'usr_owner', ?2, ?2)`,
  `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, slug, slug_path, created_at, updated_at) VALUES
    ('chi_mine', ?1, 'chs_mine', 'ent_in', 1, 'a', 'docs/a', ?2, ?2),
    ('chi_away', ?1, 'chs_mine', 'ent_z', 1, 'z', 'other/z', ?2, ?2),
    ('chi_theirs', ?1, 'chs_theirs', 'ent_in', 1, NULL, NULL, ?2, ?2)`,
  `INSERT INTO reviews (id, site_id, entry_id, revision_id, status, acknowledged, requested_by, created_at, updated_at) VALUES
    ('rvw_a', ?1, 'ent_blog', 'rev_blog', 'cancelled', '[]', 'usr_owner', ?2, ?2)`,
]

const CLEAN = [
  `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at)
    VALUES ('chs_clean', ?1, 'Clean', 'open', 'token', 'usr_agent', ?2, ?2)`,
]

async function inStore<Result>(
  name: string,
  run: (storage: DurableObjectStorage) => Promise<Result>,
  more: readonly string[] = [],
): Promise<Result> {
  const stub = env.SITES.get(env.SITES.idFromName(name))
  return runInDurableObject(stub, async (_: SiteStore, state) => {
    state.storage.sql.exec(
      "INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, '{}', 1, ?2, ?2)",
      name,
      AT,
    )
    for (const statement of [...SEED, ...more]) state.storage.sql.exec(statement, name, AT)
    return run(state.storage)
  })
}

function writer(storage: DurableObjectStorage, site: string) {
  return async (query: string, grant: GrantRecord | null = GRANT, now = AT, id = opId()) => {
    const db = d1Over(
      stamped(
        async (statements) => executeIn(storage, statements),
        site,
        under(grant ?? undefined, id),
        () => now,
      ),
    )
    try {
      await db.prepare(query.replaceAll('?site', `'${site}'`)).run()
      return 'ok'
    } catch (error) {
      return /hollware: [\w ]+/.exec(String(error))?.[0] ?? String(error)
    }
  }
}

const ITEM = `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, slug, slug_path, created_at, updated_at)
  VALUES`

const ENTRY = `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, created_at, updated_at)
  VALUES`

const REVISION = (id: string, entry: string, markdown: string) =>
  `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, created_at, updated_at)
  VALUES ('${id}', ?site, '${entry}', '${markdown}', '{}', '{}', '0.7.0', '1', 1, '{}', 'token', 'usr_agent', '${AT}', '${AT}')`

describe('the grant a change runs under, checked by its site store as the change commits', () => {
  it("keeps a grant to its agent's ChangeSets, and lets it write any entry of the site", async () => {
    const seen = await inStore('grant-items', async (storage) => {
      const write = writer(storage, 'grant-items')
      return {
        entry: await write(
          `${ENTRY} ('ent_1', ?site, 'blog', 'en', 'n', 'other/n', 'draft', 1, 'rev_1', '${AT}', '${AT}')`,
        ),
        move: await write("UPDATE entries SET slug_path = 'other/a' WHERE id = 'ent_in'"),
        revision: await write(REVISION('rev_c', 'ent_blog', '# C again')),
        item: await write(
          `${ITEM} ('chi_1', ?site, 'chs_mine', 'ent_e', 1, NULL, NULL, '${AT}', '${AT}')`,
        ),
        theirs: await write(
          `${ITEM} ('chi_2', ?site, 'chs_theirs', 'ent_e', 1, NULL, NULL, '${AT}', '${AT}')`,
        ),
        movedOut: await write(
          `${ITEM} ('chi_3', ?site, 'chs_mine', 'ent_f', 1, 'f', 'other/f', '${AT}', '${AT}')`,
        ),
        notTheirs: await write(
          `${ITEM} ('chi_4', ?site, 'chs_mine', 'ent_blog', 1, NULL, NULL, '${AT}', '${AT}')`,
        ),
        moveWithin: await write(
          "UPDATE changeset_items SET slug = 'a3', slug_path = 'docs/a3' WHERE id = 'chi_mine'",
        ),
        moveOut: await write(
          "UPDATE changeset_items SET slug = 'x', slug_path = 'other/x' WHERE id = 'chi_mine'",
        ),
        moveBack: await write(
          "UPDATE changeset_items SET slug = 'z', slug_path = 'docs/z' WHERE id = 'chi_away'",
        ),
        editTheirs: await write("UPDATE changeset_items SET version = 2 WHERE id = 'chi_theirs'"),
        dropTheirs: await write("DELETE FROM changeset_items WHERE id = 'chi_theirs'"),
        dropMine: await write("DELETE FROM changeset_items WHERE id = 'chi_mine'"),
        abandonTheirs: await write(
          `UPDATE changesets SET status = 'abandoned', abandoned_at = '${AT}' WHERE id = 'chs_empty'`,
        ),
        deleteTheirs: await write("DELETE FROM changesets WHERE id = 'chs_empty'"),
        abandonMine: await write(
          `UPDATE changesets SET status = 'abandoned', abandoned_at = '${AT}' WHERE id = 'chs_mine'`,
        ),
        review: await write(
          `INSERT INTO review_items (id, site_id, review_id, entry_id, revision_id, action, active, created_at, updated_at)
            VALUES ('rvi_1', ?site, 'rvw_a', 'ent_blog', 'rev_blog', 'publish', 0, '${AT}', '${AT}')`,
        ),
        reviewOwn: await write(
          `INSERT INTO review_items (id, site_id, review_id, entry_id, revision_id, action, active, created_at, updated_at)
            VALUES ('rvi_2', ?site, 'rvw_a', 'ent_in', 'rev_in', 'publish', 0, '${AT}', '${AT}')`,
        ),
      }
    })

    expect(seen).toEqual({
      entry: 'ok',
      move: 'ok',
      revision: 'ok',
      item: 'ok',
      theirs: 'hollware: outside_grant',
      movedOut: 'ok',
      notTheirs: 'ok',
      moveWithin: 'ok',
      moveOut: 'ok',
      moveBack: 'ok',
      editTheirs: 'hollware: outside_grant',
      dropTheirs: 'hollware: outside_grant',
      dropMine: 'ok',
      abandonTheirs: 'hollware: outside_grant',
      deleteTheirs: 'hollware: outside_grant',
      abandonMine: 'ok',
      review: 'ok',
      reviewOwn: 'ok',
    })
  })

  it("lets a grant ask for the review only of its agent's own ChangeSets, and end no one else's review", async () => {
    const REVIEW = (id: string, changeset: string) =>
      `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
        VALUES ('${id}', ?site, '${changeset}', 0, 'h', 'pending', 'usr_agent', '${AT}', '${AT}')`
    const seen = await inStore('grant-reviews', async (storage) => {
      const write = writer(storage, 'grant-reviews')
      const seeded = [
        await write(
          `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at) VALUES
            ('chs_clean', ?site, 'Clean', 'open', 'token', 'usr_agent', '${AT}', '${AT}'),
            ('chs_defs', ?site, 'Definition', 'open', 'token', 'usr_agent', '${AT}', '${AT}'),
            ('chs_blog', ?site, 'Blog', 'open', 'token', 'usr_agent', '${AT}', '${AT}')`,
          null,
        ),
        await write(
          `${ITEM} ('chi_clean', ?site, 'chs_clean', 'ent_e', 1, NULL, NULL, '${AT}', '${AT}'),
            ('chi_blog', ?site, 'chs_blog', 'ent_blog', 1, NULL, NULL, '${AT}', '${AT}')`,
          null,
        ),
        await write(
          `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, base, created_at, updated_at)
            VALUES ('csv_menu', ?site, 'chs_defs', '["menus","main"]', NULL, '[]', '${AT}', '${AT}')`,
          null,
        ),
        await write(
          `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
            VALUES ('rvw_theirs', ?site, 'chs_theirs', 1, 'h', 'pending', 'usr_owner', '${AT}', '${AT}')`,
          null,
        ),
      ]
      return {
        seeded,
        own: await write(REVIEW('rvw_own', 'chs_clean')),
        theirs: await write(REVIEW('rvw_2', 'chs_empty')),
        outside: await write(REVIEW('rvw_3', 'chs_mine')),
        collection: await write(REVIEW('rvw_5', 'chs_blog')),
        definition: await write(REVIEW('rvw_4', 'chs_defs')),
        supersedeTheirs: await write(
          "UPDATE changeset_reviews SET status = 'cancelled' WHERE id = 'rvw_theirs'",
        ),
        supersedeOwn: await write(
          "UPDATE changeset_reviews SET status = 'cancelled' WHERE id = 'rvw_own'",
        ),
        reviews: storage.sql.exec('SELECT id, status FROM changeset_reviews ORDER BY id').toArray(),
      }
    })

    expect(seen).toEqual({
      seeded: ['ok', 'ok', 'ok', 'ok'],
      own: 'ok',
      theirs: 'hollware: outside_grant',
      outside: 'ok',
      collection: 'ok',
      definition: 'ok',
      supersedeTheirs: 'hollware: outside_grant',
      supersedeOwn: 'ok',
      reviews: [
        { id: 'rvw_3', status: 'pending' },
        { id: 'rvw_4', status: 'pending' },
        { id: 'rvw_5', status: 'pending' },
        { id: 'rvw_own', status: 'cancelled' },
        { id: 'rvw_theirs', status: 'pending' },
      ],
    })
  })

  it("keeps a person's pending review of a ChangeSet its agent opened from the grant", async () => {
    const seen = await inStore(
      'grant-person-review-agent',
      async (storage) => {
        const write = writer(storage, 'grant-person-review-agent')
        const seeded = await write(
          `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
          VALUES ('rvw_person', ?site, 'chs_clean', 0, 'h', 'pending', 'usr_owner', '${AT}', '${AT}'),
            ('rvw_agent', ?site, 'chs_clean', 0, 'h', 'cancelled', 'usr_agent', '${AT}', '${AT}')`,
          null,
        )
        return {
          seeded,
          person: await write(
            "UPDATE changeset_reviews SET status = 'cancelled' WHERE id = 'rvw_person'",
          ),
          own: await write("UPDATE changeset_reviews SET note = 'mine' WHERE id = 'rvw_agent'"),
        }
      },
      CLEAN,
    )

    expect(seen).toEqual({ seeded: 'ok', person: 'hollware: outside_grant', own: 'ok' })
  })

  it("keeps a person's pending review of a ChangeSet a person opened from the grant", async () => {
    const seen = await inStore('grant-person-review-person', async (storage) => {
      const write = writer(storage, 'grant-person-review-person')
      const seeded = await write(
        `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
          VALUES ('rvw_person', ?site, 'chs_empty', 0, 'h', 'pending', 'usr_owner', '${AT}', '${AT}')`,
        null,
      )
      return {
        seeded,
        person: await write(
          "UPDATE changeset_reviews SET status = 'cancelled' WHERE id = 'rvw_person'",
        ),
      }
    })

    expect(seen).toEqual({ seeded: 'ok', person: 'hollware: outside_grant' })
  })

  it("lets an event grant change a person's ChangeSet as in 2.1, and no other grant", async () => {
    const seen = await inStore('grant-free-event', async (storage) => {
      const write = writer(storage, 'grant-free-event')
      const event: GrantRecord = {
        ...GRANT,
        id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N62',
        kind: 'event',
      }
      const item = (id: string) =>
        `${ITEM} ('${id}', ?site, 'chs_empty', 'ent_e', 1, NULL, NULL, '${AT}', '${AT}')`
      return {
        free: await write(item('chi_free'), event),
        delegated: await write(item('chi_delegated'), {
          ...event,
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N64',
          kind: 'delegation',
        }),
        retitle: await write(
          "UPDATE changesets SET title = 'Retitled' WHERE id = 'chs_empty'",
          event,
        ),
      }
    })

    expect(seen).toEqual({
      free: 'ok',
      delegated: 'hollware: outside_grant',
      retitle: 'ok',
    })
  })

  it('keeps the snapshot a grant was issued with, as what else it was issued with', async () => {
    const seen = await inStore('grant-snapshot', async (storage) => {
      const write = writer(storage, 'grant-snapshot')
      await write(REVISION('rev_1', 'ent_in', '# 1'), GRANT, AT)
      const sql = (query: string) => {
        try {
          storage.sql.exec(query, GRANT.id)
          return 'ok'
        } catch (error) {
          return /append-only: [\w ,]+/.exec(String(error))?.[0] ?? String(error)
        }
      }
      return {
        snapshot: sql(`UPDATE grants SET snapshot = '${'c'.repeat(64)}' WHERE id = ?1`),
        revoked: sql(`UPDATE grants SET revoked_at = '${AT}' WHERE id = ?1`),
      }
    })

    expect(seen).toEqual({
      snapshot: 'append-only: a grant keeps what it was issued with',
      revoked: 'ok',
    })
  })

  it('refuses every commit after a revocation or past the expiry, one of an operation that already wrote included', async () => {
    const seen = await inStore('grant-fence', async (storage) => {
      const write = writer(storage, 'grant-fence')
      const running = opId()
      const first = await write(REVISION('rev_1', 'ent_in', '# 1'), GRANT, AT, running)
      storage.sql.exec(`UPDATE grants SET revoked_at = '${AT}' WHERE id = ?1`, GRANT.id)
      const late = await write(REVISION('rev_2', 'ent_in', '# 2'), GRANT, AT, running)
      const fresh = await write(REVISION('rev_3', 'ent_in', '# 3'))
      const other = { ...GRANT, id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N62' }
      const before = await write(
        REVISION('rev_4', 'ent_in', '# 4'),
        other,
        '2026-12-14T09:59:59.999Z',
      )
      const at = await write(REVISION('rev_5', 'ent_in', '# 5'), other, LATER)
      return {
        first,
        late,
        fresh,
        before,
        at,
        revisions: storage.sql
          .exec("SELECT id FROM revisions WHERE entry_id = 'ent_in' ORDER BY id")
          .toArray(),
      }
    })

    expect(seen).toEqual({
      first: 'ok',
      late: 'hollware: grant_revoked',
      fresh: 'hollware: grant_revoked',
      before: 'ok',
      at: 'hollware: grant_expired',
      revisions: [{ id: 'rev_1' }, { id: 'rev_4' }, { id: 'rev_in' }],
    })
  })

  it('charges an operation once however many batches it writes, and each revision with the UTF-8 bytes of its Markdown', async () => {
    const budget = { ...GRANT, budget: { operations: 2, revisions: 3, bytes: 12 } }
    const seen = await inStore('grant-budget', async (storage) => {
      const write = writer(storage, 'grant-budget')
      const used = () =>
        storage.sql
          .exec(
            'SELECT used_operations, used_revisions, used_bytes FROM grants WHERE id = ?1',
            GRANT.id,
          )
          .one()
      const once = opId()
      const steps = [
        await write(REVISION('rev_1', 'ent_in', 'ñandú'), budget, AT, once),
        await write(REVISION('rev_2', 'ent_in', 'ab'), budget, AT, once),
      ]
      const afterOne = used()
      const bytes = await write(REVISION('rev_3', 'ent_in', 'abcde'), budget)
      const afterBytes = used()
      const second = await write(REVISION('rev_4', 'ent_in', 'abc'), budget)
      const third = await write("UPDATE entries SET version = 2 WHERE id = 'ent_in'", budget)
      return { steps, afterOne, bytes, afterBytes, second, third, last: used() }
    })

    expect(seen).toEqual({
      steps: ['ok', 'ok'],
      afterOne: { used_operations: 1, used_revisions: 2, used_bytes: 9 },
      bytes: 'hollware: over_budget bytes',
      afterBytes: { used_operations: 1, used_revisions: 2, used_bytes: 9 },
      second: 'ok',
      third: 'hollware: over_budget operations',
      last: { used_operations: 2, used_revisions: 3, used_bytes: 12 },
    })
  })
})

describe('the grants the cleanup of operations keeps', () => {
  it('keeps an ended grant that evidence was recorded under, so the evidence stays revoked, and drops one nothing names', async () => {
    const seen = await inStore('grant-cleanup', async (storage) => {
      const write = writer(storage, 'grant-cleanup')
      const revoked = { ...GRANT, id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N70' }
      const idle = { ...GRANT, id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N71' }
      const recorded = opId()
      const opened = [
        await write(REVISION('rev_1', 'ent_in', '# 1'), revoked, AT, recorded),
        await write(REVISION('rev_2', 'ent_in', '# 2'), idle),
      ]
      storage.sql.exec(
        `INSERT INTO changeset_evidence (id, site_id, changeset_id, generation, hash, activation_seq, definition_version, build, "check", verdict, findings, coverage, complete, operation_id, producer_kind, producer_user_id, producer_grant_id, created_at, updated_at)
          VALUES ('evd_1', ?1, 'chs_mine', 0, 'h', 0, 1, '{}', 'links', 'pass', '[]', '[]', 1, ?2, 'agent', 'usr_agent', ?3, ?4, ?4)`,
        'grant-cleanup',
        recorded,
        revoked.id,
        AT,
      )
      storage.sql.exec(`UPDATE grants SET revoked_at = '${AT}' WHERE id = ?1`, revoked.id)
      await dropOperations(
        sqlStorageD1(storage),
        'grant-cleanup',
        new Date('2027-06-01T00:00:00.000Z'),
      )
      const [evidence] = await listEvidence(sqlStorageD1(storage), 'grant-cleanup', {
        changeset: 'chs_mine',
        cursor: null,
        limit: 10,
        current: null,
      })
      return {
        opened,
        operations: storage.sql.exec('SELECT count(*) AS n FROM operations').one(),
        grants: storage.sql.exec('SELECT id FROM grants ORDER BY id').toArray(),
        revoked: evidence?.grantRevoked,
      }
    })

    expect(seen).toEqual({
      opened: ['ok', 'ok'],
      operations: { n: 0 },
      grants: [{ id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N70' }],
      revoked: true,
    })
  })
})

describe('the refusal a grant answers', () => {
  it('names what the grant used, its limit and what is left', () => {
    const refusal = refusalOf(
      new Error('D1_ERROR: hollware: over_budget revisions'),
      GRANT,
      () => ({
        used_operations: 4,
        used_revisions: 8,
        used_bytes: 100,
        max_operations: null,
        max_revisions: 10,
        max_bytes: null,
      }),
    )

    expect([refusal?.code, refusal?.message]).toEqual([
      'over_budget',
      'The grant agt_01M9PRVZEPNMS2XMNAQMBC5N60 used 8 of its 10 revisions: 2 left, and this change needs more.',
    ])
  })

  it('answers a write outside the grant as insufficient_scope, and an ended grant as unauthorized', () => {
    expect(
      ['outside_grant', 'grant_revoked', 'grant_expired'].map(
        (raised) => refusalOf(new Error(`hollware: ${raised}`))?.code,
      ),
    ).toEqual(['insufficient_scope', 'unauthorized', 'unauthorized'])
  })
})
