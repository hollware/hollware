import { HollwareError } from '@hollware/core'
import type { Principal } from './auth/types.ts'
import { changesetOf } from './ops/candidate.ts'
import type { OperationContext } from './ops/types.ts'

export interface Bound {
  readonly grant: string
  readonly agent: string
  readonly collections: readonly string[] | null
  readonly paths: readonly string[] | null
}

type Input = Readonly<Record<string, unknown>>
type Output = Readonly<Record<string, unknown>>

interface Policy {
  readonly before?: (input: Input, context: OperationContext, bound: Bound) => Promise<void>
  readonly after?: (output: Output, context: OperationContext, bound: Bound) => Promise<Output>
}

export function boundOf(principal: Principal): Bound | null {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant === undefined || grant.kind === 'changeset_review') return null
  if (grant.collections === null && grant.paths === null) return null
  return {
    grant: grant.id,
    agent: grant.agentUserId,
    collections: grant.collections,
    paths: grant.paths,
  }
}

export function outsideBound(bound: Bound): HollwareError {
  return new HollwareError(
    'insufficient_scope',
    `This grant reads only the entries of its collections (${bound.collections?.join(', ') ?? 'any'}) and paths (${bound.paths?.join(', ') ?? 'any'}), and the ChangeSets of its agent that hold nothing else.`,
    'Read what the grant covers, or ask a person of the admin for a grant that covers this.',
  )
}

const baseOf = (collection: string) => collection.split('@')[0] ?? collection

const pathIn = (bound: Bound, path: string) =>
  bound.paths === null || bound.paths.some((one) => path === one || path.startsWith(`${one}/`))

const collectionIn = (bound: Bound, collection: string) =>
  bound.collections === null || bound.collections.includes(baseOf(collection))

export function entryWithin(
  bound: Bound,
  entry: { readonly collection: string; readonly slugPath: string },
): boolean {
  return collectionIn(bound, entry.collection) && pathIn(bound, entry.slugPath)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function entryLike(value: unknown): { collection: string; slugPath: string } | null {
  if (!isRecord(value)) return null
  const { collection, slugPath } = value
  return typeof collection === 'string' && typeof slugPath === 'string'
    ? { collection, slugPath }
    : null
}

function entriesWithin(value: unknown, bound: Bound): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((item) => {
        const entry = entryLike(item) ?? entryLike(isRecord(item) ? item['entry'] : undefined)
        return entry === null || entryWithin(bound, entry)
      })
      .map((item) => entriesWithin(item, bound))
  }
  if (!isRecord(value)) return value
  const entry = entryLike(value)
  if (entry !== null && !entryWithin(bound, entry)) throw outsideBound(bound)
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [key, entriesWithin(held, bound)]),
  )
}

async function changesetWithin(
  context: OperationContext,
  bound: Bound,
  id: string,
): Promise<boolean> {
  const site = context.site.key
  const changeset = await context.store.findChangeset(site, id)
  if (changeset === null) return true
  if (changeset.createdBy !== bound.agent) return false
  const [items, definition] = await Promise.all([
    context.store.changesetItems(site, id),
    context.store.changesetDefinition(site, id),
  ])
  return (
    definition.changes.length === 0 &&
    items.every(
      (item) =>
        entryWithin(bound, item.entry) &&
        (item.movedFrom === null || pathIn(bound, item.movedFrom.slugPath)) &&
        (item.basePlace === null || pathIn(bound, item.basePlace)),
    )
  )
}

async function entryIdWithin(context: OperationContext, bound: Bound, id: unknown) {
  if (typeof id !== 'string') return
  const found = await context.store.findEntryById(context.site.key, id, 'head')
  if (found !== null && !entryWithin(bound, found.entry)) throw outsideBound(bound)
}

const collectionGiven = async (input: Input, _context: OperationContext, bound: Bound) => {
  const { collection } = input
  if (typeof collection === 'string' && !collectionIn(bound, collection)) throw outsideBound(bound)
}

const entries = async (output: Output, _context: OperationContext, bound: Bound) =>
  entriesWithin(output, bound) as Output

const byEntry = async (input: Input, context: OperationContext, bound: Bound) =>
  entryIdWithin(context, bound, input['id'])

const SCHEMA: Policy = {}

const POLICIES: Readonly<Record<string, Policy>> = {
  describe_site: SCHEMA,
  get_structure: SCHEMA,
  get_block_type: SCHEMA,
  get_recipe: SCHEMA,
  list_grants: SCHEMA,
  validate: {
    before: async (input, context, bound) => {
      await collectionGiven(input, context, bound)
      await byEntry(input, context, bound)
    },
  },
  list_entries: { before: collectionGiven, after: entries },
  get_entry: { before: collectionGiven, after: entries },
  get_translations: { before: collectionGiven, after: entries },
  search: { before: collectionGiven, after: entries },
  list_reviews: { before: (input, c, b) => entryIdWithin(c, b, input['entryId']), after: entries },
  get_review: { after: entries },
  list_revisions: { before: byEntry },
  get_revision: {
    before: async (input, context, bound) => {
      const { id } = input
      if (typeof id !== 'string') return
      const found = await context.store.findRevision(context.site.key, id)
      if (found !== null) await entryIdWithin(context, bound, found.entryId)
    },
  },
  compare_translation: {
    before: byEntry,
    after: async (output, context, bound) => {
      const source = output['source']
      if (isRecord(source)) await entryIdWithin(context, bound, source['id'])
      return output
    },
  },
  preview_entry: { before: byEntry },
  get_changeset: SCHEMA,
  list_evidence: SCHEMA,
  preview_changeset: SCHEMA,
  list_changesets: {
    after: async (output, context, bound) => {
      const listed = Array.isArray(output['changesets']) ? output['changesets'] : []
      const kept = await Promise.all(
        listed.map(async (changeset: unknown) => {
          const id = isRecord(changeset) ? changeset['id'] : undefined
          return typeof id === 'string' && (await changesetWithin(context, bound, id))
        }),
      )
      return { ...output, changesets: listed.filter((_, index) => kept[index]) }
    },
  },
  list_operations: {
    after: async (output, _context, bound) => ({
      ...output,
      operations: (Array.isArray(output['operations']) ? output['operations'] : []).filter(
        (operation: unknown) => isRecord(operation) && operation['grant'] === bound.grant,
      ),
    }),
  },
  get_operation: {
    after: async (output, _context, bound) => {
      const operation = output['operation']
      if (isRecord(operation) && operation['grant'] !== bound.grant) throw outsideBound(bound)
      return output
    },
  },
}

const PREVIEWS = new Set(['preview_entry', 'preview_changeset'])

export function mayCall(name: string, effect: string): boolean {
  return (effect !== 'read' && !PREVIEWS.has(name)) || POLICIES[name] !== undefined
}

export async function checkBound(
  bound: Bound,
  name: string,
  effect: string,
  input: unknown,
  context: OperationContext,
): Promise<void> {
  if (!mayCall(name, effect)) throw outsideBound(bound)
  const policy = POLICIES[name]
  if (policy === undefined) return
  const named = changesetOf(name, input)
  if (named !== null && !(await changesetWithin(context, bound, named))) throw outsideBound(bound)
  await policy.before?.(isRecord(input) ? input : {}, context, bound)
}

export async function confineOutput<Value>(
  bound: Bound,
  name: string,
  output: Value,
  context: OperationContext,
): Promise<Value> {
  const policy = POLICIES[name]
  if (policy?.after === undefined || !isRecord(output)) return output
  return (await policy.after(output, context, bound)) as Value
}
