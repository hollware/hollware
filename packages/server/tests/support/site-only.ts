import { getTableName, is } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'

import * as schema from '../../src/db/schema.ts'
import * as siteSchema from '../../src/db/site-tables.ts'

const namesOf = (module: Record<string, unknown>) =>
  Object.values(module)
    .filter((value) => is(value, SQLiteTable))
    .map((table) => getTableName(table))

export const SITE_TABLES: readonly string[] = [...namesOf(siteSchema), 'entries_fts']

const ELSEWHERE = new Set<string>(namesOf(schema).filter((name) => !SITE_TABLES.includes(name)))

export function tablesNamedIn(query: string): string[] {
  return [...query.matchAll(/\b(?:from|join|into|update)\s+[`"]?([a-z_0-9]+)[`"]?/gi)].map(
    ([, name]) => name ?? '',
  )
}

export function outsideTheSite(query: string): string[] {
  return tablesNamedIn(query).filter((name) => ELSEWHERE.has(name))
}
