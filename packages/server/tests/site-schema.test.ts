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
