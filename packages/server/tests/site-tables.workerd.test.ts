import { expect, it } from 'vitest'

import { outsideTheSite, SITE_TABLES, tablesNamedIn } from './support/site-only.ts'
import { siteSql } from './support/store.ts'

it('names the tables a statement reads and writes', () => {
  expect(
    tablesNamedIn(
      'insert into "reviews" select * from `entries` e join users on 1 where x in (select id from "members")',
    ),
  ).toEqual(['reviews', 'entries', 'users', 'members'])
  expect(outsideTheSite('select name from "users" join entries on 1')).toEqual(['users'])
})

it('keeps every table of a site in its SiteStore', async () => {
  const { results } = await siteSql('tests:tables')
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string }>()
  const tables = results.map((row) => row.name)
  expect(SITE_TABLES.filter((name) => !tables.includes(name))).toEqual([])
})

it('fires no trigger of a site table that reaches outside the site', async () => {
  const { results } = await siteSql('tests:tables')
    .prepare("SELECT name, tbl_name AS tableName, sql FROM sqlite_master WHERE type = 'trigger'")
    .all<{ name: string; tableName: string; sql: string }>()
  const reaching = results
    .filter((trigger) => SITE_TABLES.includes(trigger.tableName))
    .filter((trigger) => outsideTheSite(trigger.sql).length > 0)
    .map((trigger) => trigger.name)
  expect(reaching).toEqual([])
})
