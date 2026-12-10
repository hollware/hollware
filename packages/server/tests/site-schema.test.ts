import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vite-plus/test'

import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
import { siteObjects, siteSchemaFromD1, withoutForeignKeysOutside } from './support/site-schema.ts'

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
