import { hex } from './digest.ts'
import {
  canonicalJson,
  compileSites,
  ConfigError,
  type GenerationDefinitionChange,
  type ResolvedSite,
} from '@hollware/core'
import type {
  ChangesetDefinition,
  DefinitionChange,
  DefinitionWrite,
  EditionDeletion,
  HeldDefinition,
  PendingDefinitionChange,
} from '../ports.ts'
import { actorOf } from './actor.ts'
import { siteEventFor } from './event.ts'
import type { OperationContext } from './types.ts'
import { movedPaths, type PlannedMove } from './write-plan.ts'

type Path = readonly string[]

const FIELDS = [
  'label',
  'order',
  'maintenance',
  'visibility',
  'indexing',
  'state',
  'redirectTo',
] as const

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsed(text: string | null): unknown {
  return text === null ? null : JSON.parse(text)
}

export function valueAt(root: unknown, path: Path): string | null {
  let at = root
  for (const part of path) {
    if (!isRecord(at) || !Object.hasOwn(at, part)) return null
    at = at[part]
  }
  return canonicalJson(at)
}

function withValue(root: unknown, path: Path, value: string | null): unknown {
  const [head, ...rest] = path
  if (head === undefined) return value === null ? undefined : parsed(value)
  const { [head]: inner, ...others } = isRecord(root) ? root : {}
  const next = withValue(inner, rest, value)
  return next === undefined ? others : { ...others, [head]: next }
}

export function applied(definition: unknown, changes: readonly DefinitionChange[]): unknown {
  return changes.reduce((at, change) => withValue(at, change.path, change.value), definition)
}

export function hashedChanges(held: ChangesetDefinition): GenerationDefinitionChange[] {
  const current = parsed(held.definition)
  return held.changes.map(({ path, value }) => ({ path, was: valueAt(current, path), value }))
}

export function compiled(key: string, definition: unknown): ResolvedSite | null {
  try {
    return compileSites({ [key]: definition }).sites.get(key) ?? null
  } catch (error) {
    if (error instanceof ConfigError) return null
    throw error
  }
}

function promotionsOf(before: ResolvedSite, after: ResolvedSite) {
  return [...after.families].flatMap(([name, family]) => {
    const from = before.families.get(name)?.aliases.get('stable')
    const to = family.aliases.get('stable')
    const known = [before, after].every(
      (site) => site.collections.get(from ?? '')?.edition?.visibility === 'public',
    )
    return family.urlStrategy !== 'clean' ||
      from === undefined ||
      to === undefined ||
      from === to ||
      !known
      ? []
      : [{ from, to }]
  })
}

const SEEN = { private: 0, unlisted: 1, public: 2 } as const

function showsDeletedOtherwise(before: ResolvedSite, after: ResolvedSite): boolean {
  return [...after.collections].some(([name, { edition }]) => {
    const was = before.collections.get(name)?.edition
    if (edition?.state !== 'deleted' || was === undefined || was === null) return false
    return was.state === 'deleted'
      ? edition.visibility !== was.visibility
      : SEEN[edition.visibility] > SEEN[was.visibility]
  })
}

export interface DeletedEdition {
  readonly from: string
  readonly redirectTo: string
}

function deletedIn(before: ResolvedSite, after: ResolvedSite, next: unknown): DeletedEdition[] {
  return [...after.collections].flatMap(([name, collection]) => {
    const edition = collection.edition
    if (edition?.state !== 'deleted') return []
    if (before.collections.get(name)?.edition?.state !== 'ready') return []
    const redirectTo = parsed(
      valueAt(next, ['contentVersions', edition.family, 'versions', name, 'redirectTo']),
    )
    return typeof redirectTo === 'string' ? [{ from: name, redirectTo }] : []
  })
}

export interface MadeWrite {
  readonly write: DefinitionWrite
  readonly before: string
  readonly was: ResolvedSite
  readonly site: ResolvedSite
  readonly deleted: readonly DeletedEdition[]
}

export function definitionWrite(
  key: string,
  held: ChangesetDefinition,
  at: string,
): MadeWrite | 'none' | 'broken' {
  if (held.definition === null) return held.changes.length === 0 ? 'none' : 'broken'
  const current: unknown = JSON.parse(held.definition)
  const changes = held.changes
    .map(({ path, value }) => ({ path, before: valueAt(current, path), after: value }))
    .filter(({ before, after }) => before !== after)
  if (changes.length === 0) return 'none'
  const next = applied(
    current,
    changes.map(({ path, after }) => ({ path, value: after })),
  )
  const was = compiled(key, current)
  const now = compiled(key, next)
  if (was === null || now === null || showsDeletedOtherwise(was, now)) return 'broken'
  return {
    before: held.definition,
    was,
    site: now,
    deleted: deletedIn(was, now, next),
    write: {
      expected: held.version,
      definition: JSON.stringify(next),
      changes,
      promotions: promotionsOf(was, now),
      deletions: [],
      redirects: [],
      retargets: [],
      event: siteEventFor({
        site: key,
        at,
        definitions: [current, next],
      }),
    },
  }
}

interface VersionChange {
  readonly collection: string
  readonly contentVersion: string | null
  readonly alias?: string
  readonly field?: (typeof FIELDS)[number]
  readonly value?: unknown
  readonly was: unknown
}

export function versionChanges(held: ChangesetDefinition): VersionChange[] {
  const current = parsed(held.definition)
  return held.changes.flatMap(({ path, value }): VersionChange[] => {
    const [root, family, kind, name, field, ...rest] = path
    if (root !== 'contentVersions' || family === undefined || name === undefined) return []
    if (rest.length > 0) return []
    const was = parsed(valueAt(current, path))
    if (kind === 'aliases' && field === undefined) {
      const target = parsed(value)
      return [
        {
          collection: family,
          contentVersion: typeof target === 'string' ? target : null,
          alias: name,
          was,
        },
      ]
    }
    const known = FIELDS.find((one) => one === field)
    if (kind !== 'versions' || known === undefined) return []
    const key = parsed(valueAt(current, ['contentVersions', family, 'versions', name, 'key']))
    return [
      {
        collection: family,
        contentVersion: typeof key === 'string' ? key : name,
        field: known,
        value: parsed(value),
        was,
      },
    ]
  })
}

export function revisionOf(value: unknown): number | null {
  return isRecord(value) && typeof value['revision'] === 'number' ? value['revision'] : null
}

export function baseAt(definition: unknown, path: Path): string {
  const value = valueAt(definition, path)
  return value === null ? '[]' : `[${value}]`
}

export function pendingAt(held: HeldDefinition, path: Path): PendingDefinitionChange | undefined {
  const at = canonicalJson(path)
  return held.changes.find((change) => canonicalJson(change.path) === at)
}

export function isStale(held: ChangesetDefinition, change: PendingDefinitionChange): boolean {
  const current = parsed(held.definition)
  if (change.value === valueAt(current, change.path)) return false
  if (change.base === null) return true
  return canonicalJson(JSON.parse(change.base)) !== baseAt(current, change.path)
}

export async function recordPending(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
  changes: readonly DefinitionChange[],
  reconciled = false,
  fresh = false,
): Promise<'recorded' | 'conflict'> {
  const current = parsed(held.definition)
  const recorded = await context.store.recordDefinitionChanges(
    context.site.key,
    changeset,
    changes.map(({ path, value }) => {
      const pending = pendingAt(held, path)
      const base = baseAt(current, path)
      return {
        path,
        value,
        base,
        expected: pending?.revision ?? 0,
        reconciled: reconciled || pending?.value === valueAt(current, path),
        live: fresh ? base : undefined,
      }
    }),
  )
  if (recorded === 'not_open') {
    const { notOpen } = await import('./changeset-open.ts')
    throw notOpen(changeset)
  }
  return recorded
}

export async function nextRevision(context: OperationContext, path: Path): Promise<number> {
  return (await context.store.definitionCeiling(context.site.key, path)) + 1
}

function changesAt(held: HeldDefinition, of: string, only?: string) {
  const current = parsed(held.definition)
  return held.changes.flatMap((change) => {
    const [root, name, ...rest] = change.path
    if (root !== of || name === undefined || rest.length > 0) return []
    if (only !== undefined && name !== only) return []
    const value = parsed(change.value)
    const was = parsed(valueAt(current, change.path))
    const revision = revisionOf(value)
    const liveRevision = revisionOf(was)
    if (revision === null && liveRevision === null) return []
    return [
      {
        summary: {
          name,
          change:
            revision === null
              ? ('deleted' as const)
              : liveRevision === null
                ? ('created' as const)
                : ('changed' as const),
          revision,
          liveRevision,
          stale: isStale(held, change),
        },
        value,
        was,
      },
    ]
  })
}

export function menuChanges(held: HeldDefinition) {
  return changesAt(held, 'menus').map(({ summary }) => summary)
}

export type DefinitionKind = 'recipes' | 'layouts' | 'blocks'

const encoder = new TextEncoder()

async function weighed(value: unknown) {
  if (value === null) return { bytes: null, hash: null }
  const bytes = encoder.encode(canonicalJson(value))
  return { bytes: bytes.length, hash: hex(await crypto.subtle.digest('SHA-256', bytes)) }
}

async function weighedChange({ summary, value, was }: ReturnType<typeof changesAt>[number]) {
  const [now, live] = await Promise.all([weighed(value), weighed(was)])
  return {
    ...summary,
    valueBytes: now.bytes,
    valueHash: now.hash,
    wasBytes: live.bytes,
    wasHash: live.hash,
  }
}

export function definitionChanges(held: HeldDefinition, of: DefinitionKind) {
  return Promise.all(changesAt(held, of).map(weighedChange))
}

export async function definitionWhole(held: HeldDefinition, kind: DefinitionKind, name: string) {
  const [whole] = changesAt(held, kind, name)
  if (whole === undefined) return null
  return { ...(await weighedChange(whole)), kind, value: whole.value, was: whole.was }
}

export async function mirrored(
  context: OperationContext,
  before: string,
  write: DefinitionWrite,
): Promise<void> {
  context.notify?.([write.event.id])
  const { structure } = context
  if (structure === undefined) return
  const { userId, meta } = actorOf(context)
  await structure.store.mirror(
    context.site.key,
    { userId, meta },
    { before, version: write.expected + 1, definition: write.definition },
  )
  await structure.changed()
}

export async function withRedirects(
  context: OperationContext,
  write: DefinitionWrite,
  changeset: string | null,
  moves: readonly PlannedMove[] = [],
): Promise<DefinitionWrite | null> {
  if (write.promotions.length === 0 && write.deletions.length === 0) return write
  const planned = await context.store.redirectPlan(context.site.key, {
    promotions: write.promotions,
    deletions: write.deletions,
    changeset,
    ...movedPaths(moves),
  })
  return planned === null ? null : { ...write, ...planned }
}

export async function withDeletions(
  context: OperationContext,
  made: MadeWrite,
  changeset: string,
  moves: readonly PlannedMove[],
): Promise<DefinitionWrite | null> {
  const { deletionTarget } = await import('./content-version-delete.ts')
  const deletions: EditionDeletion[] = []
  for (const { from, redirectTo } of made.deleted) {
    const to = await deletionTarget(context, made.site, from, redirectTo)
    if (to === null) return null
    deletions.push({ from, to })
  }
  return withRedirects(context, { ...made.write, deletions }, changeset, moves)
}
