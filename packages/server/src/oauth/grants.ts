import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

const GRANT_PAGES = 10

export async function grantsOf(helpers: OAuthHelpers, userId: string): Promise<GrantSummary[]> {
  const grants: GrantSummary[] = []
  let cursor: string | undefined
  for (let page = 0; page < GRANT_PAGES; page++) {
    const listed = await helpers.listUserGrants(userId, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    })
    grants.push(...listed.items)
    cursor = listed.cursor
    if (cursor === undefined) break
  }
  return grants
}

export async function revokeGrants(helpers: OAuthHelpers, userId: string): Promise<number> {
  const grants = await grantsOf(helpers, userId)
  for (const grant of grants) await helpers.revokeGrant(grant.id, userId)
  return grants.length
}
