import {
  BLOCK_LIMITS,
  canonicalJson,
  HollwareError,
  runContracts,
  storedBlockType,
  type ResolvedSite,
  type Verdict,
  type Violation,
} from '@hollware/core'
import type { BlockUse, HeldDefinition } from '../ports.ts'
import { refusalVerdict, verdictView } from './answers.ts'
import { candidateOf, compileCandidate } from './candidate.ts'
import { processFor } from './draft.ts'
import { applied, nextRevision, valueAt } from './promotion.ts'
import {
  conflict,
  definitionOf,
  heldAt,
  heldValue,
  revisionsAt,
  issuesOf,
  localeProblems,
  record,
} from './recipes.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Problem = { path: string; message: string; fix: string }

type Use = {
  entry: string
  collection: string
  revision: string | null
  draft: boolean
  pending: string[]
}

export interface Affected {
  readonly entries: Use[]
  readonly incompatible: Use[]
  readonly more: boolean
  readonly failing: { readonly entry: string; readonly verdict: Verdict } | null
}

function useOf(use: BlockUse): Use {
  return {
    entry: use.entryId,
    collection: use.collection,
    revision: use.revisionId,
    draft: use.draft,
    pending: [...use.pending],
  }
}

function namesIn(violation: Violation): string[] {
  const params = violation.params ?? {}
  return ['component', 'block', 'child', 'name'].flatMap((key) => {
    const value: unknown = params[key]
    return typeof value === 'string' ? [value] : []
  })
}

export async function blockErrors(
  context: Pick<OperationContext, 'store'>,
  site: ResolvedSite,
  use: { readonly entryId: string; readonly collection: string; readonly revisionId: string },
  names: readonly string[],
): Promise<Verdict | null> {
  const found = await context.store.findEntryById(site.key, use.entryId, 'published')
  const collection = site.collections.get(use.collection)
  if (found === null || found.revision.id !== use.revisionId || collection === undefined) {
    return null
  }
  const processed = await processFor(site, collection, found.revision.markdown)
  if (!processed.ok) return null
  const verdict = await runContracts({
    site,
    collection,
    locale: found.entry.locale,
    slug: found.entry.slug,
    entryId: use.entryId,
    phase: 'publish',
    markdown: processed.value,
    entries: context.store.lookup(site.key, null),
  })
  const errors = verdict.errors.filter(
    (violation) =>
      (violation.contract === 'components' || violation.contract === 'unknown-component') &&
      namesIn(violation).some((name) => names.includes(name)),
  )
  return errors.length === 0 ? null : { ...verdict, ok: false, errors, warnings: [] }
}

export async function affectedBy(
  context: Pick<OperationContext, 'store'>,
  site: ResolvedSite,
  changeset: string,
  names: readonly string[],
): Promise<Affected> {
  const limit = BLOCK_LIMITS.migrations
  const uses = await context.store.blockUses(site.key, { names, limit: limit + 1, changeset })
  const entries: Use[] = []
  const incompatible: Use[] = []
  let failing: Affected['failing'] = null
  for (const use of uses.slice(0, limit)) {
    if (use.draft || use.pending.length > 0) incompatible.push(useOf(use))
    if (use.revisionId === null) continue
    const verdict = await blockErrors(
      context,
      site,
      { entryId: use.entryId, collection: use.collection, revisionId: use.revisionId },
      names,
    )
    if (verdict === null) continue
    entries.push(useOf(use))
    failing ??= { entry: use.entryId, verdict }
  }
  return { entries, incompatible, more: uses.length > limit, failing }
}

function candidateWith(
  context: OperationContext,
  held: HeldDefinition,
  path: readonly string[],
  value: unknown,
) {
  return compileCandidate(
    context.site.key,
    applied(definitionOf(held), [
      ...held.changes,
      { path, value: value === null ? null : canonicalJson(value) },
    ]),
  )
}

function boundsProblems(held: HeldDefinition, path: readonly string[], value: unknown, at: string) {
  const next = applied(definitionOf(held), [...held.changes, { path, value: canonicalJson(value) }])
  const blocks = valueAt(next, ['blocks']) ?? '{}'
  const problems: Problem[] = []
  if (Object.keys(JSON.parse(blocks)).length > BLOCK_LIMITS.types) {
    problems.push({
      path: at,
      message: `would make the site's block types more than ${BLOCK_LIMITS.types}`,
      fix: 'Delete a block type with delete_block_type first.',
    })
  }
  if (new TextEncoder().encode(blocks).length > BLOCK_LIMITS.bytes) {
    problems.push({
      path: at,
      message: `would make the site's block types weigh more than ${BLOCK_LIMITS.bytes} bytes`,
      fix: 'Keep smaller schemas.',
    })
  }
  return problems
}

function affectedView(affected: Affected) {
  return { entries: affected.entries, incompatible: affected.incompatible, more: affected.more }
}

export const setBlockType: OperationHandler<'set_block_type'> = async (input, context) => {
  const path = ['blocks', input.name]
  const held = await heldAt(context, input.changeset)
  const {
    value: block,
    revision,
    reconciled,
    refused,
  } = revisionsAt(
    held,
    path,
    (raw) => {
      const parsed = storedBlockType.safeParse(raw)
      return parsed.success ? parsed.data : null
    },
    input.revision,
    input.proposal,
  )
  if (refused) return conflict(revision)
  const at = `sites.${context.site.key}.blocks.${input.name}`
  const labels = localeProblems(context.site, `${at}.label`, input.label ?? {})
  if (labels.length > 0) return { outcome: 'invalid', problems: labels }
  const parsed = storedBlockType.safeParse({
    revision: await nextRevision(context, path),
    label: input.label ?? {},
    ...(input.description === undefined ? {} : { description: input.description }),
    props: input.props,
    slots: input.slots ?? {},
    allowedIn: input.allowedIn,
  })
  if (!parsed.success) return { outcome: 'invalid', problems: issuesOf(at, parsed.error.issues) }
  const value = parsed.data
  if (
    !reconciled &&
    block !== null &&
    canonicalJson({ ...block, revision }) === canonicalJson({ ...value, revision })
  ) {
    return { outcome: 'unchanged', revision }
  }
  const bounds = boundsProblems(held, path, value, at)
  if (bounds.length > 0) return { outcome: 'invalid', problems: bounds }
  const made = candidateWith(context, held, path, value)
  if ('problems' in made) return { outcome: 'invalid', problems: [...made.problems] }
  const affected = await affectedBy(context, made.site, input.changeset, [input.name])
  if (affected.more) return { outcome: 'blocked', affected: affectedView(affected) }
  return (
    (await record(context, input.changeset, held, path, value, reconciled)) ?? {
      outcome: 'recorded',
      revision: value.revision,
      affected: affectedView(affected),
    }
  )
}

export const deleteBlockType: OperationHandler<'delete_block_type'> = async (input, context) => {
  const path = ['blocks', input.name]
  const held = await heldAt(context, input.changeset)
  const current = storedBlockType.safeParse(heldValue(held, path))
  if (!current.success) return { outcome: 'not_found' }
  if (input.revision !== current.data.revision) return conflict(current.data.revision)
  const uses = await context.store.blockUses(context.site.key, {
    names: [input.name],
    limit: BLOCK_LIMITS.migrations + 1,
    changeset: input.changeset,
  })
  if (uses.length > 0) {
    const all = uses.slice(0, BLOCK_LIMITS.migrations).map(useOf)
    return {
      outcome: 'blocked',
      affected: {
        entries: all.filter((use) => use.revision !== null),
        incompatible: all.filter((use) => use.draft || use.pending.length > 0),
        more: uses.length > BLOCK_LIMITS.migrations,
      },
    }
  }
  const made = candidateWith(context, held, path, null)
  if ('problems' in made) {
    throw new HollwareError(
      'conflict',
      `Deleting the block type ${input.name} would leave a site whose definition does not hold: ${made.problems.map((one) => `${one.path} ${one.message}`).join('; ')}.`,
      'Change the block types that name it in their slots first.',
    )
  }
  return (await record(context, input.changeset, held, path, null)) ?? { outcome: 'recorded' }
}

export const getBlockType: OperationHandler<'get_block_type'> = async (input, context) => {
  if (input.changeset === undefined) {
    const parsed = storedBlockType.safeParse(context.site.blocks[input.name])
    return parsed.success ? { outcome: 'ok', blockType: parsed.data } : { outcome: 'not_found' }
  }
  const held = await heldAt(context, input.changeset)
  const parsed = storedBlockType.safeParse(
    JSON.parse(
      valueAt(applied(definitionOf(held), held.changes), ['blocks', input.name]) ?? 'null',
    ),
  )
  if (!parsed.success) return { outcome: 'not_found' }
  const affected = await affectedBy(context, context.site, input.changeset, [input.name])
  return { outcome: 'ok', blockType: parsed.data, affected: affectedView(affected) }
}

export async function brokenBlocks(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
): Promise<{
  readonly failedEntry: string
  readonly verdict: ReturnType<typeof verdictView>
} | null> {
  const names = changedBlockTypes(held)
  const affected = await affectedBy(
    context,
    candidateOf(context.site.key, changeset, held),
    changeset,
    names,
  )
  if (affected.failing !== null) {
    return { failedEntry: affected.failing.entry, verdict: verdictView(affected.failing.verdict) }
  }
  if (!affected.more) return null
  const uses = await context.store.blockUses(context.site.key, {
    names,
    limit: BLOCK_LIMITS.migrations + 1,
    changeset,
  })
  const last = uses.at(-1)
  if (last === undefined) return null
  return {
    failedEntry: last.entryId,
    verdict: refusalVerdict('publish', [
      {
        contract: 'components',
        severity: 'error',
        code: 'block.limit',
        params: { max: BLOCK_LIMITS.migrations },
        path: '/body',
        message: `More than ${BLOCK_LIMITS.migrations} entries hold blocks of ${names.join(', ')}, too many to check before they go live.`,
        fix: 'Change the block types in a ChangeSet of their own, a few entries at a time.',
      },
    ]),
  }
}

export function changedBlockTypes(held: HeldDefinition): string[] {
  return held.changes.flatMap(({ path: [root, name] }) =>
    root === 'blocks' && name !== undefined ? [name] : [],
  )
}
