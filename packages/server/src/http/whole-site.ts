import { insufficientScope } from '../auth/index.ts'
import type { Principal } from '../auth/types.ts'

function readsWholeSite(principal: Principal): boolean {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant === undefined) return true
  return grant.kind !== 'changeset_review' && grant.collections === null && grant.paths === null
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
