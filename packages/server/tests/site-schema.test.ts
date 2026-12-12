import { expect, it } from 'vite-plus/test'

import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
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

it('builds in a site, with all its migrations, the tables, columns, indexes, keys and checks of src/db/site-schema.ts', async () => {
  expect(SITE_MIGRATIONS.length).toBeGreaterThan(KEPT_IN_D1_UNTIL)
  expect(tableShapes(migratedSite())).toEqual(tableShapes(await describedSite()))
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
