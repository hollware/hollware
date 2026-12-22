import { refused } from './json.ts'
import { insufficientScope } from '../auth/index.ts'
import type { Principal } from '../auth/types.ts'

function readsWholeSite(principal: Principal): boolean {
  if (principal.kind !== 'token') return true
  return principal.bounds === undefined && principal.agent?.grant?.kind !== 'changeset_review'
}

export function refusedWholeSite(principal: Principal, metadataUrl: string): Response | null {
  if (!principal.scopes.includes('content:read')) {
    return insufficientScope(['content:read'], metadataUrl)
  }
  if (readsWholeSite(principal)) return null
  return refused(
    'insufficient_scope',
    'This grant reads only what it was issued for, and this route answers from the whole site.',
    'Read over MCP what the grant covers, or read the site with a read token.',
    403,
  )
}

const OPERATION = /^\/v1\/ops\/[a-z_]+$/

export function refusedReviewRoute(
  principal: Principal,
  resource: 'mcp' | 'editorial' | 'v1',
  request: Request,
): Response | null {
  if (readsWholeSite(principal) || resource !== 'v1') return null
  if (request.method === 'POST' && OPERATION.test(new URL(request.url).pathname)) return null
  return refused(
    'insufficient_scope',
    'This grant or bounded token calls its operations over MCP or /v1/ops, and no other route.',
    'Call the operations it reaches over MCP or POST /v1/ops/<name>.',
    403,
  )
}
