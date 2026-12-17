import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'

export const LISTED = 'SELECT value FROM json_each'

export function oneOf(column: SQLWrapper, values: Iterable<string>): SQL {
  return sql`${column} in (${sql.raw(LISTED)}(${JSON.stringify([...new Set(values)])}))`
}

export function within(column: SQLWrapper, rows: SQLWrapper): SQL {
  return sql`${column} in ${rows}`
}

export function notWithin(column: SQLWrapper, rows: SQLWrapper): SQL {
  return sql`${column} not in ${rows}`
}
