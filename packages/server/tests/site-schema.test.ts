import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vite-plus/test'

import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
import { BOTH_STORES, SITE_TABLES } from '../src/site/tables.ts'
import {
  isFence,
  migratedD1,
  siteObjects,
  siteSchemaFromD1,
  withoutForeignKeysOutside,
} from './support/site-schema.ts'

it('builds in a site the tables, indexes and triggers of the site that the D1 migrations leave', () => {
  const site = new DatabaseSync(':memory:')
  for (const statements of SITE_MIGRATIONS) for (const statement of statements) site.exec(statement)
  expect(siteObjects(site)).toEqual(siteSchemaFromD1())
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

it('fences in D1 the inserts, updates and deletes of every table of the site but those both stores keep, and nothing in the object', () => {
  const site = new DatabaseSync(':memory:')
  for (const statements of SITE_MIGRATIONS) for (const statement of statements) site.exec(statement)
  const fences = siteObjects(migratedD1()).filter(isFence)

  expect(fences.map((fence) => fence.name).sort()).toEqual(
    SITE_TABLES.filter((table) => !BOTH_STORES.includes(table) && table !== 'entries_fts')
      .flatMap((table) => [
        `${table}_delete_fence`,
        `${table}_insert_fence`,
        `${table}_update_fence`,
      ])
      .sort(),
  )
  expect(siteObjects(site).filter(isFence)).toEqual([])
})

it('journals in a SiteStore that a move left moving once it builds the journal, and in no other', () => {
  const site = new DatabaseSync(':memory:')
  for (const statements of SITE_MIGRATIONS.slice(0, 9)) {
    for (const statement of statements) site.exec(statement)
  }
  site.exec(
    "INSERT INTO sites (id, created_at, updated_at, store) VALUES ('moved', 'now', 'now', 'moving')",
  )
  for (const statement of SITE_MIGRATIONS[9] ?? []) site.exec(statement)

  expect(site.prepare("SELECT store FROM sites WHERE id = 'moved'").get()).toEqual({ store: 'd1' })
})
