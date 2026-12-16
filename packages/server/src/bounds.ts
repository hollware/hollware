import { HollwareError, type OperationByName, type OperationName } from '@hollware/core'
import type * as z from 'zod'
import type { Principal } from './auth/types.ts'
import { generationOf, movedSinceChecked } from './ops/changesets.ts'
import type { OperationContext, Pinned, Within } from './ops/types.ts'
import type { ChangesetEntryView, EntryView } from './ports.ts'

export type Bound = Within

type In<Name extends OperationName> = z.output<OperationByName<Name>['input']>

type Out<Name extends OperationName> = z.output<OperationByName<Name>['output']>

export interface Checked {
  readonly pinned?: Pinned
  readonly entries?: ReadonlySet<string>
}

export interface Confined<Name extends OperationName> {
  readonly check: (input: In<Name>, context: OperationContext, bound: Bound) => Promise<Checked>
  readonly project: (
    output: Out<Name>,
    context: OperationContext,
    bound: Bound,
    checked: Checked,
  ) => Promise<Out<Name>>
}

export type Policy<Name extends OperationName> = 'deny' | Confined<Name>

export type Policies = { readonly [Name in OperationName]: Policy<Name> }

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
    `This grant reaches only the entries of its collections (${bound.collections?.join(', ') ?? 'any'}) and paths (${bound.paths?.join(', ') ?? 'any'}), and the ChangeSets of its agent that hold nothing else, through the operations made for it.`,
    'Call what the grant covers, or ask a person of the admin for a grant that covers this.',
  )
}

const baseOf = (collection: string) => collection.split('@')[0] ?? collection

export const pathIn = (bound: Bound, path: string): boolean =>
  bound.paths === null || bound.paths.some((one) => path === one || path.startsWith(`${one}/`))

export const collectionIn = (bound: Bound, collection: string): boolean =>
  bound.collections === null || bound.collections.includes(baseOf(collection))

export function entryWithin(
  bound: Bound,
  entry: { readonly collection: string; readonly slugPath: string },
): boolean {
  return collectionIn(bound, entry.collection) && pathIn(bound, entry.slugPath)
}

function viewWithin(bound: Bound, view: ChangesetEntryView): boolean {
  return (
    entryWithin(bound, view.entry) &&
    (view.movedFrom === null || pathIn(bound, view.movedFrom.slugPath)) &&
    (view.basePlace === null || pathIn(bound, view.basePlace))
  )
}

function collectionGiven(bound: Bound, collection: string): void {
  if (!collectionIn(bound, collection)) throw outsideBound(bound)
}

async function changesetGiven(
  context: OperationContext,
  bound: Bound,
  id: string | undefined,
): Promise<Checked> {
  if (id === undefined) return {}
  const generation = await generationOf(context, id)
  if (generation === null) return {}
  const covered =
    generation.changeset.createdBy === bound.agent &&
    generation.definition.changes.length === 0 &&
    generation.items.every((view) => viewWithin(bound, view))
  if (!covered) throw outsideBound(bound)
  return {
    pinned: {
      changeset: id,
      generation: generation.changeset.generation,
      hash: generation.hash,
    },
    entries: new Set(generation.items.map((view) => view.entry.id)),
  }
}

async function entryGiven(
  context: OperationContext,
  bound: Bound,
  id: string,
  changeset?: string,
): Promise<EntryView | null> {
  const site = context.site.key
  const head = await context.store.findEntryById(site, id, 'head')
  if (head !== null && !entryWithin(bound, head.entry)) throw outsideBound(bound)
  if (changeset === undefined) return head
  const inIt = await context.store.findEntryByIdIn(site, changeset, id)
  if (inIt !== null && !viewWithin(bound, inIt)) throw outsideBound(bound)
  return inIt ?? head
}

async function entryInChangeset(
  input: { readonly id: string; readonly changeset?: string | undefined },
  context: OperationContext,
  bound: Bound,
): Promise<Checked> {
  const checked = await changesetGiven(context, bound, input.changeset)
  await entryGiven(context, bound, input.id, input.changeset)
  return { ...checked, entries: new Set([input.id]) }
}

function within<Value extends { readonly collection: string; readonly slugPath: string }>(
  bound: Bound,
  values: readonly Value[],
): Value[] {
  return values.filter((value) => entryWithin(bound, value))
}

function assured<Value extends { readonly collection: string; readonly slugPath: string }>(
  bound: Bound,
  values: readonly Value[],
): readonly Value[] {
  if (!values.every((value) => entryWithin(bound, value))) throw outsideBound(bound)
  return values
}

function without<Value extends object, Key extends keyof Value>(
  value: Value,
  keys: readonly Key[],
): Omit<Value, Key> {
  const dropped = new Set<PropertyKey>(keys)
  return Object.fromEntries(Object.entries(value).filter(([key]) => !dropped.has(key))) as Omit<
    Value,
    Key
  >
}

interface Conflicted {
  readonly kind: string
  readonly base?: unknown
  readonly ours?: unknown
  readonly theirs?: unknown
}

function ownConflicts<Conflict extends Conflicted>(conflicts: readonly Conflict[]): Conflict[] {
  return conflicts.map((conflict) =>
    conflict.kind === 'dependency'
      ? (without(conflict, ['base', 'ours', 'theirs']) as Conflict)
      : conflict,
  )
}

type Written = {
  readonly entry?: { readonly collection: string; readonly slugPath: string } | undefined
}

function ownWrite<Output extends Written>(bound: Bound, output: Output): Output {
  const { entry } = output
  if (entry === undefined || entryWithin(bound, entry)) return output
  return without(output, [
    'entry',
    'markdown',
    'verdict',
    'sections',
    'conflict',
    'referrers',
  ] as (keyof Output)[]) as Output
}

async function stillPinned(context: OperationContext, checked: Checked): Promise<void> {
  const { pinned } = checked
  if (pinned === undefined) return
  const now = await context.store.findChangeset(context.site.key, pinned.changeset)
  if (now?.generation !== pinned.generation) throw movedSinceChecked(pinned.changeset)
}

const nothing = async (): Promise<Checked> => ({})

const kept = async <Value>(output: Value): Promise<Value> => output

const ownEdit = async <Output extends Written>(
  output: Output,
  _context: OperationContext,
  bound: Bound,
): Promise<Output> => ownWrite(bound, output)

const unitEdit = { check: entryInChangeset, project: ownEdit } as const

async function parentPath(
  context: OperationContext,
  ref: { readonly collection: string; readonly locale: string; readonly slug: string },
): Promise<string | null> {
  const found = await context.store.findEntry(context.site.key, ref, 'head')
  return found?.entry.slugPath ?? null
}

const POLICIES: Policies = {
  abandon_changeset: {
    check: (input, context, bound) => changesetGiven(context, bound, input.id),
    project: kept,
  },
  activate_changeset: 'deny',
  approve_review: 'deny',
  cancel_operation: 'deny',
  comment_review: 'deny',
  compare_content_versions: 'deny',
  compare_translation: {
    check: entryInChangeset,
    project: async (output, context, bound, checked) => {
      await stillPinned(context, checked)
      const { source } = output
      if (source === undefined) return output
      const found = await context.store.findEntryById(context.site.key, source.id, 'head')
      if (found === null || !entryWithin(bound, found.entry)) throw outsideBound(bound)
      return output
    },
  },
  complete_upload: 'deny',
  connect_analytics: 'deny',
  content_stats: 'deny',
  create_changeset: { check: nothing, project: kept },
  create_content_version: 'deny',
  create_draft: {
    check: async (input, context, bound) => {
      collectionGiven(bound, input.collection)
      const checked = await changesetGiven(context, bound, input.changeset)
      const parent =
        input.parent === undefined || input.changeset !== undefined
          ? ''
          : await parentPath(context, {
              collection: input.collection,
              locale: input.locale,
              slug: input.parent,
            })
      if (parent !== null && !pathIn(bound, parent === '' ? input.slug : `${parent}/${input.slug}`))
        throw outsideBound(bound)
      return checked
    },
    project: ownEdit,
  },
  create_site: 'deny',
  delete_block_type: 'deny',
  delete_content_version: 'deny',
  delete_entry: 'deny',
  delete_menu: 'deny',
  delete_recipe: 'deny',
  delete_section: unitEdit,
  delete_site: 'deny',
  describe_site: {
    check: async (input, _context, bound) => {
      if (input.collection !== undefined) collectionGiven(bound, input.collection)
      return {}
    },
    project: async (output, _context, bound) => {
      const { site } = output
      return {
        outcome: output.outcome,
        site: {
          key: site.key,
          locales: site.locales,
          defaultLocale: site.defaultLocale,
          ...(site.localeFallbacks === undefined ? {} : { localeFallbacks: site.localeFallbacks }),
          url: site.url,
          styleGuide: site.styleGuide,
          contracts: site.contracts,
          collections: site.collections.filter((collection) =>
            collectionIn(bound, collection.name),
          ),
        },
      }
    },
  },
  disconnect_analytics: 'deny',
  enable_content_versions: 'deny',
  get_analytics: 'deny',
  get_asset: 'deny',
  get_block_type: 'deny',
  get_changeset: {
    check: (input, context, bound) => changesetGiven(context, bound, input.id),
    project: async (output) => {
      const { items } = output
      const confined = without(output, ['referrers'])
      return items === undefined
        ? confined
        : {
            ...confined,
            items: items.map((item) => {
              const own = without(item, ['translations', 'port'])
              return item.conflicts === undefined
                ? own
                : { ...own, conflicts: ownConflicts(item.conflicts) }
            }),
          }
    },
  },
  get_entry: {
    check: async (input, context, bound) => {
      collectionGiven(bound, input.collection)
      return changesetGiven(context, bound, input.changeset)
    },
    project: async (output, context, bound, checked) => {
      await stillPinned(context, checked)
      const { entry } = output
      if (entry === undefined) return output
      if (!entryWithin(bound, entry)) throw outsideBound(bound)
      const segments = entry.slugPath.split('/')
      const ancestors = output.ancestors?.filter(
        (_, place) =>
          output.ancestors?.length === segments.length - 1 &&
          pathIn(bound, segments.slice(0, place + 1).join('/')),
      )
      const references =
        output.references === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(output.references).map(([field, listed]) => [
                field,
                within(bound, listed),
              ]),
            )
      return {
        ...without(output, ['alternates', 'layout', 'ancestors', 'related', 'references']),
        ...(ancestors === undefined ? {} : { ancestors }),
        ...(output.related === undefined ? {} : { related: within(bound, output.related) }),
        ...(references === undefined ? {} : { references }),
      }
    },
  },
  get_menu: 'deny',
  get_operation: {
    check: async (input, context, bound) => {
      const ref =
        input.id !== undefined
          ? { id: input.id }
          : input.key !== undefined
            ? { key: input.key }
            : null
      const found = ref === null ? null : await context.store.findOperation(context.site.key, ref)
      if (found !== null && found.grant !== bound.grant) throw outsideBound(bound)
      return {}
    },
    project: async (output, _context, bound) => {
      if (output.operation !== undefined && output.operation.grant !== bound.grant)
        throw outsideBound(bound)
      return output
    },
  },
  get_recipe: 'deny',
  get_release: 'deny',
  get_review: 'deny',
  get_revision: 'deny',
  get_structure: 'deny',
  get_translations: 'deny',
  insert_section: unitEdit,
  list_asset_usages: 'deny',
  list_assets: 'deny',
  list_backups: 'deny',
  list_changesets: {
    check: nothing,
    project: async (output, _context, bound) => {
      if (!output.changesets.every((changeset) => changeset.createdBy === bound.agent))
        throw outsideBound(bound)
      return output
    },
  },
  list_entries: {
    check: async (input, _context, bound) => {
      collectionGiven(bound, input.collection)
      return {}
    },
    project: async (output, _context, bound) => ({
      ...output,
      entries: [...assured(bound, output.entries)],
    }),
  },
  list_evidence: 'deny',
  list_grants: {
    check: nothing,
    project: async (output, _context, bound) => ({
      ...output,
      grants: output.grants.filter((grant) => grant.id === bound.grant),
    }),
  },
  list_operations: {
    check: nothing,
    project: async (output, _context, bound) => {
      if (!output.operations.every((operation) => operation.grant === bound.grant))
        throw outsideBound(bound)
      return output
    },
  },
  list_redirects: 'deny',
  list_releases: 'deny',
  list_reviews: 'deny',
  list_revisions: {
    check: async (input, context, bound) => {
      await entryGiven(context, bound, input.id)
      return {}
    },
    project: kept,
  },
  make_webhook_secret: 'deny',
  migrate_blocks: 'deny',
  move_entry: {
    check: async (input, context, bound) => {
      const checked = await changesetGiven(context, bound, input.changeset)
      const found = await entryGiven(context, bound, input.id, input.changeset)
      if (found === null) return checked
      const { entry } = found
      const slug = input.slug ?? entry.slug
      const parent =
        input.parent === undefined
          ? entry.slugPath.split('/').slice(0, -1).join('/')
          : input.parent === null
            ? ''
            : await parentPath(context, {
                collection: entry.collection,
                locale: entry.locale,
                slug: input.parent,
              })
      if (parent !== null && !pathIn(bound, parent === '' ? slug : `${parent}/${slug}`))
        throw outsideBound(bound)
      return { ...checked, entries: new Set([input.id]) }
    },
    project: async (output, _context, bound) => ownWrite(bound, without(output, ['referrers'])),
  },
  move_section: unitEdit,
  port_change: 'deny',
  preview_changeset: 'deny',
  preview_entry: 'deny',
  publish: 'deny',
  rebase_changeset: {
    check: (input, context, bound) => changesetGiven(context, bound, input.id),
    project: async (output) =>
      output.conflicts === undefined
        ? output
        : {
            ...output,
            conflicts: output.conflicts.map((one) => ({
              ...one,
              conflicts: ownConflicts(one.conflicts),
            })),
          },
  },
  record_evidence: 'deny',
  reject_review: 'deny',
  request_changes: 'deny',
  request_review: {
    check: async (input, context, bound) => {
      if (input.changeset !== undefined) return changesetGiven(context, bound, input.changeset)
      const ids = [
        ...(input.id === undefined ? [] : [input.id]),
        ...input.group.map((one) => one.id),
        ...input.unpublish.map((one) => one.id),
      ]
      for (const id of ids) await entryGiven(context, bound, id)
      return { entries: new Set(ids) }
    },
    project: async (output, _context, bound, checked) => {
      const failed =
        output.failedEntry !== undefined && checked.entries?.has(output.failedEntry) === true
          ? { failedEntry: output.failedEntry }
          : {}
      const review = output.outcome === 'pending_review' ? output.review : undefined
      return {
        ...ownWrite(bound, without(output, ['failedEntry', 'menuLinks', 'review'])),
        ...failed,
        ...(review === undefined ? {} : { review }),
      }
    },
  },
  request_upload: 'deny',
  resolve_item: {
    check: async (input, context, bound) => {
      const checked = await changesetGiven(context, bound, input.id)
      await entryGiven(context, bound, input.item, input.id)
      return checked
    },
    project: async (output, _context, bound) => {
      const own = ownWrite(bound, output)
      return own.conflicts === undefined ? own : { ...own, conflicts: ownConflicts(own.conflicts) }
    },
  },
  restore_content_version: 'deny',
  restore_entry: 'deny',
  restore_revision: 'deny',
  restore_site: 'deny',
  revoke_grant: 'deny',
  rollback_release: 'deny',
  schedule_unpublish: 'deny',
  search: {
    check: async (input, _context, bound) => {
      if (input.collection !== undefined) collectionGiven(bound, input.collection)
      return {}
    },
    project: async (output, _context, bound) => {
      assured(
        bound,
        output.results.map((result) => result.entry),
      )
      return output
    },
  },
  set_block_type: 'deny',
  set_collection: 'deny',
  set_content_version_alias: 'deny',
  set_layout: 'deny',
  set_menu: 'deny',
  set_recipe: 'deny',
  unpublish: 'deny',
  update_asset: 'deny',
  update_content_version: 'deny',
  update_draft: unitEdit,
  update_fields: unitEdit,
  update_section: unitEdit,
  update_site: 'deny',
  upload_asset: 'deny',
  validate: {
    check: async (input, context, bound) => {
      collectionGiven(bound, input.collection)
      const checked = await changesetGiven(context, bound, input.changeset)
      if (input.id !== undefined) await entryGiven(context, bound, input.id, input.changeset)
      return checked
    },
    project: async (output, context, _bound, checked) => {
      await stillPinned(context, checked)
      return output
    },
  },
}

interface AnyPolicy {
  readonly check: (input: never, context: OperationContext, bound: Bound) => Promise<Checked>
  readonly project: (
    output: never,
    context: OperationContext,
    bound: Bound,
    checked: Checked,
  ) => Promise<unknown>
}

export function policyOf(name: string): 'deny' | AnyPolicy {
  if (!Object.hasOwn(POLICIES, name)) return 'deny'
  const policy: 'deny' | AnyPolicy = Reflect.get(POLICIES, name)
  return policy
}

export function boundedPolicies(): Readonly<Record<string, 'deny' | 'confined'>> {
  return Object.fromEntries(
    Object.entries(POLICIES).map(([name, policy]) => [
      name,
      policy === 'deny' ? 'deny' : 'confined',
    ]),
  )
}

export async function checkBound(
  bound: Bound,
  name: string,
  input: unknown,
  context: OperationContext,
): Promise<Checked> {
  const policy = policyOf(name)
  if (policy === 'deny') throw outsideBound(bound)
  return policy.check(input as never, context, bound)
}

export async function confined(
  bound: Bound,
  name: string,
  output: unknown,
  context: OperationContext,
  checked: Checked,
): Promise<unknown> {
  const policy = policyOf(name)
  if (policy === 'deny') throw outsideBound(bound)
  return policy.project(output as never, context, bound, checked)
}
