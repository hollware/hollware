import { DatabaseSync } from 'node:sqlite'
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api'

import * as siteSchema from '../../src/db/site-tables.ts'
import { SITE_BASELINE, SITE_BASELINE_VERSION, SITE_MIGRATIONS } from '../../src/site/migrations.ts'
import { SITE_TABLES } from './site-only.ts'

export function migratedSite(count = SITE_BASELINE_VERSION + SITE_MIGRATIONS.length): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  for (const statement of SITE_BASELINE) db.exec(statement)
  for (const statements of SITE_MIGRATIONS.slice(0, count - SITE_BASELINE_VERSION)) {
    for (const statement of statements) db.exec(statement)
  }
  return db
}

export async function describedSite(): Promise<DatabaseSync> {
  const db = new DatabaseSync(':memory:')
  const statements = await generateSQLiteMigration(
    await generateSQLiteDrizzleJson({}),
    await generateSQLiteDrizzleJson(siteSchema),
  )
  for (const statement of statements) db.exec(statement)
  return db
}

const normal = (sql: string) =>
  sql
    .replace(/"\w+"\."(\w+)"/g, '"$1"')
    .replace(/[`"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

function checksOf(sql: string): string[] {
  const checks: string[] = []
  for (const match of sql.matchAll(/CONSTRAINT "?(\w+)"? CHECK\(/g)) {
    let depth = 1
    let end = (match.index ?? 0) + match[0].length
    while (depth > 0 && end < sql.length) {
      if (sql[end] === '(') depth += 1
      if (sql[end] === ')') depth -= 1
      end += 1
    }
    checks.push(`${match[1]}: ${normal(sql.slice(match.index, end))}`)
  }
  return checks.sort()
}

export function tableShapes(db: DatabaseSync): Record<string, unknown> {
  const tables = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL %' AND name IN (SELECT value FROM json_each(?)) ORDER BY name",
    )
    .all(JSON.stringify(SITE_TABLES))
  return Object.fromEntries(
    tables.map((table) => {
      const name = String(table['name'])
      const rows = (query: string) => db.prepare(query).all(name)
      return [
        name,
        {
          columns: rows(
            'SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY name',
          ),
          indexes: db
            .prepare(
              "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name",
            )
            .all(name)
            .map((row) => normal(String(row['sql']))),
          uniques: rows(
            "SELECT (SELECT group_concat(name) FROM pragma_index_info(l.name)) AS columns FROM pragma_index_list(?) AS l WHERE l.origin = 'u' ORDER BY columns",
          ),
          foreignKeys: rows(
            'SELECT "table", group_concat("from") AS "from", group_concat("to") AS "to", on_update, on_delete FROM pragma_foreign_key_list(?) GROUP BY id ORDER BY "table", "from"',
          ),
          checks: checksOf(String(table['sql'])),
        },
      ]
    }),
  )
}
