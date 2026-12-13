import { canonicalJson, sha256Hex } from '../contracts/hash.ts'
import { DEFAULT_SECTION_SPLIT } from './constants.ts'
import type { Problems } from './config-error.ts'
import { resolveSchema, toJsonSchema } from './json-schema.ts'
import type { ResolvedCollection } from './types.ts'
import { isRecord, itemPath, type JsonObject, keyPath, quote, wrongType } from './values.ts'

export const FIELD_META_KEY = 'x-hollware'

export const MERGE_RULES = ['value', 'union', 'latest', 'conflict'] as const
export type MergeRule = (typeof MERGE_RULES)[number]

export const INDEX_KINDS = ['string', 'date', 'number', 'boolean', 'strings'] as const
export type IndexKind = (typeof INDEX_KINDS)[number]

export const REFERENCE_KEYS = ['slug', 'id'] as const
export type ReferenceKey = (typeof REFERENCE_KEYS)[number]

export interface FieldReference {
  readonly collection: string
  readonly by: ReferenceKey
}

export interface FieldMeta {
  readonly merge?: MergeRule
  readonly localized?: boolean
  readonly reference?: { readonly collection: string; readonly by?: ReferenceKey }
  readonly index?: boolean
}

export interface ResolvedFieldMeta {
  readonly merge: MergeRule
  readonly localized: boolean
  readonly reference: FieldReference | null
  /** What `where` compares the field as, or `false` when the field is not indexed. */
  readonly index: IndexKind | false
  readonly automatic: boolean
}

export interface BodyDefinition {
  readonly split?: number
  readonly required?: readonly string[]
}

export interface ResolvedBody {
  readonly split: number
  readonly required: readonly string[]
}

export function hollware(meta: FieldMeta): { readonly [FIELD_META_KEY]: FieldMeta } {
  return { [FIELD_META_KEY]: meta }
}

export const DEFAULT_BODY: ResolvedBody = { split: DEFAULT_SECTION_SPLIT, required: [] }

const META_FIX =
  'Declare it with .meta(hollware({ merge, localized, reference, index })), or remove it.'
const MERGE_FIX = `Set merge to ${MERGE_RULES.map((rule) => quote(rule)).join(', ')}.`
const REFERENCE_FIX = 'Set reference to { collection: "authors", by: "slug" } or by: "id".'
const BODY_FIX = 'Set body to { split: 2, required: ["Summary"] }, or remove it.'
const SPLIT_FIX = 'Set split to the deepest heading that starts a section, from 1 to 6.'

function typesOf(node: JsonObject | null): readonly string[] {
  const type = node?.['type']
  if (typeof type === 'string') return [type]
  return Array.isArray(type) ? type.filter((name) => typeof name === 'string') : []
}

function indexKind(node: JsonObject | null, types: readonly string[], items: readonly string[]) {
  if (types.includes('number') || types.includes('integer')) return 'number'
  if (types.includes('boolean')) return 'boolean'
  if (types.includes('string')) {
    return node?.['format'] === 'date' || node?.['format'] === 'date-time' ? 'date' : 'string'
  }
  return types.includes('array') && items.includes('string') ? 'strings' : null
}

function readFlag(path: string, raw: unknown, problems: Problems): boolean {
  if (raw === undefined || typeof raw === 'boolean') return raw === true
  problems.add(path, wrongType(raw, 'true or false'), META_FIX)
  return false
}

function readReference(
  path: string,
  raw: unknown,
  types: readonly string[],
  items: readonly string[],
  problems: Problems,
): FieldReference | null {
  if (raw === undefined) return null
  if (!isRecord(raw)) {
    problems.add(path, wrongType(raw, 'an object like { collection, by }'), REFERENCE_FIX)
    return null
  }
  if (typeof raw['collection'] !== 'string' || raw['collection'] === '') {
    problems.add(
      keyPath(path, 'collection'),
      wrongType(raw['collection'], 'the name of a collection'),
      REFERENCE_FIX,
    )
    return null
  }
  const by = raw['by'] ?? 'slug'
  if (by !== 'slug' && by !== 'id') {
    problems.add(keyPath(path, 'by'), wrongType(by, '"slug" or "id"'), REFERENCE_FIX)
    return null
  }
  if (!types.includes('string') && !(types.includes('array') && items.includes('string'))) {
    problems.add(
      path,
      'points to entries, but the field is not a string or an array of strings',
      'Declare the field as z.string() or z.array(z.string()), or remove the reference.',
    )
    return null
  }
  return { collection: raw['collection'], by }
}

function readMeta(
  path: string,
  raw: unknown,
  root: JsonObject,
  node: JsonObject | null,
  automatic: boolean,
  problems: Problems,
): ResolvedFieldMeta {
  const meta = isRecord(raw) ? raw : {}
  if (raw !== undefined && !isRecord(raw)) {
    problems.add(path, wrongType(raw, 'an object'), META_FIX)
  }
  for (const key of Object.keys(meta)) {
    if (!['merge', 'localized', 'reference', 'index'].includes(key)) {
      problems.add(keyPath(path, key), 'is not a field setting Hollware knows', META_FIX)
    }
  }
  const types = typesOf(node)
  const items = node?.['type'] === 'array' ? typesOf(resolveSchema(root, node['items'])) : []
  let merge: MergeRule = 'value'
  const rawMerge = meta['merge']
  if (rawMerge !== undefined) {
    const rule = MERGE_RULES.find((name) => name === rawMerge)
    if (rule === undefined) {
      problems.add(keyPath(path, 'merge'), wrongType(rawMerge, 'a merge rule'), MERGE_FIX)
    } else if (rule === 'union' && !types.includes('array')) {
      problems.add(
        keyPath(path, 'merge'),
        'is "union", but the field is not an array',
        'Use "union" on an array field, or another merge rule.',
      )
    } else {
      merge = rule
    }
  }
  const kind = readFlag(keyPath(path, 'index'), meta['index'], problems)
    ? indexKind(node, types, items)
    : false
  if (kind === null) {
    problems.add(
      keyPath(path, 'index'),
      'indexes a field that is not a string, a date, a number, a boolean or an array of strings',
      'Index one of those, or remove index.',
    )
  }
  return {
    merge,
    localized:
      meta['localized'] === undefined
        ? true
        : readFlag(keyPath(path, 'localized'), meta['localized'], problems),
    reference: readReference(keyPath(path, 'reference'), meta['reference'], types, items, problems),
    index: kind ?? false,
    automatic,
  }
}

export function fieldMetaPath(schemaPath: string, field: string): string {
  return keyPath(keyPath(keyPath(schemaPath, 'properties'), field), FIELD_META_KEY)
}

export function readFieldMeta(
  schemaPath: string,
  root: JsonObject,
  object: JsonObject,
  automatic: ReadonlySet<string>,
  problems: Problems,
): Readonly<Record<string, ResolvedFieldMeta>> {
  const properties = isRecord(object['properties']) ? object['properties'] : {}
  const fields: Record<string, ResolvedFieldMeta> = {}
  for (const [field, raw] of Object.entries(properties)) {
    const node = resolveSchema(root, raw)
    fields[field] = readMeta(
      fieldMetaPath(schemaPath, field),
      isRecord(raw) ? raw[FIELD_META_KEY] : undefined,
      root,
      node,
      automatic.has(field),
      problems,
    )
  }
  return fields
}

export function readBody(path: string, raw: unknown, problems: Problems): ResolvedBody {
  if (raw === undefined) return DEFAULT_BODY
  if (!isRecord(raw)) {
    problems.add(path, wrongType(raw, 'an object like { split, required }'), BODY_FIX)
    return DEFAULT_BODY
  }
  let split = DEFAULT_SECTION_SPLIT
  const rawSplit = raw['split']
  if (rawSplit !== undefined) {
    if (
      typeof rawSplit === 'number' &&
      Number.isInteger(rawSplit) &&
      rawSplit >= 1 &&
      rawSplit <= 6
    ) {
      split = rawSplit
    } else {
      problems.add(keyPath(path, 'split'), wrongType(rawSplit, 'an integer from 1 to 6'), SPLIT_FIX)
    }
  }
  const required: string[] = []
  const rawRequired = raw['required']
  if (rawRequired !== undefined && !Array.isArray(rawRequired)) {
    problems.add(
      keyPath(path, 'required'),
      wrongType(rawRequired, 'an array of the headings every entry must have'),
      BODY_FIX,
    )
  } else {
    for (const [index, heading] of (rawRequired ?? []).entries()) {
      const at = itemPath(keyPath(path, 'required'), index)
      if (typeof heading !== 'string' || heading.trim() === '') {
        problems.add(at, wrongType(heading, 'the text of a heading'), BODY_FIX)
      } else if (required.includes(heading.trim())) {
        problems.add(at, `repeats the heading ${quote(heading.trim())}`, 'List each heading once.')
      } else {
        required.push(heading.trim())
      }
    }
  }
  return { split, required }
}

export function collectionSchemaVersion(collection: ResolvedCollection): Promise<string> {
  return sha256Hex(
    canonicalJson({
      schema: toJsonSchema(collection.schema),
      fields: collection.fields,
      body: collection.body,
    }),
  )
}
