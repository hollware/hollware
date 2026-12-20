import { CHUNKER_VERSION, COMARK_VERSION, newId, PIPELINE_VERSION } from '@hollware/core'
import { describe, expect, it } from 'vitest'

import { dueWork, type DueWork } from '../../src/site/tick.ts'
import { seedSite, type SeededSite } from '../support/sites.ts'
import { contentDb } from '../support/store.ts'

const NOW = new Date('2026-12-10T12:00:00.000Z')
const MODEL = '@cf/test/embedder'

const IDLE: DueWork = {
  version: 0,
  definition: false,
  schedules: false,
  unpublishes: false,
  uploads: false,
  revisions: false,
  sections: false,
  fields: false,
  outbox: false,
  vectors: false,
  related: false,
  activations: false,
  operations: false,
  copies: false,
}

const db = contentDb()

const INDEXED = JSON.stringify([['blog', 'topic']])

const indexed = (seeded: SeededSite, field: string, ready: string | null) =>
  db
    .prepare(
      `INSERT INTO indexed_fields (id, site_id, collection, field, ready_at, created_at, updated_at)
        VALUES (?1, ?2, 'blog', ?3, ?4, ?5, ?5)`,
    )
    .bind(newId('ixf'), seeded.site, field, ready, NOW.toISOString())

async function idleSite(): Promise<SeededSite> {
  const seeded = await seedSite(db, `tick-${crypto.randomUUID().slice(0, 8)}`)
  await db.batch([
    db
      .prepare(
        "UPDATE revisions SET pipeline_version = ?1, comark_version = ?2, schema_version = 'schema-1' WHERE site_id = ?3",
      )
      .bind(PIPELINE_VERSION, COMARK_VERSION, seeded.site),
    ...seeded.entries
      .filter((entry) => entry.status === 'published')
      .map((entry) =>
        db
          .prepare(
            `INSERT INTO entry_embeddings (id, site_id, entry_id, revision_id, model, chunker_version,
              pieces, related, created_at, updated_at)
              VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, '["ent_other"]', ?7, ?7)`,
          )
          .bind(
            newId('emb'),
            seeded.site,
            entry.id,
            entry.revisionId,
            MODEL,
            CHUNKER_VERSION,
            NOW.toISOString(),
          ),
      ),
    indexed(seeded, 'topic', NOW.toISOString()),
  ])
  return seeded
}

const run = (query: string, ...params: unknown[]) =>
  db
    .prepare(query)
    .bind(...params)
    .run()

const published = (seeded: SeededSite) => {
  const [entry] = seeded.entries.filter((candidate) => candidate.status === 'published')
  if (entry === undefined) throw new Error('The seeded site publishes no entry')
  return entry
}

const drafted = (seeded: SeededSite) => {
  const entry = seeded.entries.find((candidate) => candidate.status === 'draft')
  if (entry === undefined) throw new Error('The seeded site has no draft')
  return entry
}

const schedule = (seeded: SeededSite, at: string) =>
  run(
    `INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, acknowledged, actor_kind,
      actor_user_id, actor_token_id, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 1, '[]', 'token', ?5, ?6, ?4, ?4)`,
    newId('sch'),
    seeded.site,
    drafted(seeded).id,
    at,
    seeded.userId,
    seeded.tokenId,
  )

const unpublish = (seeded: SeededSite, at: string) =>
  run(
    `INSERT INTO unpublishes (id, site_id, entry_id, unpublish_at, actor_kind, actor_user_id,
      actor_token_id, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 'token', ?5, ?6, ?4, ?4)`,
    newId('unp'),
    seeded.site,
    published(seeded).id,
    at,
    seeded.userId,
    seeded.tokenId,
  )

const upload = (seeded: SeededSite, expires: string, claimed: string | null) =>
  run(
    `INSERT INTO uploads (id, site_id, key, multipart_id, filename, alt, bytes, part_bytes,
      created_by, expires_at, claimed_at, created_at, updated_at)
      VALUES (?1, ?2, 'k', 'm', 'f.png', 'An image', 10485760, 5242880, ?3, ?4, ?5, ?4, ?4)`,
    newId('upl'),
    seeded.site,
    seeded.userId,
    expires,
    claimed,
  )

const event = (
  seeded: SeededSite,
  created: string,
  sent: string | null,
  state = sent === null ? 'pending' : 'queued',
) =>
  run(
    `INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, state, created_at, updated_at)
      VALUES (?1, ?2, 'entry.published', ?3, '{}', ?4, ?6, ?5, ?5)`,
    newId('evt'),
    seeded.site,
    published(seeded).id,
    sent,
    created,
    state,
  )

const job = (seeded: SeededSite, at: string, state: string) =>
  run(
    `INSERT INTO activation_jobs (id, site_id, changeset_id, run_at, state, write, failure,
      release_id, actor_kind, actor_user_id, created_at, updated_at)
      VALUES (?1, ?2, 'chs_none', ?3, ?4, '{}', ?5, ?6, 'oauth_client', ?7, ?3, ?3)`,
    newId('ajb'),
    seeded.site,
    at,
    state,
    state === 'failed' ? 'changed' : null,
    state === 'done' ? 'rel_none' : null,
    seeded.userId,
  )

const operation = (seeded: SeededSite, created: string) =>
  run(
    `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind,
      actor_user_id, created_at, updated_at)
      VALUES (?1, ?2, ?1, 'create_changeset', 'h', 'succeeded', 'created', '{}', 'token', ?3, ?4, ?4)`,
    newId('opn'),
    seeded.site,
    seeded.userId,
    created,
  )

const copy = (seeded: SeededSite, updated: string, state: string) =>
  run(
    `INSERT INTO jobs (id, site_id, kind, operation_id, source, target, mode, phase,
      done, failure, state, created_at, updated_at)
      VALUES (?1, ?2, 'content_version_copy', NULL, 'blog', 'blog@2', 'published', 'entries', 0,
        ?3, ?4, ?5, ?5)`,
    newId('cvj'),
    seeded.site,
    state === 'failed' ? 'changed' : null,
    state,
    updated,
  )

const defined = (seeded: SeededSite, version: number, updated: string) =>
  run('UPDATE sites SET version = ?2, updated_at = ?3 WHERE id = ?1', seeded.site, version, updated)

const embedding = (seeded: SeededSite, set: string, ...params: unknown[]) =>
  run(
    `UPDATE entry_embeddings SET ${set} WHERE site_id = ?1 AND entry_id = ?2`,
    seeded.site,
    published(seeded).id,
    ...params,
  )

const orphan = (seeded: SeededSite) =>
  run(
    `INSERT INTO entry_embeddings (id, site_id, entry_id, revision_id, model, chunker_version,
      pieces, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
    newId('emb'),
    seeded.site,
    drafted(seeded).id,
    drafted(seeded).revisionId,
    MODEL,
    CHUNKER_VERSION,
    '2026-12-01T00:00:00.000Z',
  )

const CASES: readonly {
  readonly name: string
  readonly change: (seeded: SeededSite) => Promise<unknown>
  readonly due: Partial<DueWork>
}[] = [
  { name: 'nothing', change: async () => undefined, due: {} },
  {
    name: 'a schedule due now',
    change: (seeded) => schedule(seeded, '2026-12-10T12:00:00.000Z'),
    due: { schedules: true },
  },
  {
    name: 'a schedule due a millisecond later',
    change: (seeded) => schedule(seeded, '2026-12-10T12:00:00.001Z'),
    due: {},
  },
  {
    name: 'an unpublish due now',
    change: (seeded) => unpublish(seeded, '2026-12-10T12:00:00.000Z'),
    due: { unpublishes: true },
  },
  {
    name: 'an unpublish due a millisecond later',
    change: (seeded) => unpublish(seeded, '2026-12-10T12:00:00.001Z'),
    due: {},
  },
  {
    name: 'a receipt made ninety days and a millisecond ago',
    change: (seeded) => operation(seeded, '2026-09-11T11:59:59.999Z'),
    due: { operations: true },
  },
  {
    name: 'a receipt made ninety days ago',
    change: (seeded) => operation(seeded, '2026-09-11T12:00:00.000Z'),
    due: {},
  },
  {
    name: 'a copy that moved last a minute ago',
    change: (seeded) => copy(seeded, '2026-12-10T11:59:00.000Z', 'running'),
    due: { copies: true },
  },
  {
    name: 'a copy that moved a millisecond under a minute ago',
    change: (seeded) => copy(seeded, '2026-12-10T11:59:00.001Z', 'running'),
    due: {},
  },
  {
    name: 'a copy that failed an hour ago',
    change: (seeded) => copy(seeded, '2026-12-10T11:00:00.000Z', 'failed'),
    due: {},
  },
  {
    name: 'a copy that ended owing the directory a try due now',
    change: async (seeded) => {
      await copy(seeded, '2026-12-10T11:00:00.000Z', 'failed')
      await run(
        'UPDATE jobs SET mirror_next_at = ?2 WHERE site_id = ?1',
        seeded.site,
        '2026-12-10T12:00:00.000Z',
      )
    },
    due: { copies: true },
  },
  {
    name: 'a copy that ended owing the directory a try due a millisecond later',
    change: async (seeded) => {
      await copy(seeded, '2026-12-10T11:00:00.000Z', 'failed')
      await run(
        'UPDATE jobs SET mirror_next_at = ?2 WHERE site_id = ?1',
        seeded.site,
        '2026-12-10T12:00:00.001Z',
      )
    },
    due: {},
  },
  {
    name: 'an activation due now',
    change: (seeded) => job(seeded, '2026-12-10T12:00:00.000Z', 'scheduled'),
    due: { activations: true },
  },
  {
    name: 'an activation due a millisecond later',
    change: (seeded) => job(seeded, '2026-12-10T12:00:00.001Z', 'scheduled'),
    due: {},
  },
  {
    name: 'an activation that failed before now',
    change: (seeded) => job(seeded, '2026-12-10T11:00:00.000Z', 'failed'),
    due: {},
  },
  {
    name: 'an upload that expires now, unclaimed',
    change: (seeded) => upload(seeded, '2026-12-10T12:00:00.000Z', null),
    due: { uploads: true },
  },
  {
    name: 'an upload that expires a millisecond later',
    change: (seeded) => upload(seeded, '2026-12-10T12:00:00.001Z', null),
    due: {},
  },
  {
    name: 'an expired upload claimed fifteen minutes ago',
    change: (seeded) => upload(seeded, '2026-12-10T12:00:00.000Z', '2026-12-10T11:45:00.000Z'),
    due: { uploads: true },
  },
  {
    name: 'an expired upload claimed a millisecond under fifteen minutes ago',
    change: (seeded) => upload(seeded, '2026-12-10T12:00:00.000Z', '2026-12-10T11:45:00.001Z'),
    due: {},
  },
  {
    name: 'a revision of an older pipeline',
    change: (seeded) =>
      run(
        "UPDATE revisions SET pipeline_version = 'old' WHERE id = ?1",
        published(seeded).revisionId,
      ),
    due: { revisions: true },
  },
  {
    name: 'a revision of an older Comark',
    change: (seeded) =>
      run("UPDATE revisions SET comark_version = 'old' WHERE id = ?1", drafted(seeded).revisionId),
    due: { revisions: true },
  },
  {
    name: 'a revision whose sections are not stored yet',
    change: (seeded) =>
      run('UPDATE revisions SET schema_version = NULL WHERE id = ?1', drafted(seeded).revisionId),
    due: { sections: true },
  },
  {
    name: 'a declared field whose index is being filled',
    change: (seeded) =>
      run('UPDATE indexed_fields SET ready_at = NULL WHERE site_id = ?1', seeded.site),
    due: { fields: true },
  },
  {
    name: 'a declared field with no index yet',
    change: (seeded) => run('DELETE FROM indexed_fields WHERE site_id = ?1', seeded.site),
    due: { fields: true },
  },
  {
    name: 'the index of a field no longer declared',
    change: (seeded) => indexed(seeded, 'retired', NOW.toISOString()).run(),
    due: { fields: true },
  },
  {
    name: 'an event unsent since now',
    change: (seeded) => event(seeded, '2026-12-10T12:00:00.000Z', null),
    due: { outbox: true },
  },
  {
    name: 'an event unsent since a millisecond later',
    change: (seeded) => event(seeded, '2026-12-10T12:00:00.001Z', null),
    due: {},
  },
  {
    name: 'an event abandoned before it was sent',
    change: (seeded) => event(seeded, '2026-12-10T11:00:00.000Z', null, 'abandoned'),
    due: {},
  },
  {
    name: 'an event sent',
    change: (seeded) => event(seeded, '2026-12-10T11:00:00.000Z', '2026-12-10T11:00:01.000Z'),
    due: {},
  },
  {
    name: 'a published entry with no vectors',
    change: (seeded) =>
      run(
        'DELETE FROM entry_embeddings WHERE site_id = ?1 AND entry_id = ?2',
        seeded.site,
        published(seeded).id,
      ),
    due: { vectors: true },
  },
  {
    name: 'vectors of a revision that is not the published one',
    change: (seeded) => embedding(seeded, 'revision_id = ?3', drafted(seeded).revisionId),
    due: { vectors: true },
  },
  {
    name: 'vectors of another model',
    change: (seeded) => embedding(seeded, "model = '@cf/test/other'"),
    due: { vectors: true },
  },
  {
    name: 'vectors of another chunker',
    change: (seeded) => embedding(seeded, "chunker_version = 'old'"),
    due: { vectors: true },
  },
  {
    name: 'vectors of an entry not published',
    change: orphan,
    due: { vectors: true },
  },
  {
    name: 'no related entries, found ten minutes ago',
    change: (seeded) =>
      embedding(seeded, "related = '[]', updated_at = '2026-12-10T11:50:00.000Z'"),
    due: { related: true },
  },
  {
    name: 'no related entries, found a millisecond under ten minutes ago',
    change: (seeded) =>
      embedding(seeded, "related = '[]', updated_at = '2026-12-10T11:50:00.001Z'"),
    due: {},
  },
  {
    name: 'related entries found a day ago',
    change: (seeded) => embedding(seeded, "updated_at = '2026-12-09T12:00:00.000Z'"),
    due: { related: true },
  },
  {
    name: 'related entries found a millisecond under a day ago',
    change: (seeded) => embedding(seeded, "updated_at = '2026-12-09T12:00:00.001Z'"),
    due: {},
  },
  {
    name: 'a definition newer than the one of D1 for a minute',
    change: (seeded) => defined(seeded, 2, '2026-12-10T11:59:00.000Z'),
    due: { definition: true, version: 2 },
  },
  {
    name: 'a definition newer than the one of D1 for a millisecond under a minute',
    change: (seeded) => defined(seeded, 2, '2026-12-10T11:59:00.001Z'),
    due: { version: 2 },
  },
  {
    name: 'a definition D1 has',
    change: (seeded) => defined(seeded, 1, '2026-12-10T11:00:00.000Z'),
    due: { version: 1 },
  },
  {
    name: 'a definition newer than the one of D1 while a copy carries it',
    change: async (seeded) => {
      await defined(seeded, 2, '2026-12-10T11:00:00.000Z')
      await copy(seeded, '2026-12-10T11:59:59.000Z', 'running')
    },
    due: { version: 2 },
  },
  {
    name: 'a definition newer than the one of D1 that a copy made owes it',
    change: async (seeded) => {
      await defined(seeded, 2, '2026-12-10T11:00:00.000Z')
      await copy(seeded, '2026-12-10T11:59:59.000Z', 'done')
      await run(
        'UPDATE jobs SET mirror_next_at = ?2 WHERE site_id = ?1',
        seeded.site,
        '2026-12-10T13:00:00.000Z',
      )
    },
    due: { version: 2 },
  },
]

describe('the work a site has due when the cron ticks', () => {
  it.each(CASES)('finds it with $name', async ({ change, due }) => {
    const seeded = await idleSite()
    await change(seeded)

    expect(
      await dueWork(db, {
        site: seeded.site,
        now: NOW,
        version: 1,
        model: MODEL,
        indexed: INDEXED,
      }),
    ).toEqual({
      ...IDLE,
      ...due,
    })
  })

  it('finds no vectors due on a site with no semantic search', async () => {
    const seeded = await idleSite()
    await run('DELETE FROM entry_embeddings WHERE site_id = ?1', seeded.site)

    expect(
      await dueWork(db, { site: seeded.site, now: NOW, version: 1, model: null, indexed: INDEXED }),
    ).toEqual(IDLE)
  })

  it('finds nothing due for another site', async () => {
    const seeded = await idleSite()
    await schedule(seeded, '2026-12-10T12:00:00.000Z')
    await unpublish(seeded, '2026-12-10T12:00:00.000Z')
    await upload(seeded, '2026-12-10T12:00:00.000Z', null)
    await event(seeded, '2026-12-10T12:00:00.000Z', null)
    await run(
      "UPDATE revisions SET pipeline_version = 'old', schema_version = NULL WHERE site_id = ?1",
      seeded.site,
    )
    await embedding(
      seeded,
      "model = '@cf/test/other', related = '[]', updated_at = '2026-12-01T00:00:00.000Z'",
    )
    await orphan(seeded)
    await run('UPDATE indexed_fields SET ready_at = NULL WHERE site_id = ?1', seeded.site)
    await indexed(seeded, 'retired', null).run()
    const other = await idleSite()

    expect(
      await dueWork(db, { site: other.site, now: NOW, version: 1, model: MODEL, indexed: INDEXED }),
    ).toEqual(IDLE)
  })
})
