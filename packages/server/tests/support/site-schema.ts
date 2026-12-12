import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api'

import * as siteSchema from '../../src/db/site-schema.ts'
import { SITE_MIGRATIONS } from '../../src/site/migrations.ts'
import { SITE_TABLES } from './site-only.ts'

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations')

export interface SchemaObject {
  readonly type: string
  readonly name: string
  readonly sql: string
}

export function migratedD1(before: string): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  const files = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql') && file < before)
    .sort()
  for (const file of files) {
    for (const statement of readFileSync(join(MIGRATIONS, file), 'utf8').split(
      '--> statement-breakpoint',
    )) {
      if (statement.trim() !== '') db.exec(statement)
    }
  }
  return db
}

export function migratedSite(count = SITE_MIGRATIONS.length): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  for (const statements of SITE_MIGRATIONS.slice(0, count)) {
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

export function siteObjects(db: DatabaseSync): SchemaObject[] {
  const order = { table: 0, index: 1, trigger: 2 }
  return db
    .prepare(
      "SELECT type, name, tbl_name AS tableName, sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table', 'index', 'trigger') ORDER BY rowid",
    )
    .all()
    .flatMap((row) => {
      const type = String(row['type'])
      const tableName = String(row['tableName'])
      if (!SITE_TABLES.includes(tableName)) return []
      return [{ type, name: String(row['name']), sql: String(row['sql']) }]
    })
    .sort(
      (a, b) =>
        (order[a.type === 'index' || a.type === 'trigger' ? a.type : 'table'] ?? 0) -
        (order[b.type === 'index' || b.type === 'trigger' ? b.type : 'table'] ?? 0),
    )
}

export function withoutForeignKeysOutside(sql: string): string {
  const lines = sql.split('\n')
  const kept = lines.filter((line) => {
    const target = /^\s*FOREIGN KEY \([^)]*\) REFERENCES [`"]?(\w+)[`"]?/.exec(line)?.[1]
    return target === undefined || SITE_TABLES.includes(target)
  })
  return kept
    .map((line, index) =>
      kept[index + 1]?.startsWith(')') === true ? line.replace(/,\s*$/, '') : line,
    )
    .join('\n')
}

export const isFence = (object: SchemaObject) =>
  object.type === 'trigger' && object.name.endsWith('_fence')

export function siteSchemaOfD1(db: DatabaseSync): SchemaObject[] {
  return siteObjects(db)
    .filter((object) => !isFence(object))
    .map((object) => ({
      ...object,
      sql: object.type === 'table' ? withoutForeignKeysOutside(object.sql) : object.sql,
    }))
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
