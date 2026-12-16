import { HollwareError } from '@hollware/core'
import type { GrantRecord, GrantTarget } from '../ports.ts'
import type { OperationContext } from './types.ts'

const HASH = /^[0-9a-f]{64}$/

function reviewGrantOf(context: Pick<OperationContext, 'principal'>): GrantRecord | undefined {
  const { principal } = context
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  return grant?.kind === 'changeset_review' ? grant : undefined
}

function wellFormed(target: GrantTarget | undefined): target is GrantTarget {
  return (
    target !== undefined &&
    typeof target.changeset === 'string' &&
    target.changeset.length > 0 &&
    typeof target.review === 'string' &&
    target.review.length > 0 &&
    Number.isSafeInteger(target.generation) &&
    target.generation >= 0 &&
    typeof target.hash === 'string' &&
    HASH.test(target.hash)
  )
}

export function targetOf(
  context: Pick<OperationContext, 'principal'>,
): GrantTarget | null | undefined {
  const { principal } = context
  if (principal.kind !== 'token' || principal.agent === undefined) return undefined
  const grant = reviewGrantOf(context)
  return grant !== undefined && wellFormed(grant.target) ? grant.target : null
}

export function atTarget(
  target: GrantTarget,
  now: {
    readonly changeset: { readonly id: string; readonly generation: number }
    readonly hash: string
  },
): boolean {
  return (
    target.changeset === now.changeset.id &&
    target.generation === now.changeset.generation &&
    target.hash === now.hash
  )
}

export function readAtTarget(
  context: Pick<OperationContext, 'principal'>,
  now: {
    readonly changeset: { readonly id: string; readonly generation: number }
    readonly hash: string
  },
): void {
  const grant = reviewGrantOf(context)
  if (grant === undefined) return
  if (wellFormed(grant.target) && atTarget(grant.target, now)) return
  throw new HollwareError(
    'insufficient_scope',
    `This grant reads the ChangeSet ${now.changeset.id} only as it was reviewed, and it is not that ChangeSet as it was: what it holds or what it changes moved since, or the grant names another.`,
    'Ask a person of the admin to request a review of this ChangeSet again and issue you a grant for it.',
  )
}
