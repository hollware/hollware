import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'

export const LISTED = 'SELECT value FROM json_each'

const LIST_BYTES = 1_000_000

const encoder = new TextEncoder()

export function listsOf(values: Iterable<string>): string[] {
  const lists: string[][] = [[]]
  let bytes = 1
  for (const value of new Set(values)) {
    const size = encoder.encode(JSON.stringify(value)).length + 1
    if (bytes > 1 && bytes + size > LIST_BYTES) {
      lists.push([])
      bytes = 1
    }
    lists.at(-1)?.push(value)
    bytes += size
  }
  return lists.map((list) => JSON.stringify(list))
}

export function oneOf(column: SQLWrapper, values: Iterable<string>): SQL {
  const within = listsOf(values).map((list) => sql`${column} in (${sql.raw(LISTED)}(${list}))`)
  return sql`(${sql.join(within, sql` or `)})`
}

export function within(column: SQLWrapper, rows: SQLWrapper): SQL {
  return sql`${column} in ${rows}`
}

export function notWithin(column: SQLWrapper, rows: SQLWrapper): SQL {
  return sql`${column} not in ${rows}`
}
