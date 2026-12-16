import { OPERATIONS, schemas, type Operation, type OperationName, type Scope } from '@hollware/core'
import * as z from 'zod'

const byName = new Map<string, Operation>(OPERATIONS.map((spec) => [spec.name, spec]))

export function operation(name: OperationName): Operation {
  const spec = byName.get(name)
  if (spec === undefined) throw new Error(`No operation ${name}`)
  return spec
}

const objectOf = (name: OperationName) => operation(name).input as z.ZodObject

export const PATCHES = {
  create: { operation: 'create_draft', handle: 'changeset' },
  draft: { operation: 'update_draft', handle: 'changeset' },
  section: { operation: 'update_section', handle: 'changeset' },
  insert_section: { operation: 'insert_section', handle: 'changeset' },
  move_section: { operation: 'move_section', handle: 'changeset' },
  delete_section: { operation: 'delete_section', handle: 'changeset' },
  fields: { operation: 'update_fields', handle: 'changeset' },
  move: { operation: 'move_entry', handle: 'changeset' },
  menu: { operation: 'set_menu', handle: 'changeset' },
  rebase: { operation: 'rebase_changeset', handle: 'id' },
  resolve: { operation: 'resolve_item', handle: 'id' },
  port: { operation: 'port_change', handle: 'changeset' },
} as const satisfies Record<
  string,
  { readonly operation: OperationName; readonly handle: 'changeset' | 'id' }
>

export type PatchKind = keyof typeof PATCHES

export const PATCH_KINDS = Object.keys(PATCHES) as PatchKind[]

export const READS = {
  entry: 'get_entry',
  entries: 'list_entries',
  translations: 'get_translations',
  translation_diff: 'compare_translation',
  menu: 'get_menu',
  assets: 'list_assets',
  asset: 'get_asset',
  asset_usages: 'list_asset_usages',
  redirects: 'list_redirects',
  revisions: 'list_revisions',
  changes: 'list_changesets',
  releases: 'list_releases',
  operation: 'get_operation',
} as const satisfies Record<string, OperationName>

export type ReadKind = keyof typeof READS

export const READ_KINDS = Object.keys(READS) as ReadKind[]

function patchOf(kind: PatchKind) {
  const { operation: name, handle } = PATCHES[kind]
  const omitted: Record<string, true> = { idempotencyKey: true, [handle]: true }
  return objectOf(name)
    .omit(omitted as never)
    .extend({ kind: z.literal(kind) })
    .describe(`${operation(name).title}: ${name} in the ChangeSet.`)
}

function readOf(kind: ReadKind) {
  const name = READS[kind]
  return objectOf(name)
    .extend({ kind: z.literal(kind) })
    .describe(`${operation(name).title}: ${name}.`)
}

export const patch = z.discriminatedUnion(
  'kind',
  PATCH_KINDS.map(patchOf) as unknown as [z.ZodObject, ...z.ZodObject[]],
)

export const read = z.discriminatedUnion(
  'kind',
  READ_KINDS.map(readOf) as unknown as [z.ZodObject, ...z.ZodObject[]],
)

const VALIDATION_ONLY = new Set([
  '$schema',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'default',
  'propertyNames',
])

const SCHEMA_MAPS = new Set(['properties', '$defs'])

const VARIANTS = new Set(['anyOf', 'oneOf'])

const PREFIXED_ID = /^\^([a-z]+)_\[[^\]]+\]\{\d+\}\$$/

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function leaned(schema: unknown, strip: boolean, variant: boolean): unknown {
  if (!isObject(schema)) return schema
  const kept: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(schema)) {
    if (VALIDATION_ONLY.has(key)) continue
    if (key === 'description' && strip) continue
    if (SCHEMA_MAPS.has(key) && isObject(child)) {
      const inner = strip || (variant && key === 'properties')
      kept[key] = Object.fromEntries(
        Object.entries(child).map(([name, value]) => [name, leaned(value, inner, false)]),
      )
    } else if (VARIANTS.has(key) && Array.isArray(child)) {
      kept[key] = child.map((value) => leaned(value, strip, true))
    } else if (key === 'allOf' && Array.isArray(child)) {
      kept[key] = child.map((value) => leaned(value, strip, false))
    } else if (isObject(child) && key !== 'const') {
      kept[key] = leaned(child, strip, false)
    } else {
      kept[key] = child
    }
  }
  if ('const' in kept) delete kept['type']
  const variants = kept['anyOf']
  if (
    Array.isArray(variants) &&
    variants.every(
      (one) => isObject(one) && Object.keys(one).length === 1 && typeof one['type'] === 'string',
    )
  ) {
    delete kept['anyOf']
    kept['type'] = variants.map((one) => one['type'])
  }
  const prefix = PREFIXED_ID.exec(String(schema['pattern']))?.[1]
  if (prefix !== undefined && kept['description'] === undefined) {
    kept['description'] = `${prefix}_…`
  }
  return kept
}

export function lean(json: Record<string, unknown>): Record<string, unknown> {
  return Object(leaned(json, false, false))
}

export const patchScopes = (kind: PatchKind): readonly Scope[] =>
  operation(PATCHES[kind].operation).scopes

const change = schemas.changesetId.describe(
  'The ChangeSet (chs_…) that open_change opened: every patch is written in it and nowhere else.',
)

const problem = z.object({
  code: z.string(),
  message: z.string(),
  fix: z.string(),
})

const receipt = z.object({ id: z.string(), key: z.string(), replayed: z.boolean() })

const firstViolations = z
  .array(
    z.object({
      severity: z.enum(['error', 'warning']),
      contract: z.string(),
      path: z.string(),
      line: z.number().int().optional(),
      message: z.string(),
      fix: z.string(),
    }),
  )
  .max(5)

export const changeRef = z.object({
  id: z.string(),
  status: z.string(),
  generation: z.number().int().min(0),
})

export const applyInput = z.strictObject({
  change,
  idempotencyKey: z
    .string()
    .min(1)
    .max(120)
    .describe(
      'Names this batch. A retry with the same key and the same patches runs only what did not go through and answers the rest replayed; other patches under the key answer conflict.',
    ),
  patches: z
    .array(patch)
    .min(1)
    .max(25)
    .describe('The changes, in order, each a kind and the input of its operation.'),
  stopOnError: z.boolean().default(true).describe('Skip the patches after the first that fails.'),
})

export const patchResult = z.object({
  index: z.number().int().min(0),
  kind: z.enum(PATCH_KINDS as [PatchKind, ...PatchKind[]]),
  outcome: z
    .string()
    .describe(
      'The outcome of its operation; or skipped (not started), in_flight (another call runs it), committed (written, its answer lost) or error.',
    ),
  isError: z.boolean(),
  reason: z
    .enum(['stop', 'time', 'in_flight'])
    .optional()
    .describe('With skipped: an earlier patch failed, the time ran out, or one is still running.'),
  receipt: receipt.optional(),
  entry: z
    .object({
      id: z.string(),
      collection: z.string(),
      locale: z.string(),
      slug: z.string(),
      version: z.number().int(),
    })
    .optional(),
  verdict: z
    .object({
      errors: z.number().int().min(0),
      warnings: z.number().int().min(0),
      first: firstViolations,
    })
    .optional(),
  conflicts: z.number().int().min(0).optional(),
  error: problem.optional(),
})

export const applyOutput = z.object({
  outcome: z.enum(['applied', 'partial', 'refused', 'not_found']),
  change: changeRef.optional(),
  receipt: receipt.optional(),
  results: z.array(patchResult),
})

export const readInput = z.strictObject({
  reads: z
    .array(read)
    .min(1)
    .max(10)
    .describe('What to read, each a kind and the input of its operation.'),
})

export const readOutput = z.object({
  outcome: z.enum(['ok', 'partial', 'failed']),
  results: z.array(
    z.object({
      kind: z.enum(READ_KINDS as [ReadKind, ...ReadKind[]]),
      outcome: z.string(),
      isError: z.boolean(),
      result: z.record(z.string(), z.unknown()).optional(),
      error: problem.optional(),
    }),
  ),
})

export const openInput = objectOf('create_changeset')

export const openOutput = z.object({
  outcome: z.enum(['created']),
  change: changeRef,
  receipt: receipt.optional(),
})

export const getInput = objectOf('get_changeset').omit({ id: true }).extend({ change })

export const getOutput = z.object({
  outcome: z.string(),
  result: z.record(z.string(), z.unknown()),
})

export const checkInput = z.strictObject({ change })

const finding = z.object({
  kind: z.enum([
    'not_open',
    'errors',
    'stale',
    'port',
    'broken_link',
    'definition_stale',
    'warnings',
    'translation_behind',
    'incomplete',
  ]),
  entry: z.string().optional(),
  name: z.string().optional(),
  count: z.number().int().min(0).optional(),
})

export const checkOutput = z.object({
  outcome: z.enum(['ok', 'not_found']),
  change: changeRef.optional(),
  complete: z
    .boolean()
    .optional()
    .describe('false when the whole ChangeSet could not be read in one answer: never ready then.'),
  ready: z.boolean().optional(),
  blocking: z.array(finding).optional(),
  warnings: z.array(finding).optional(),
  entries: z.number().int().min(0).optional(),
})

export const commitInput = z.strictObject({
  change,
  acknowledgeWarnings: z
    .array(schemas.acknowledgedWarning)
    .default([])
    .describe('The warnings check_change or an earlier answer listed, to hand it on with them.'),
  idempotencyKey: schemas.idempotencyKey,
})

export const commitOutput = z.object({
  outcome: z.string().describe('The outcome of request_review for the ChangeSet.'),
  isError: z.boolean(),
  review: z.string().optional().describe('With pending_review: the review a person decides.'),
  failedEntry: z.string().optional().describe('The entry that keeps it from a review.'),
  verdict: z
    .object({
      errors: z.number().int().min(0),
      warnings: z.number().int().min(0),
      first: firstViolations,
    })
    .optional(),
  receipt: receipt.optional(),
})
