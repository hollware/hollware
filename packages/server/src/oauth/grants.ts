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

export async function revokeGrants(
  helpers: Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>,
  userId: string,
  made: Date,
): Promise<number> {
  const until = Math.floor(made.getTime() / 1000)
  let revoked = 0
  let cursor: string | undefined
  do {
    const listed = await helpers.listUserGrants(userId, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    })
    for (const grant of listed.items) {
      if (grant.createdAt > until) continue
      await helpers.revokeGrant(grant.id, userId)
      revoked += 1
    }
    cursor = listed.cursor
  } while (cursor !== undefined)
  return revoked
}
