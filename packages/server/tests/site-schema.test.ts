import { expect, it } from 'vite-plus/test'

import { independentOf } from '../src/ops/evidence.ts'
import { menuChanges } from '../src/ops/promotion.ts'
import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
import { SITE_TABLES } from './support/site-only.ts'
import {
  describedSite,
  migratedD1,
  migratedSite,
  siteObjects,
  siteSchemaOfD1,
  tableShapes,
  withoutForeignKeysOutside,
} from './support/site-schema.ts'

const KEPT_IN_D1_UNTIL = 16

it('builds in a site, with the migrations of a site that D1 shared, the tables, indexes and triggers of the site that D1 held before it dropped them', () => {
  expect(siteObjects(migratedSite(KEPT_IN_D1_UNTIL))).toEqual(
    siteSchemaOfD1(migratedD1('0064_d1_without_content.sql')),
  )
})

it('builds in a site, with all its migrations, the tables, columns, indexes, keys and checks of src/db/site-tables.ts', async () => {
  expect(SITE_MIGRATIONS.length).toBeGreaterThan(KEPT_IN_D1_UNTIL)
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

it('keeps the foreign keys to the tables of the site, and drops the others', () => {
  expect(
    withoutForeignKeysOutside(
      [
        'CREATE TABLE `reviews` (',
        '\t`id` text PRIMARY KEY NOT NULL,',
        '\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`),',
        '\tFOREIGN KEY (`requested_by`) REFERENCES `users`(`id`)',
        ')',
      ].join('\n'),
    ),
  ).toBe(
    [
      'CREATE TABLE `reviews` (',
      '\t`id` text PRIMARY KEY NOT NULL,',
      '\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`)',
      ')',
    ].join('\n'),
  )
})

it('journals in a SiteStore that a move left moving once it builds the journal, and in no other', () => {
  const site = migratedSite(9)
  site.exec(
    "INSERT INTO sites (id, created_at, updated_at, store) VALUES ('moved', 'now', 'now', 'moving')",
  )
  for (const statement of SITE_MIGRATIONS[9] ?? []) site.exec(statement)

  expect(site.prepare("SELECT store FROM sites WHERE id = 'moved'").get()).toEqual({ store: 'd1' })
})

it('bases each item of an open ChangeSet on what its entry publishes, at version 18 of a site', () => {
  const site = migratedSite(17)
  const at = '2026-12-12T00:00:00.000Z'
  site.exec(`INSERT INTO sites (id, created_at, updated_at) VALUES ('s', '${at}', '${at}')`)
  for (const [entry, status, published] of [
    ['ent_live', 'published', 'rev_live'],
    ['ent_draft', 'draft', null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev,
          published_rev, published_at, published_sort_key, created_at, updated_at)
          VALUES (?1, 's', 'blog', 'en', ?1, ?2, 1, ?3, ?4, ?5, ?5, ?6, ?6)`,
      )
      .run(entry, status, published ?? 'rev_draft', published, published === null ? null : at, at)
  }
  for (const [changeset, status, abandoned] of [
    ['chs_open', 'open', null],
    ['chs_gone', 'abandoned', at],
  ] as const) {
    site
      .prepare(
        `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, abandoned_at,
          created_at, updated_at) VALUES (?1, 's', 'A', ?2, 'user', 'usr_a', ?3, ?4, ?4)`,
      )
      .run(changeset, status, abandoned, at)
    for (const entry of ['ent_live', 'ent_draft']) {
      site
        .prepare(
          `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, created_at,
            updated_at) VALUES (?1, 's', ?2, ?3, 2, ?4, ?4)`,
        )
        .run(`${changeset}-${entry}`, changeset, entry, at)
    }
  }

  for (const statement of SITE_MIGRATIONS[17] ?? []) site.exec(statement)

  expect(
    site.prepare('SELECT id, base_revision_id FROM changeset_items ORDER BY id').all(),
  ).toEqual([
    { id: 'chs_gone-ent_draft', base_revision_id: null },
    { id: 'chs_gone-ent_live', base_revision_id: null },
    { id: 'chs_open-ent_draft', base_revision_id: null },
    { id: 'chs_open-ent_live', base_revision_id: 'rev_live' },
  ])
})

it('bases each item of an open ChangeSet on the place of its entry, and gives each review at the generation of its ChangeSet what it saw, at version 22 of a site', () => {
  const site = migratedSite(21)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-13T00:00:00.000Z'
  site.exec(`INSERT INTO sites (id, created_at, updated_at) VALUES ('s', '${at}', '${at}')`)
  for (const [entry, path, changeset] of [
    ['ent_live', 'docs/live', null],
    ['ent_born', 'born', 'chs_open'],
    ['ent_gone', 'gone', null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version,
          head_rev, changeset_id, deleted_at, created_at, updated_at)
          VALUES (?1, 's', 'blog', 'en', ?1, ?2, 'draft', 1, 'rev_head', ?3, ?4, ?5, ?5)`,
      )
      .run(entry, path, changeset, entry === 'ent_gone' ? at : null, at)
  }
  for (const [changeset, status, abandoned] of [
    ['chs_open', 'open', null],
    ['chs_gone', 'abandoned', at],
  ] as const) {
    site
      .prepare(
        `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, abandoned_at,
          created_at, updated_at) VALUES (?1, 's', 'A', ?2, 'user', 'usr_a', ?3, ?4, ?4)`,
      )
      .run(changeset, status, abandoned, at)
  }
  for (const [id, changeset, entry, revision, slug, unpublish] of [
    ['csi_live', 'chs_open', 'ent_live', null, 'moved', 1],
    ['csi_born', 'chs_open', 'ent_born', 'rev_born', null, 0],
    ['csi_gone', 'chs_open', 'ent_gone', null, null, 1],
    ['csi_old', 'chs_gone', 'ent_live', 'rev_old', null, 0],
  ] as const) {
    site
      .prepare(
        `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, revision_id, version,
          slug, slug_path, unpublish, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, ?4, 2, ?5, ?5, ?6, ?7, ?7)`,
      )
      .run(id, changeset, entry, revision, slug, unpublish, at)
  }
  const generation = Number(
    site.prepare("SELECT generation FROM changesets WHERE id = 'chs_open'").get()?.['generation'],
  )
  for (const [id, changeset, status, seen, decided] of [
    ['rvw_now', 'chs_open', 'approved', generation, 1],
    ['rvw_sent_back', 'chs_open', 'changes_requested', generation, 2],
    ['rvw_before', 'chs_open', 'approved', generation - 1, 3],
    ['rvw_pending', 'chs_gone', 'pending', 1, null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status,
          requested_by, decided_by, decided_at, decision, base_activation_seq, created_at, updated_at)
          VALUES (?1, 's', ?2, ?3, 'h', ?4, 'usr_a', ?5, ?6, ?7, ?8, ?9, ?9)`,
      )
      .run(
        id,
        changeset,
        seen,
        status,
        decided === null ? null : 'usr_b',
        decided === null ? null : at,
        decided,
        status === 'approved' ? 0 : null,
        at,
      )
  }

  for (const statement of SITE_MIGRATIONS[21] ?? []) site.exec(statement)

  expect(site.prepare('SELECT id, base_slug_path FROM changeset_items ORDER BY id').all()).toEqual([
    { id: 'csi_born', base_slug_path: 'born' },
    { id: 'csi_gone', base_slug_path: 'gone' },
    { id: 'csi_live', base_slug_path: 'docs/live' },
    { id: 'csi_old', base_slug_path: null },
  ])
  expect(
    site
      .prepare('SELECT id, items FROM changeset_reviews ORDER BY id')
      .all()
      .map((row) => {
        const items: { entry: string }[] | null = JSON.parse(String(row['items'] ?? 'null'))
        return {
          id: row['id'],
          items: items?.sort((a, b) => a.entry.localeCompare(b.entry)) ?? null,
        }
      }),
  ).toEqual([
    { id: 'rvw_before', items: null },
    {
      id: 'rvw_now',
      items: [
        { entry: 'ent_born', revision: 'rev_born', slugPath: null, unpublish: false },
        { entry: 'ent_live', revision: null, slugPath: 'moved', unpublish: true },
      ],
    },
    { id: 'rvw_pending', items: null },
    { id: 'rvw_sent_back', items: null },
  ])
  expect(
    site.prepare("SELECT generation FROM changesets WHERE id = 'chs_open'").get()?.['generation'],
  ).toBe(generation)
})

it('keys each page by the id of its entry, at version 23 of a site', () => {
  const site = migratedSite(22)
  const at = '2026-12-13T00:00:00.000Z'
  site.exec(`INSERT INTO sites (id, created_at, updated_at) VALUES ('s', '${at}', '${at}')`)
  for (const [entry, collection] of [
    ['ent_one', 'docs'],
    ['ent_two', 'blog'],
  ] as const) {
    site
      .prepare(
        `INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev,
          created_at, updated_at) VALUES (?1, 's', ?2, 'en', ?1, 'draft', 1, 'rev_head', ?3, ?3)`,
      )
      .run(entry, collection, at)
  }

  for (const statement of SITE_MIGRATIONS[22] ?? []) site.exec(statement)

  expect(site.prepare('SELECT id, page_key FROM entries ORDER BY id').all()).toEqual([
    { id: 'ent_one', page_key: 'ent_one' },
    { id: 'ent_two', page_key: 'ent_two' },
  ])
})

it('gives each revision of a translation the revision of its source in the default locale that was the latest when it was written, at version 28 of a site', () => {
  const site = migratedSite(27)
  site.exec('PRAGMA foreign_keys = OFF')
  site.exec(
    `INSERT INTO sites (id, definition, created_at, updated_at) VALUES ('s', '{"defaultLocale":"en"}', 'a', 'a')`,
  )
  for (const [entry, locale, group, deleted] of [
    ['ent_en', 'en', 'g', null],
    ['ent_es', 'es', 'g', null],
    ['ent_fr', 'fr', 'g', null],
    ['ent_solo', 'es', null, null],
    ['ent_old_en', 'en', 'h', 'x'],
    ['ent_de', 'de', 'h', null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO entries (id, site_id, collection, locale, slug, translation_group, status,
          version, head_rev, deleted_at, created_at, updated_at)
          VALUES (?1, 's', 'blog', ?2, ?1, ?3, 'draft', 1, 'rev', ?4, 'a', 'a')`,
      )
      .run(entry, locale, group, deleted)
  }
  for (const [revision, entry, at, changeset] of [
    ['rev_en1', 'ent_en', '2026-01-02', null],
    ['rev_fr1', 'ent_fr', '2026-01-01', null],
    ['rev_es1', 'ent_es', '2026-01-03', null],
    ['rev_en_cs', 'ent_en', '2026-01-04', 'chs_x'],
    ['rev_en2', 'ent_en', '2026-01-05', null],
    ['rev_es2', 'ent_es', '2026-01-05', null],
    ['rev_en3', 'ent_en', '2026-01-06', null],
    ['rev_solo', 'ent_solo', '2026-01-07', null],
    ['rev_old_en', 'ent_old_en', '2026-01-01', null],
    ['rev_de', 'ent_de', '2026-01-08', null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document,
          comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id,
          changeset_id, created_at, updated_at)
          VALUES (?1, 's', ?2, '', '{}', '{}', '1', '1', 0, '{}', 'user', 'usr_a', ?3, ?4, ?4)`,
      )
      .run(revision, entry, changeset, at)
  }

  for (const statement of SITE_MIGRATIONS[27] ?? []) site.exec(statement)

  expect(
    site.prepare('SELECT id, source_locale, source_revision_id FROM revisions ORDER BY id').all(),
  ).toEqual([
    { id: 'rev_de', source_locale: 'en', source_revision_id: null },
    { id: 'rev_en1', source_locale: null, source_revision_id: null },
    { id: 'rev_en2', source_locale: null, source_revision_id: null },
    { id: 'rev_en3', source_locale: null, source_revision_id: null },
    { id: 'rev_en_cs', source_locale: null, source_revision_id: null },
    { id: 'rev_es1', source_locale: 'en', source_revision_id: 'rev_en1' },
    { id: 'rev_es2', source_locale: 'en', source_revision_id: 'rev_en2' },
    { id: 'rev_fr1', source_locale: 'en', source_revision_id: null },
    { id: 'rev_old_en', source_locale: null, source_revision_id: null },
    { id: 'rev_solo', source_locale: null, source_revision_id: null },
  ])
  expect(() =>
    site.exec("UPDATE revisions SET source_revision_id = 'rev_en3' WHERE id = 'rev_es2'"),
  ).toThrow('append-only: only the derived columns of a revision change')
})

it('bases each change of the definition a ChangeSet holds on the live value at its path, and a menu set over an earlier revision on none, at version 32 of a site', () => {
  const site = migratedSite(31)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-15T00:00:00.000Z'
  const definition = {
    locales: ['en'],
    menus: { main: { revision: 2, label: {}, items: [] } },
    contentVersions: { docs: { aliases: { stable: 'v1' } } },
  }
  site
    .prepare(
      `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES ('s', ?1, 1, ?2, ?2)`,
    )
    .run(JSON.stringify(definition), at)
  for (const [id, path, value] of [
    ['csv_fresh', ['menus', 'main'], { revision: 3, label: {}, items: [] }],
    ['csv_stale', ['menus', 'footer'], { revision: 2, label: {}, items: [] }],
    ['csv_new', ['menus', 'side'], { revision: 1, label: {}, items: [] }],
    ['csv_alias', ['contentVersions', 'docs', 'aliases', 'stable'], 'v2'],
    ['csv_gone', ['contentVersions', 'docs', 'aliases', 'next'], null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
          VALUES (?1, 's', 'chs_open', ?2, ?3, ?4, ?4)`,
      )
      .run(id, JSON.stringify(path), value === null ? null : JSON.stringify(value), at)
  }

  for (const statement of SITE_MIGRATIONS[31] ?? []) site.exec(statement)

  expect(
    site.prepare('SELECT id, base, revision FROM changeset_versions ORDER BY id').all(),
  ).toEqual([
    { id: 'csv_alias', base: '["v1"]', revision: 1 },
    { id: 'csv_fresh', base: '[{"revision":2,"label":{},"items":[]}]', revision: 1 },
    { id: 'csv_gone', base: '[]', revision: 1 },
    { id: 'csv_new', base: '[]', revision: 1 },
    { id: 'csv_stale', base: null, revision: 1 },
  ])
})

it('holds stale at version 32 a menu deletion recorded before the base of a change was kept, once another ChangeSet published a later revision, since what it deleted is unknown', () => {
  const site = migratedSite(31)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-15T00:00:00.000Z'
  const definition = {
    locales: ['en'],
    menus: { main: { revision: 2, label: {}, items: [] } },
  }
  site
    .prepare(
      `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES ('s', ?1, 1, ?2, ?2)`,
    )
    .run(JSON.stringify(definition), at)
  for (const [id, path] of [
    ['csv_drop', ['menus', 'main']],
    ['csv_absent', ['menus', 'side']],
  ] as const) {
    site
      .prepare(
        `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
          VALUES (?1, 's', 'chs_old', ?2, NULL, ?3, ?3)`,
      )
      .run(id, JSON.stringify(path), at)
  }

  for (const statement of SITE_MIGRATIONS[31] ?? []) site.exec(statement)

  const changes = site
    .prepare('SELECT id, path, value, base, revision FROM changeset_versions ORDER BY id')
    .all()
  expect(changes.map((change) => ({ id: change['id'], base: change['base'] }))).toEqual([
    { id: 'csv_absent', base: null },
    { id: 'csv_drop', base: null },
  ])
  expect(
    menuChanges({
      version: 1,
      definition: JSON.stringify(definition),
      changes: changes.map((change) => ({
        path: JSON.parse(String(change['path'])),
        value: null,
        base: null,
        revision: Number(change['revision']),
      })),
    }),
  ).toEqual([{ name: 'main', change: 'deleted', revision: null, liveRevision: 2, stale: true }])
})

it('records at version 33 who is known to have written each ChangeSet before, and that the rest is unknown', () => {
  const site = migratedSite(32)
  site.exec('PRAGMA foreign_keys = OFF')
  const at = '2026-12-15T00:00:00.000Z'
  site.exec(
    `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES ('s', '{}', 1, '${at}', '${at}')`,
  )
  site.exec(
    `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
      VALUES ('chs_old', 's', 'Old', 'open', 'token', 'usr_author', 'tok_a', '2026-11-30T00:00:00.000Z', '${at}')`,
  )
  for (const [id, user, token] of [
    ['rev_1', 'usr_author', 'tok_a'],
    ['rev_2', 'usr_helper', null],
    ['rev_3', 'usr_helper', null],
  ] as const) {
    site
      .prepare(
        `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, actor_token_id, changeset_id, created_at, updated_at)
          VALUES (?1, 's', 'ent_a', '', '{}', '{}', '1', '1', 0, '{}', ?2, ?3, ?4, 'chs_old', ?5, ?5)`,
      )
      .run(
        id,
        token === null ? 'user' : 'token',
        user,
        token,
        `2026-12-0${id.at(-1)}T00:00:00.000Z`,
      )
  }
  site.exec(
    `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, created_at, updated_at)
      VALUES ('rvw_old', 's', 'chs_old', 1, 'h', 'pending', 'usr_asker', '${at}', '${at}')`,
  )

  for (const statement of SITE_MIGRATIONS[32] ?? []) site.exec(statement)

  const contributors = site
    .prepare(
      `SELECT operation_id, actor_kind, actor_user_id, actor_token_id, created_at FROM changeset_contributors
        WHERE changeset_id = 'chs_old' ORDER BY rowid`,
    )
    .all()
  expect(contributors).toEqual([
    {
      operation_id: null,
      actor_kind: 'token',
      actor_user_id: 'usr_author',
      actor_token_id: 'tok_a',
      created_at: '2026-11-30T00:00:00.000Z',
    },
    {
      operation_id: null,
      actor_kind: 'user',
      actor_user_id: 'usr_helper',
      actor_token_id: null,
      created_at: '2026-12-02T00:00:00.000Z',
    },
    {
      operation_id: null,
      actor_kind: null,
      actor_user_id: 'usr_asker',
      actor_token_id: null,
      created_at: at,
    },
    {
      operation_id: null,
      actor_kind: null,
      actor_user_id: null,
      actor_token_id: null,
      created_at: at,
    },
  ])
  expect(
    independentOf(
      contributors.map((row) => ({
        operation: null,
        actorKind: null,
        userId: row['actor_user_id'] === null ? null : String(row['actor_user_id']),
        tokenId: null,
        grantId: null,
        onBehalfOf: null,
        agent: null,
      })),
      { userId: 'usr_stranger', onBehalfOf: null },
    ),
  ).toBe(false)
})

it('counts at version 39 no definition of a ChangeSet below a revision it may have had, and leaves its generation and contributors as they were', () => {
  const site = migratedSite(31)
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
  for (const statements of SITE_MIGRATIONS.slice(31, 38)) {
    for (const statement of statements) site.exec(statement)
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

  for (const statement of SITE_MIGRATIONS[38] ?? []) site.exec(statement)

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
