import { expect, it } from 'vite-plus/test'

import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
import { SITE_TABLES } from './support/site-only.ts'
import { describedSite, migratedSite, tableShapes } from './support/site-schema.ts'

it('builds in a site, with all its migrations, the tables, columns, indexes, keys and checks of src/db/site-tables.ts', async () => {
  expect(tableShapes(migratedSite())).toEqual(tableShapes(await describedSite()))
})

it('builds in a site no table but those of src/db/site-tables.ts and the index of search', () => {
  const tables = migratedSite()
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'entries_fts_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row['name']))

  expect(tables).toEqual([...SITE_TABLES].sort())
})

it('counts at version 39 no definition of a ChangeSet below a revision it may have had, and leaves its generation and contributors as they were', () => {
  const site = migratedSite(38)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-17T00:00:00.000Z'
  const menu = (revision: number) => JSON.stringify({ revision })
  const definition = JSON.stringify({ menus: { live: { revision: 5 } } })
  site.exec(
    `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES ('s', '${definition}', 1, '${at}', '${at}')`,
  )
  site.exec(
    `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind, actor_user_id, created_at, updated_at)
      VALUES ('opr_a', 's', 'k', 'set_menu', 'h', 'running', 'user', 'usr_a', '${at}', '${at}')`,
  )
  const open = (id: string) =>
    site
      .prepare(
        `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at)
          VALUES (?1, 's', 'Old', 'open', 'user', 'usr_a', ?2, ?2)`,
      )
      .run(id, at)
  open('chs_a')
  open('chs_b')
  const change = (id: string, changeset: string, name: string, value: string | null) =>
    site
      .prepare(
        `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, ?4, ?5, ?5)
          ON CONFLICT (id) DO UPDATE SET value = excluded.value`,
      )
      .run(id, changeset, JSON.stringify(['menus', name]), value, at)
  change('csv_born', 'chs_a', 'born', menu(1))
  change('csv_born', 'chs_a', 'born', menu(2))
  change('csv_born', 'chs_a', 'born', null)
  change('csv_live', 'chs_b', 'live', null)
  change('csv_gone', 'chs_b', 'gone', null)
  change('csv_made', 'chs_b', 'made', null)
  change('csv_word', 'chs_b', 'word', null)
  for (const [id, name, before, after] of [
    ['dch_1', 'gone', menu(9), null],
    ['dch_2', 'made', null, menu(9)],
    ['dch_3', 'word', menu(3), JSON.stringify({ revision: 'current' })],
  ] as const) {
    site
      .prepare(
        `INSERT INTO definition_changes (id, site_id, seq, path, before, after, created_at, updated_at)
          VALUES (?1, 's', 1, ?2, ?3, ?4, ?5, ?5)`,
      )
      .run(id, JSON.stringify(['menus', name]), before, after, at)
  }
  const around = () => [
    site.prepare('SELECT sum(generation) AS writes FROM changesets').get(),
    site
      .prepare(
        "SELECT operation_id FROM changeset_contributors WHERE changeset_id = 'chs_c' ORDER BY rowid",
      )
      .all(),
  ]
  site.exec("UPDATE sites SET operation_id = 'opr_a'")
  open('chs_c')
  change('csv_new', 'chs_c', 'new', menu(1))
  site.exec('UPDATE sites SET operation_id = NULL')
  const before = around()

  for (const statement of SITE_MIGRATIONS[0] ?? []) site.exec(statement)

  expect(
    site
      .prepare('SELECT id, ceiling FROM changeset_versions ORDER BY id')
      .all()
      .map(({ id, ceiling }) => [id, ceiling]),
  ).toEqual([
    ['csv_born', 8],
    ['csv_gone', 17],
    ['csv_live', 13],
    ['csv_made', 17],
    ['csv_new', 8],
    ['csv_word', 11],
  ])
  expect(around()).toEqual(before)
  site.exec("UPDATE changeset_versions SET revision = 9 WHERE id = 'csv_new'")
  expect(around()).toEqual([{ writes: 9 }, [{ operation_id: 'opr_a' }, { operation_id: null }]])
})

interface OldEntry {
  readonly collection?: string
  readonly head: string | null
  readonly live?: string | null
  readonly reserved: string | null
  readonly held?: string
}

function upgradedToTheGroupsOfRevisions(entries: Readonly<Record<string, OldEntry>>) {
  const site = migratedSite(39)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-17T00:00:00.000Z'
  const archived = { contentVersions: { old: { versions: { old: { maintenance: 'archived' } } } } }
  site.prepare(`INSERT INTO sites (id, created_at, updated_at) VALUES ('s', ?1, ?1)`).run(at)
  for (const [id, entry] of Object.entries(entries)) {
    const live = entry.live === undefined ? entry.head : entry.live
    for (const [kind, group] of [
      ['head', entry.head],
      ['live', live],
    ] as const) {
      site
        .prepare(
          `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version,
            pipeline_version, word_count, verdict, actor_kind, actor_user_id, translation_group,
            created_at, updated_at)
            VALUES (?1, 's', ?2, '', '{}', '{}', '1', '1', 0, '{}', 'user', 'usr_a', ?3, ?4, ?4)`,
        )
        .run(`${id}_${kind}`, id, group, at)
    }
    const published = entry.live !== null
    site
      .prepare(
        `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev,
          published_rev, published_at, published_sort_key, translation_group,
          published_translation_group, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, ?1, ?1, ?4, 1, ?5, ?6, ?7, ?7, ?8, ?9, ?10, ?10)`,
      )
      .run(
        id,
        entry.collection ?? 'blog',
        'en',
        published ? 'published' : 'draft',
        `${id}_head`,
        published ? `${id}_live` : null,
        published ? at : null,
        entry.reserved,
        published ? (entry.held ?? live) : null,
        at,
      )
  }
  site.prepare('UPDATE sites SET definition = ?1').run(JSON.stringify(archived))
  const revisions = () =>
    site.prepare('SELECT id, translation_group FROM revisions ORDER BY id').all()
  const before = revisions()
  const writes = () =>
    Number(site.prepare('SELECT content_version FROM sites').get()?.['content_version'])
  const since = writes()

  for (const statement of SITE_MIGRATIONS[1] ?? []) site.exec(statement)

  expect(revisions()).toEqual(before)
  return {
    site,
    written: writes() - since,
    groups: site
      .prepare(
        'SELECT id, translation_group AS head, published_translation_group AS live FROM entries ORDER BY id',
      )
      .all()
      .map((row) => Object.values(row)),
    seq: site.prepare('SELECT activation_seq FROM sites').get()?.['activation_seq'],
  }
}

it('writes no entry that is in its groups, at version 40 of a site', () => {
  const { written } = upgradedToTheGroupsOfRevisions({
    a: { head: 'g', reserved: 'g' },
    b: { head: null, reserved: null },
    c: { head: 'k', live: null, reserved: 'k' },
    d: { head: 'm', live: 'n', reserved: 'm' },
  })

  expect(written).toBe(0)
})

it('puts each entry in the group of its last revision and of the one it publishes, at version 40 of a site', () => {
  const { site, groups, seq } = upgradedToTheGroupsOfRevisions({
    a: { head: 'g', reserved: 'h' },
    b: { head: 'h', reserved: 'g' },
    c: { head: 'k', reserved: 'k', held: 'w' },
    d: { head: 'm', live: null, reserved: 'm' },
    e: { head: 'm', live: null, reserved: 'other' },
    f: { head: 'n', live: 'g', reserved: 'n' },
    o: { collection: 'old', head: 'g', reserved: 'h' },
    x: { head: null, reserved: null },
    y: { head: null, reserved: null },
  })

  expect(groups).toEqual([
    ['a', 'g', 'g'],
    ['b', 'h', 'h'],
    ['c', 'k', 'k'],
    ['d', 'm', null],
    ['e', null, null],
    ['f', 'n', 'g'],
    ['o', 'g', 'g'],
    ['x', null, null],
    ['y', null, null],
  ])
  expect(seq).toBe(0)
  expect(() => site.exec("UPDATE entries SET position = 1 WHERE id = 'o'")).toThrow(
    'hollware: archived',
  )
})

it('says nothing of the size of a group scheduled before version 41, which may have lost an entry', () => {
  const site = migratedSite(40)
  site.exec('PRAGMA foreign_keys = OFF')
  site.exec("INSERT INTO sites (id, created_at, updated_at) VALUES ('s', 'now', 'now')")
  for (const entry of ['ent_a', 'ent_b', 'ent_c']) {
    site.exec(
      `INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, group_id, acknowledged, actor_kind, actor_user_id, created_at, updated_at) VALUES ('sch_${entry}', 's', '${entry}', 'later', 2, 'sch_ent_a', '[]', 'user', 'usr', 'now', 'now')`,
    )
  }
  site.exec("DELETE FROM schedules WHERE entry_id = 'ent_c'")
  for (const statement of SITE_MIGRATIONS[2] ?? []) site.exec(statement)

  expect(site.prepare('SELECT group_id, group_size FROM schedules').all()).toEqual([
    { group_id: 'sch_ent_a', group_size: null },
    { group_id: 'sch_ent_a', group_size: null },
  ])
})

it('lets an entry of an archived version out of its schedule, and changes nothing else of it', () => {
  const site = migratedSite()
  site.exec('PRAGMA foreign_keys = OFF')
  site.exec(
    "INSERT INTO sites (id, definition, created_at, updated_at) VALUES ('s', '{}', 'now', 'now'), ('s1', '{}', 'now', 'now')",
  )
  site.exec(
    "INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, scheduled_at, created_at, updated_at) VALUES ('ent', 's', 'docs@2', 'en', 'intro', 'intro', 'scheduled', 2, 'rev', 'later', 'now', 'now')",
  )
  site.exec(
    `UPDATE sites SET definition = '{"contentVersions":{"docs":{"versions":{"docs@2":{"maintenance":"archived"},"docs@21":{"maintenance":"archived"}}}}}'`,
  )
  const free = new Set(['status', 'scheduled_at', 'version', 'updated_at'])
  const others = site
    .prepare('PRAGMA table_info(`entries`)')
    .all()
    .map((row) => String(row['name']))
    .filter((name) => !free.has(name))
  const refused = others.filter((name) => {
    site.exec('BEGIN')
    try {
      site.exec(
        `UPDATE entries SET status = 'draft', scheduled_at = NULL, version = 3, \`${name}\` = coalesce(\`${name}\`, '') || '1'`,
      )
      return false
    } catch (error) {
      return String(error).includes('hollware: archived')
    } finally {
      site.exec('ROLLBACK')
    }
  })
  const leaves = () =>
    site.exec("UPDATE entries SET status = 'draft', collection = 'docs@3', scheduled_at = NULL")
  expect(leaves).toThrow('hollware: archived')
  site.exec(
    "UPDATE entries SET status = 'draft', scheduled_at = NULL, version = 3, updated_at = 'later'",
  )

  expect(refused).toEqual(others)
  expect(site.prepare('SELECT status FROM entries').all()).toEqual([{ status: 'draft' }])
  site.exec(
    "INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, created_at, updated_at) VALUES ('ent_3', 's', 'docs@3', 'en', 'intro', 'intro', 'draft', 1, 'rev', 'now', 'now')",
  )
  expect(() =>
    site.exec("UPDATE entries SET collection = 'docs@2', slug = 'new' WHERE id = 'ent_3'"),
  ).toThrow('hollware: archived')
})

it('gives each event at version 43 the state of dispatch its columns told', () => {
  const site = migratedSite(42)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-19T00:00:00.000Z'
  const event = (id: string, sent: string | null, abandoned: string | null) =>
    site
      .prepare(
        `INSERT INTO outbox (id, site_id, kind, payload, sent_at, abandoned_at, created_at, updated_at)
          VALUES (?1, 's', 'site.changed', '{}', ?2, ?3, ?4, ?4)`,
      )
      .run(id, sent, abandoned, at)
  const delivery = (event: string, subscriber: string, delivered: string | null) =>
    site
      .prepare(
        `INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, 1, ?4, ?5, ?5)`,
      )
      .run(`dlv_${event}_${subscriber}`, event, subscriber, delivered, at)
  event('evt_unsent', null, null)
  event('evt_failing', at, null)
  event('evt_done', at, null)
  event('evt_silent', at, null)
  event('evt_given_up', at, at)
  event('evt_given_up_unsent', null, at)
  delivery('evt_failing', 'a', at)
  delivery('evt_failing', 'b', null)
  delivery('evt_done', 'a', at)
  delivery('evt_given_up', 'a', at)

  for (const statement of SITE_MIGRATIONS[43 - 39] ?? []) site.exec(statement)

  expect(site.prepare('SELECT id, state FROM outbox ORDER BY id').all()).toEqual([
    { id: 'evt_done', state: 'queued' },
    { id: 'evt_failing', state: 'queued' },
    { id: 'evt_given_up', state: 'abandoned' },
    { id: 'evt_given_up_unsent', state: 'abandoned' },
    { id: 'evt_silent', state: 'queued' },
    { id: 'evt_unsent', state: 'pending' },
  ])
})

it('queues again at version 44 each failed agent that a review event reached, and keeps a comment', () => {
  const site = migratedSite(43)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-19T00:00:00.000Z'
  const event = (id: string, kind: string, review: string) =>
    site
      .prepare(
        `INSERT INTO outbox (id, site_id, kind, entry_id, payload, state, created_at, updated_at)
          VALUES (?1, 's', ?2, 'ent_a', ?3, 'abandoned', ?4, ?4)`,
      )
      .run(id, kind, JSON.stringify({ review: { id: review } }), at)
  const delivery = (event: string, subscriber: string, delivered: string | null) =>
    site
      .prepare(
        `INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, 1, ?4, ?5, ?5)`,
      )
      .run(`dlv_${event}_${subscriber}`, event, subscriber, delivered, at)
  const run = (review: string, agent: string, status: string) =>
    site
      .prepare(
        `INSERT INTO review_agent_runs (id, site_id, review_id, agent, status, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, ?4, ?5, ?5)`,
      )
      .run(`rar_${review}_${agent}`, review, agent, status, at)
  event('evt_a', 'review.requested', 'rev_a')
  event('evt_b', 'review.decided', 'rev_b')
  delivery('evt_a', 'agent:reached', at)
  delivery('evt_a', 'agent:missed', null)
  delivery('evt_a', 'agent:commented', at)
  delivery('evt_b', 'agent:reached', at)
  run('rev_a', 'reached', 'failed')
  run('rev_a', 'missed', 'failed')
  run('rev_a', 'commented', 'commented')
  run('rev_a', 'silent', 'failed')
  run('rev_b', 'reached', 'failed')

  for (const statement of SITE_MIGRATIONS[44 - 39] ?? []) site.exec(statement)

  expect(
    site.prepare('SELECT review_id, agent, status FROM review_agent_runs ORDER BY id').all(),
  ).toEqual([
    { review_id: 'rev_a', agent: 'commented', status: 'commented' },
    { review_id: 'rev_a', agent: 'missed', status: 'failed' },
    { review_id: 'rev_a', agent: 'reached', status: 'queued' },
    { review_id: 'rev_a', agent: 'silent', status: 'failed' },
    { review_id: 'rev_b', agent: 'reached', status: 'failed' },
  ])
})

it('finds at version 44 each failed run by its index in a list of the agents review events reached, with no scan of runs and no subquery per run', () => {
  const site = migratedSite()
  const backfill = (SITE_MIGRATIONS[44 - 39] ?? []).filter((statement) =>
    statement.startsWith('UPDATE review_agent_runs'),
  )

  expect(
    backfill.map((statement) =>
      site
        .prepare(`EXPLAIN QUERY PLAN ${statement}`)
        .all()
        .map((row) => row['detail']),
    ),
  ).toEqual([
    [
      'SEARCH review_agent_runs USING INDEX review_agent_runs_review_agent (review_id=?)',
      'LIST SUBQUERY 2',
      'SCAN o',
      'SEARCH d USING INDEX deliveries_event_subscriber (event_id=?)',
      'LIST SUBQUERY 1',
      'SCAN o',
      'SEARCH d USING INDEX deliveries_event_subscriber (event_id=?)',
      'CREATE BLOOM FILTER',
    ],
  ])
})
