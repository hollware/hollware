import { expect, it } from 'vite-plus/test'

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
