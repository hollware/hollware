import { getTableName, is } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'

import type { D1Like } from '../../src/db/index.ts'
import * as schema from '../../src/db/schema.ts'
import { SITE_TABLES } from '../../src/site/tables.ts'

const ELSEWHERE = new Set<string>(
  Object.values(schema)
    .filter((value) => is(value, SQLiteTable))
    .map((table) => getTableName(table))
    .filter((name) => !SITE_TABLES.includes(name)),
)

export function tablesNamedIn(query: string): string[] {
  return [...query.matchAll(/\b(?:from|join|into|update)\s+[`"]?([a-z_0-9]+)[`"]?/gi)].map(
    ([, name]) => name ?? '',
  )
}

export function outsideTheSite(query: string): string[] {
  return tablesNamedIn(query).filter((name) => ELSEWHERE.has(name))
}

export function siteOnly(db: D1Database): D1Like {
  return {
    prepare(query) {
      const outside = outsideTheSite(query)
      if (outside.length > 0) {
        throw new Error(`The store of a site named ${outside.join(', ')}: ${query}`)
      }
      return db.prepare(query)
    },
    batch: (statements) => db.batch(statements),
  }
}
