import { insufficientScope } from '../auth/index.ts'
import type { Principal } from '../auth/types.ts'

function readsWholeSite(principal: Principal): boolean {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant === undefined) return true
  return grant.kind !== 'changeset_review'
}

export function refusedWholeSite(principal: Principal, metadataUrl: string): Response | null {
  if (!principal.scopes.includes('content:read')) {
    return insufficientScope(['content:read'], metadataUrl)
  }
  if (readsWholeSite(principal)) return null
  return Response.json(
    {
      code: 'insufficient_scope',
      message:
        'This grant reads only what it was issued for, and this route answers from the whole site.',
      fix: 'Read over MCP what the grant covers, or read the site with a read token.',
    },
    { status: 403, headers: { 'cache-control': 'no-store' } },
  )
}

const OPERATION = /^\/v1\/ops\/[a-z_]+$/

export function refusedReviewRoute(
  principal: Principal,
  resource: 'mcp' | 'editorial' | 'v1',
  request: Request,
): Response | null {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant?.kind !== 'changeset_review') return null
  if (resource !== 'v1') return null
  if (request.method === 'POST' && OPERATION.test(new URL(request.url).pathname)) return null
  return Response.json(
    {
      code: 'insufficient_scope',
      message:
        'This grant reviews one ChangeSet over MCP or /v1/ops: get_changeset, list_evidence and record_evidence, and no other route.',
      fix: 'Call those operations with the ChangeSet the grant was issued for.',
    },
    { status: 403, headers: { 'cache-control': 'no-store' } },
  )
}
