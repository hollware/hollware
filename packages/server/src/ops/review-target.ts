import { canonicalJson, HollwareError } from '@hollware/core'
import type {
  ChangesetEntryView,
  GrantTarget,
  HeldDefinition,
  ProductionBase,
  StoredChangeset,
} from '../ports.ts'
import { generationOf } from './changesets.ts'
import type { OperationContext } from './types.ts'

export interface ReviewedState {
  readonly changeset: Pick<StoredChangeset, 'id' | 'generation' | 'status'>
  readonly hash: string
  readonly base: ProductionBase
  readonly definition: HeldDefinition
  readonly items: readonly ChangesetEntryView[]
}

const HEX = /^[0-9a-f]{64}$/

function wellFormed(target: GrantTarget | undefined): target is GrantTarget {
  return (
    target !== undefined &&
    target.changeset.length > 0 &&
    target.review.length > 0 &&
    Number.isSafeInteger(target.generation) &&
    target.generation >= 0 &&
    HEX.test(target.hash) &&
    HEX.test(target.snapshot)
  )
}

export function targetOf(
  context: Pick<OperationContext, 'principal'>,
): GrantTarget | null | undefined {
  const { principal } = context
  if (principal.kind !== 'token' || principal.agent === undefined) return undefined
  const grant = principal.agent.grant
  return grant?.kind === 'changeset_review' && wellFormed(grant.target) ? grant.target : null
}

export function underReviewGrant(context: Pick<OperationContext, 'principal'>): boolean {
  const { principal } = context
  return principal.kind === 'token' && principal.agent?.grant?.kind === 'changeset_review'
}

export async function reviewDigest(now: ReviewedState): Promise<string> {
  const text = canonicalJson({
    changeset: {
      id: now.changeset.id,
      generation: now.changeset.generation,
      status: now.changeset.status,
    },
    hash: now.hash,
    base: now.base,
    definition: now.definition,
    items: now.items
      .toSorted((left, right) => (left.entry.id < right.entry.id ? -1 : 1))
      .map((item) => {
        const { publishedGroup: _published, ...entry } = item.entry
        const { translationGroup: _group, ...revision } = item.revision
        return { ...item, entry, revision }
      }),
  })
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function movedSinceReview(changeset: string): HollwareError {
  return new HollwareError(
    'insufficient_scope',
    `This grant reads the ChangeSet ${changeset} as it was reviewed, and it has changed since: what it holds, a draft it shows, what the site publishes, its definition or its pending review is no more as it was.`,
    'Ask a person of the admin to request a review of this ChangeSet again and issue you a grant for it.',
  )
}

async function stillReviewed(
  context: Pick<OperationContext, 'store' | 'site'>,
  target: GrantTarget,
): Promise<boolean> {
  const site = context.site.key
  const [held, pending] = await Promise.all([
    generationOf({ store: context.store, site: context.site }, target.changeset),
    context.store.pendingChangesetReview(site, target.changeset),
  ])
  return (
    held !== null &&
    pending !== null &&
    pending.id === target.review &&
    pending.generation === target.generation &&
    pending.hash === target.hash &&
    held.changeset.generation === target.generation &&
    held.hash === target.hash &&
    (await reviewDigest(held)) === target.snapshot
  )
}

export async function asReviewed<Output>(
  context: Pick<OperationContext, 'principal' | 'store' | 'site'>,
  run: () => Promise<Output>,
): Promise<Output> {
  if (!underReviewGrant(context)) return run()
  const target = targetOf(context)
  if (target === null || target === undefined) throw movedSinceReview('')
  let output: Output
  try {
    output = await run()
  } catch (error) {
    if (!(await stillReviewed(context, target))) throw movedSinceReview(target.changeset)
    throw error
  }
  if (!(await stillReviewed(context, target))) throw movedSinceReview(target.changeset)
  return output
}

export function staleAtIssue(changeset: string): {
  readonly code: string
  readonly message: string
  readonly fix: string
} {
  return {
    code: 'conflict',
    message: `The ChangeSet ${changeset} is no more as its pending review asked: a block type, recipe or layout it changes moved live since, or what it holds changed.`,
    fix: 'Resolve the stale definition: call set_block_type, set_recipe or set_layout in the ChangeSet again with revision, the one that is live now, and proposal, the one the ChangeSet has, which takes what is live as its base. Then request the review again, and issue the grant.',
  }
}
