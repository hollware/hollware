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
import { entries, revisions } from './site-schema.ts'

const OPERATORS = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const

interface IndexValues {
  readonly valueText: AnyColumn | SQL
  readonly valueNumber: AnyColumn | SQL
}

const revisionValues: IndexValues = {
  valueText: sql`iif(v.type = 'text', v.value, null)`,
  valueNumber: sql`iif(v.type = 'text', null, v.value)`,
}

function valueOf(index: IndexValues, column: IndexColumn): SQL<string | number | null> {
  return sql`${column === 'text' ? index.valueText : index.valueNumber}`
}

function comparison(index: IndexValues, column: IndexColumn, { op, value }: FieldComparison): SQL {
  const values = valueOf(index, column)
  if (op === 'in') return sql`${values} in (select value from json_each(${JSON.stringify(value)}))`
  return sql`${values} ${sql.raw(OPERATORS[op])} ${value}`
}

function valuesInRevision(field: string, ...conditions: SQL[]): SQL {
  return sql`from json_each(${revisions.frontmatter}) j, json_each(iif(j.type = 'array', j.value, json_array(j.value))) v where ${and(
    sql`j.key = ${field} and v.type in ('text', 'integer', 'real')`,
    ...conditions,
  )}`
}

function matching(
  match: FieldMatch,
  index: IndexValues,
  rows: (...conditions: SQL[]) => SQL,
): SQL[] {
  const found =
    match.present === true || match.compare.length > 0
      ? [rows(...match.compare.map((one) => comparison(index, match.column, one)))]
      : []
  return match.present === false ? [...found, sql`not ${rows()}`] : found
}

function inRevision(match: FieldMatch): SQL[] {
  return matching(
    match,
    revisionValues,
    (...conditions) => sql`exists (select 1 ${valuesInRevision(match.field, ...conditions)})`,
  )
}

function inIndex(site: string, collection: string, match: FieldMatch): SQL[] {
  return matching(
    match,
    fieldIndex,
    (...conditions) =>
      sql`${entries.id} in (select ${fieldIndex.entryId} from ${fieldIndex} where ${and(
        eq(fieldIndex.siteId, site),
        eq(fieldIndex.collection, collection),
        eq(fieldIndex.field, match.field),
        ...conditions,
      )})`,
  )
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
  others: readonly SQL[] = [],
) {
  const candidate = query.view !== 'published'
  const conditions = [
    ...others,
    ...(query.where ?? []).flatMap((match) =>
      candidate ? inRevision(match) : inIndex(site, query.collection, match),
    ),
  ]
  const order = query.orderBy
  if (order === undefined) return listEntriesQuery(db, site, query, cursor, { conditions })
  if (candidate) {
    const key = sql<
      string | number | null
    >`(select ${valueOf(revisionValues, order.column)} ${valuesInRevision(order.field)})`
    return listEntriesQuery(db, site, query, cursor, {
      conditions: [...conditions, sql`${key} is not null`],
      key,
      ascending: order.ascending,
    })
  }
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
  if (query.view === 'published') {
    await requireReady(db, site, query.collection, [
      ...(query.where ?? []).map((match) => match.field),
      ...(query.orderBy === undefined ? [] : [query.orderBy.field]),
    ])
  }
  const tag = tagOf(query)
  const cursor =
    query.cursor === undefined
      ? null
      : decodeCursor(query.cursor, query.view, tag, query.collection)
  if ((query.fallbacks ?? []).length > 0) {
    return (await import('./fallbacks.ts')).pageFallingBack(db, site, query, tag, (one, others) =>
      indexedListQuery(db, site, one, cursor, others),
    )
  }
  return pageOf(query, await indexedListQuery(db, site, query, cursor), tag)
}
