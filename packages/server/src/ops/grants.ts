import type { Scope } from '@hollware/core'
import type { StoredGrant } from '../ports.ts'
import type { OperationContext, OperationHandler } from './types.ts'

function count(used: number, limit: number | null) {
  return { used, limit }
}

export function grantSummary(grant: StoredGrant, now: string) {
  return {
    id: grant.id,
    kind: grant.kind,
    ...(grant.target === undefined ? {} : { changeset: grant.target.changeset }),
    agent: grant.agent,
    agentId: grant.agentUserId,
    issuedBy: grant.issuedBy,
    intent: grant.intent,
    scopes: [...grant.scopes],
    collections: grant.collections === null ? null : [...grant.collections],
    paths: grant.paths === null ? null : [...grant.paths],
    expiresAt: grant.expiresAt,
    revokedAt: grant.revokedAt,
    state:
      grant.revokedAt !== null
        ? ('revoked' as const)
        : grant.expiresAt <= now
          ? ('expired' as const)
          : ('active' as const),
    usage: {
      operations: count(grant.used.operations, grant.budget.operations),
      revisions: count(grant.used.revisions, grant.budget.revisions),
      bytes: count(grant.used.bytes, grant.budget.bytes),
    },
    createdAt: grant.issuedAt,
  }
}

function readerOf(
  context: OperationContext,
): { id: string | null; issuedBy: string | null } | null {
  const { principal } = context
  if (principal.kind === 'binding') return null
  const held: readonly Scope[] = principal.scopes
  if (held.includes('site:owner')) return { id: null, issuedBy: null }
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant !== undefined) return { id: grant.id, issuedBy: null }
  return { id: null, issuedBy: principal.userId }
}

export const listGrants: OperationHandler<'list_grants'> = async (input, context) => {
  const reader = readerOf(context)
  const now = context.clock.now().toISOString()
  if (reader === null) return { outcome: 'ok', grants: [] }
  const grants = await context.store.listGrants(context.site.key, {
    ...reader,
    activeAt: input.state === 'active' ? now : null,
  })
  return { outcome: 'ok', grants: grants.map((grant) => grantSummary(grant, now)) }
}

export const revokeGrant: OperationHandler<'revoke_grant'> = async (input, context) => {
  const { principal } = context
  const site = context.site.key
  const now = context.clock.now().toISOString()
  const [found] = await context.store.listGrants(site, {
    id: input.id,
    issuedBy: null,
    activeAt: null,
  })
  const held: readonly Scope[] = principal.scopes
  const owner = held.includes('site:owner')
  const issuer = principal.kind !== 'binding' && found?.issuedBy === principal.userId
  if (found === undefined || (!owner && !issuer)) return { outcome: 'not_found' }
  if (grantSummary(found, now).state !== 'active') {
    return { outcome: 'ended', grant: grantSummary(found, now) }
  }
  await context.store.revokeGrant(site, input.id, now)
  await context.grants?.revoke(site, input.id, now)
  return { outcome: 'revoked', grant: grantSummary({ ...found, revokedAt: now }, now) }
}
