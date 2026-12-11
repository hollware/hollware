import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { SITE_TABLES } from '../../src/site/tables.ts'

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations')

export interface SchemaObject {
  readonly type: string
  readonly name: string
  readonly sql: string
}

export function migratedD1(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  const files = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql'))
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

export function siteSchemaFromD1(): SchemaObject[] {
  return siteObjects(migratedD1())
    .filter((object) => !isFence(object))
    .map((object) => ({
      ...object,
      sql: object.type === 'table' ? withoutForeignKeysOutside(object.sql) : object.sql,
    }))
}
