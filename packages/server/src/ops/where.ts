import {
  HollwareError,
  type EntryOrder,
  type FieldFilter,
  type IndexKind,
  type ResolvedCollection,
} from '@hollware/core'

import type { FieldComparison, FieldMatch, FieldOrder, IndexColumn, View } from '../ports.ts'

type Operator = keyof FieldFilter

const SCALAR: readonly Operator[] = ['eq', 'ne', 'in', 'exists']
const RANGE: readonly Operator[] = [...SCALAR, 'lt', 'lte', 'gt', 'gte']

const OPERATORS: Readonly<Record<IndexKind, readonly Operator[]>> = {
  string: RANGE,
  date: RANGE,
  number: RANGE,
  boolean: SCALAR,
  strings: ['contains', 'exists'],
}

const TYPES: Readonly<Record<IndexKind, 'string' | 'number' | 'boolean'>> = {
  string: 'string',
  date: 'string',
  number: 'number',
  boolean: 'boolean',
  strings: 'string',
}

function invalid(message: string, fix: string): HollwareError {
  return new HollwareError('invalid_input', message, fix)
}

function indexedKind(collection: ResolvedCollection, field: string): IndexKind {
  const kind = collection.fields[field]?.index
  if (kind !== undefined && kind !== false) return kind
  const indexed = Object.keys(collection.fields).filter(
    (name) => collection.fields[name]?.index !== false,
  )
  throw invalid(
    `The field "${field}" of "${collection.name}" is not indexed, so where and orderBy cannot use it.`,
    indexed.length === 0
      ? `"${collection.name}" indexes no field: declare one with .meta(hollware({ index: true })).`
      : `Use an indexed field of "${collection.name}": ${indexed.join(', ')}.`,
  )
}

function stored(field: string, kind: IndexKind, value: unknown): string | number {
  if (typeof value !== TYPES[kind]) {
    throw invalid(
      `The field "${field}" is compared with ${JSON.stringify(value)}, but it holds a ${TYPES[kind]}.`,
      `Compare "${field}" with a ${TYPES[kind]}.`,
    )
  }
  return typeof value === 'boolean' ? Number(value) : (value as string | number)
}

function matchOf(collection: ResolvedCollection, field: string, filter: FieldFilter): FieldMatch {
  const kind = indexedKind(collection, field)
  const compare: FieldComparison[] = []
  for (const [operator, value] of Object.entries(filter) as [Operator, unknown][]) {
    if (!OPERATORS[kind].includes(operator)) {
      throw invalid(
        `The field "${field}" is indexed as ${kind}, which ${operator} does not compare.`,
        `Use ${OPERATORS[kind].join(', ')} on "${field}".`,
      )
    }
    if (operator === 'exists') continue
    compare.push({
      op: operator === 'contains' ? 'eq' : operator,
      value: Array.isArray(value)
        ? value.map((one) => stored(field, kind, one))
        : stored(field, kind, value),
    })
  }
  return {
    field,
    column: columnOf(kind),
    present: filter.exists ?? null,
    compare,
  }
}

function columnOf(kind: IndexKind): IndexColumn {
  return kind === 'number' || kind === 'boolean' ? 'number' : 'text'
}

export function indexedQuery(
  collection: ResolvedCollection,
  view: View,
  input: { readonly where?: Readonly<Record<string, FieldFilter>>; readonly orderBy?: EntryOrder },
): { readonly where?: readonly FieldMatch[]; readonly orderBy?: FieldOrder } {
  if (view === 'head') {
    throw invalid(
      'where and orderBy read what the site publishes or a preview shows, not drafts.',
      'Pass published: true, or leave where and orderBy out.',
    )
  }
  const order = input.orderBy
  const kind = order === undefined ? null : indexedKind(collection, order.field)
  if (kind === 'strings') {
    throw invalid(
      `The field "${order?.field}" holds a list of strings, which has no order.`,
      'Order by an indexed field that holds one value.',
    )
  }
  return {
    ...(input.where === undefined
      ? {}
      : {
          where: Object.entries(input.where).map(([field, filter]) =>
            matchOf(collection, field, filter),
          ),
        }),
    ...(order === undefined || kind === null
      ? {}
      : {
          orderBy: {
            field: order.field,
            column: columnOf(kind),
            ascending: order.direction !== 'desc',
          },
        }),
  }
}
