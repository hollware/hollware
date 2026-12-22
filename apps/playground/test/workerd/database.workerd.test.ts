import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

it('has the tables of the @hollware/server migrations, and no others', async () => {
  const { results } = await env.DB.prepare(
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
        AND name NOT IN ('d1_migrations', 'sqlite_sequence')
      ORDER BY name`,
  ).all<{ name: string }>()

  expect(results.map((row) => row.name)).toEqual([
    '_hollware_meta',
    'admin_sign_outs',
    'agent_grants',
    'anonymizations',
    'audit_log',
    'auth_challenges',
    'grant_cleanups',
    'grant_drains',
    'identities',
    'invitations',
    'members',
    'passkeys',
    'presence',
    'preview_grants',
    'sessions',
    'site_analytics',
    'site_changes',
    'site_secrets',
    'sites',
    'tokens',
    'users',
  ])
})
