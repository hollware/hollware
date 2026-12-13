import { HollwareError } from '@hollware/core'
import { and, eq, isNotNull, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'

import type {
  EntrySummaryView,
  FieldComparison,
  FieldMatch,
  IndexColumn,
  ListQuery,
} from '../ports.ts'
import { decodeCursor, type CursorPosition } from './cursor.ts'
import type { Db } from './d1.ts'
import { fieldIndex, indexedFields } from './field-index-schema.ts'
import { listEntriesQuery, pageOf } from './reads.ts'
import { entries } from './site-schema.ts'

const OPERATORS = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const

function valueOf(
  index: { readonly valueText: AnyColumn; readonly valueNumber: AnyColumn },
  column: IndexColumn,
): SQL<string | number | null> {
  return sql`${column === 'text' ? index.valueText : index.valueNumber}`
}

function comparison(column: IndexColumn, { op, value }: FieldComparison): SQL {
  const values = valueOf(fieldIndex, column)
  if (op === 'in') return sql`${values} in (select value from json_each(${JSON.stringify(value)}))`
  return sql`${values} ${sql.raw(OPERATORS[op])} ${value}`
}

function matching(site: string, collection: string, match: FieldMatch): SQL[] {
  const rows = (...conditions: (SQL | undefined)[]) =>
    sql`(select ${fieldIndex.entryId} from ${fieldIndex} where ${and(
      eq(fieldIndex.siteId, site),
      eq(fieldIndex.collection, collection),
      eq(fieldIndex.field, match.field),
      ...conditions,
    )})`
  const found =
    match.present === true || match.compare.length > 0
      ? [
          sql`${entries.id} in ${rows(...match.compare.map((one) => comparison(match.column, one)))}`,
        ]
      : []
  return match.present === false ? [...found, sql`${entries.id} not in ${rows()}`] : found
}

async function requireReady(
  db: Db,
  site: string,
  collection: string,
  fields: readonly string[],
): Promise<void> {
  const ready = await db
    .select({ field: indexedFields.field })
    .from(indexedFields)
    .where(
      and(
        eq(indexedFields.siteId, site),
        eq(indexedFields.collection, collection),
        isNotNull(indexedFields.readyAt),
      ),
    )
  const filling = fields.filter((field) => !ready.some((row) => row.field === field))
  if (filling.length > 0) {
    throw new HollwareError(
      'unavailable',
      `The index of ${filling.map((field) => `"${field}"`).join(', ')} in "${collection}" is still being filled.`,
      'Try again in a few minutes: the cron fills the index of a field after it is declared indexed.',
    )
  }
}

function tagOf(query: ListQuery): string {
  const order = query.orderBy
  return order === undefined ? '' : `:${order.field}:${order.ascending ? 'asc' : 'desc'}`
}

export function indexedListQuery(
  db: Db,
  site: string,
  query: ListQuery,
  cursor: CursorPosition | null,
) {
  const conditions = (query.where ?? []).flatMap((match) => matching(site, query.collection, match))
  const order = query.orderBy
  if (order === undefined) return listEntriesQuery(db, site, query, cursor, { conditions })
  const by = alias(fieldIndex, 'o')
  const key = valueOf(by, order.column)
  return listEntriesQuery(db, site, query, cursor, {
    conditions,
    key,
    id: sql`${by.entryId}`,
    ascending: order.ascending,
  }).innerJoin(
    by,
    and(
      eq(by.siteId, site),
      eq(by.collection, query.collection),
      eq(by.field, order.field),
      eq(by.entryId, entries.id),
      isNotNull(key),
    ),
  )
}

export async function listIndexed(
  db: Db,
  site: string,
  query: ListQuery,
): Promise<{ readonly entries: readonly EntrySummaryView[]; readonly nextCursor: string | null }> {
  await requireReady(db, site, query.collection, [
    ...(query.where ?? []).map((match) => match.field),
    ...(query.orderBy === undefined ? [] : [query.orderBy.field]),
  ])
  const tag = tagOf(query)
  const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor, query.view, tag)
  return pageOf(query, await indexedListQuery(db, site, query, cursor), tag)
}
