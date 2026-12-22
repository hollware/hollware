import type { DatabaseSync } from 'node:sqlite'

const SCOPES = [
  'content:read',
  'content:write',
  'content:publish',
  'schema:admin',
  'site:owner',
  'review:read',
  'review:comment',
  'entries:write',
  'changesets:write',
  'menus:manage',
  'layouts:manage',
  'media:write',
  'versions:manage',
  'analytics:manage',
  'webhooks:manage',
] as const

type Scope = (typeof SCOPES)[number]

const IMPLIED: Readonly<Partial<Record<Scope, readonly Scope[]>>> = {
  'content:read': ['review:read'],
  'content:write': [
    'review:comment',
    'entries:write',
    'changesets:write',
    'menus:manage',
    'layouts:manage',
    'media:write',
  ],
  'schema:admin': ['versions:manage', 'analytics:manage', 'webhooks:manage'],
}

function isScope(value: string): value is Scope {
  return SCOPES.some((scope) => scope === value)
}

function withImplied(scopes: readonly Scope[]): Scope[] {
  const all = new Set<Scope>(scopes)
  for (const scope of scopes) for (const implied of IMPLIED[scope] ?? []) all.add(implied)
  return SCOPES.filter((scope) => all.has(scope))
}

const ROLE_SCOPES: Readonly<Record<string, readonly Scope[]>> = {
  owner: withImplied([
    'content:read',
    'content:write',
    'content:publish',
    'schema:admin',
    'site:owner',
    'review:read',
    'review:comment',
  ]),
  admin: withImplied([
    'content:read',
    'content:write',
    'content:publish',
    'schema:admin',
    'review:read',
    'review:comment',
  ]),
  editor: withImplied([
    'content:read',
    'content:write',
    'content:publish',
    'review:read',
    'review:comment',
  ]),
  author: withImplied(['content:read', 'content:write', 'review:read', 'review:comment']),
  reviewer: withImplied(['content:read', 'review:read', 'review:comment']),
}

function parseTokenScopes(json: string): Scope[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((value): value is Scope => typeof value === 'string' && isScope(value))
}

function effectiveScopes(role: string, tokenScopes: readonly Scope[]): Scope[] {
  const scopes = ROLE_SCOPES[role]
  if (scopes === undefined) return []
  const granted = withImplied(tokenScopes)
  return scopes.filter((scope) => granted.includes(scope))
}

export const PINNED_FROM =
  'git tags @hollware/core@2.4.1 (OPERATIONS of packages/core/src/operations/specs.ts, reads.ts and evidence.ts) and @hollware/server@2.4.1 (requiredScopes of every resource server in packages/server/src/oauth/server.ts; the routes of packages/server/src/http/gateway.ts, read-api.ts, ops-api.ts, asset-upload.ts and admin-api.ts that read a bearer token, each through protect)'

export const OPERATIONS_2_4_1: Readonly<Record<string, readonly string[]>> = {
  abandon_changeset: ['changesets:write'],
  activate_changeset: ['content:publish'],
  approve_review: ['content:publish'],
  cancel_operation: ['content:read'],
  comment_review: ['review:comment'],
  compare_content_versions: ['content:read'],
  compare_translation: ['content:read'],
  complete_upload: ['media:write'],
  connect_analytics: ['analytics:manage'],
  content_stats: ['content:read'],
  create_changeset: ['changesets:write'],
  create_content_version: ['versions:manage'],
  create_draft: ['entries:write'],
  create_site: ['site:owner'],
  delete_block_type: ['layouts:manage'],
  delete_content_version: ['versions:manage'],
  delete_entry: ['entries:write'],
  delete_menu: ['menus:manage'],
  delete_recipe: ['layouts:manage'],
  delete_section: ['entries:write'],
  delete_site: ['site:owner'],
  describe_site: ['content:read'],
  disconnect_analytics: ['analytics:manage'],
  enable_content_versions: ['schema:admin'],
  get_analytics: ['analytics:manage'],
  get_asset: ['content:read'],
  get_block_type: ['content:read'],
  get_changeset: ['content:read'],
  get_entry: ['content:read'],
  get_menu: ['content:read'],
  get_operation: ['content:read'],
  get_recipe: ['content:read'],
  get_release: ['content:read'],
  get_review: ['review:read'],
  get_revision: ['content:read'],
  get_structure: ['content:read'],
  get_translations: ['content:read'],
  insert_section: ['entries:write'],
  list_asset_usages: ['content:read'],
  list_assets: ['content:read'],
  list_backups: ['site:owner'],
  list_changesets: ['content:read'],
  list_entries: ['content:read'],
  list_evidence: ['review:read'],
  list_grants: ['content:read'],
  list_operations: ['content:read'],
  list_redirects: ['content:read'],
  list_releases: ['content:read'],
  list_reviews: ['review:read'],
  list_revisions: ['content:read'],
  make_webhook_secret: ['webhooks:manage'],
  migrate_blocks: ['layouts:manage', 'entries:write'],
  move_entry: ['entries:write'],
  move_section: ['entries:write'],
  port_change: ['entries:write', 'changesets:write'],
  preview_changeset: ['content:read'],
  preview_entry: ['content:read'],
  publish: ['entries:write'],
  rebase_changeset: ['changesets:write'],
  record_evidence: ['review:comment'],
  reject_review: ['content:publish'],
  request_changes: ['content:publish'],
  request_review: ['entries:write'],
  request_upload: ['media:write'],
  resolve_item: ['entries:write', 'changesets:write'],
  restore_content_version: ['content:publish'],
  restore_entry: ['entries:write'],
  restore_revision: ['entries:write'],
  restore_site: ['site:owner'],
  revoke_grant: ['content:read'],
  rollback_release: ['content:publish'],
  schedule_unpublish: ['content:publish'],
  search: ['content:read'],
  set_block_type: ['layouts:manage'],
  set_collection: ['schema:admin'],
  set_content_version_alias: ['versions:manage'],
  set_layout: ['layouts:manage'],
  set_menu: ['menus:manage'],
  set_recipe: ['layouts:manage'],
  unpublish: ['content:publish'],
  update_asset: ['media:write'],
  update_content_version: ['versions:manage'],
  update_draft: ['entries:write'],
  update_fields: ['entries:write'],
  update_section: ['entries:write'],
  update_site: ['schema:admin'],
  upload_asset: ['media:write'],
  validate: ['content:read'],
}

export const RESOURCE_SCOPES_2_4_1: Readonly<
  Record<'mcp' | 'editorial' | 'v1', readonly string[]>
> = {
  mcp: ['content:read'],
  editorial: ['content:read'],
  v1: ['content:read'],
}

export const TOKEN_ROUTES_2_4_1: readonly (readonly [
  string,
  string,
  'mcp' | 'editorial' | 'v1',
])[] = [
  ['ALL', '/mcp', 'mcp'],
  ['ALL', '/mcp/editorial', 'editorial'],
  ['POST', '/v1/ops/:name', 'v1'],
  ['GET', '/v1/site', 'v1'],
  ['GET', '/v1/redirects', 'v1'],
  ['GET', '/v1/resolve', 'v1'],
  ['GET', '/v1/search', 'v1'],
  ['GET', '/v1/site/menus/:name', 'v1'],
  ['GET', '/v1/:collection', 'v1'],
  ['GET', '/v1/:collection/navigation', 'v1'],
  ['GET', '/v1/:collection/translations/:group', 'v1'],
  ['GET', '/v1/:collection/:locale/:slug', 'v1'],
  ['POST', '/v1/preview/redeem', 'v1'],
  ['PUT', '/v1/assets', 'v1'],
  ['POST', '/v1/uploads', 'v1'],
  ['PUT', '/v1/uploads/:id/parts/:part', 'v1'],
  ['POST', '/v1/uploads/:id/complete', 'v1'],
  ['DELETE', '/v1/uploads/:id', 'v1'],
  ['GET', '/v1/backups/:date', 'v1'],
  ['GET', '/v1/assets/:id/original', 'v1'],
  ['GET', '/v1/admin/me', 'v1'],
  ['GET', '/v1/admin/version', 'v1'],
  ['POST', '/v1/admin/preview', 'v1'],
  ['POST', '/v1/admin/preview/document', 'v1'],
  ['POST', '/v1/admin/presence', 'v1'],
  ['GET', '/v1/admin/tokens', 'v1'],
  ['POST', '/v1/admin/tokens', 'v1'],
  ['POST', '/v1/admin/tokens/:id/revoke', 'v1'],
  ['GET', '/v1/admin/people', 'v1'],
  ['POST', '/v1/admin/people/role', 'v1'],
  ['POST', '/v1/admin/people/remove', 'v1'],
  ['POST', '/v1/admin/people/anonymize', 'v1'],
  ['POST', '/v1/admin/invitations', 'v1'],
  ['POST', '/v1/admin/invitations/:id/renew', 'v1'],
  ['POST', '/v1/admin/invitations/:id/revoke', 'v1'],
  ['POST', '/v1/admin/entries/:id/purge', 'v1'],
  ['GET', '/v1/admin/agents', 'v1'],
  ['POST', '/v1/admin/agents', 'v1'],
  ['DELETE', '/v1/admin/agents/:id', 'v1'],
  ['POST', '/v1/admin/grants', 'v1'],
  ['POST', '/v1/admin/changesets/:id/review-grants', 'v1'],
  ['GET', '/v1/admin/agents/deliveries', 'v1'],
  ['GET', '/v1/admin/database', 'v1'],
  ['GET', '/v1/admin/deliveries', 'v1'],
  ['POST', '/v1/admin/events/:id/retry', 'v1'],
  ['GET', '/v1/admin/activity', 'v1'],
  ['GET', '/v1/admin/activity.csv', 'v1'],
  ['GET', '/v1/admin/account', 'v1'],
  ['POST', '/v1/admin/account/passkeys/remove', 'v1'],
  ['POST', '/v1/admin/account/passkeys/options', 'v1'],
  ['POST', '/v1/admin/account/passkeys/verify', 'v1'],
  ['POST', '/v1/admin/account/passkeys/rename', 'v1'],
  ['POST', '/v1/admin/account/name', 'v1'],
  ['POST', '/v1/admin/account/apps/revoke', 'v1'],
  ['POST', '/v1/admin/account/sessions/end', 'v1'],
]

const LOOKUP = `SELECT t.id AS token_id, t.site_id AS site_id, t.user_id AS user_id,
    t.kind AS kind, t.scopes AS scopes, t.expires_at AS expires_at, t.revoked_at AS revoked_at,
    t.last_used_at AS last_used_at, m.role AS role
  FROM tokens AS t JOIN members AS m ON m.user_id = t.user_id AND m.site_id = t.site_id
  WHERE t.hash = ?1`

export function scopesOfToken(db: DatabaseSync, hash: string): readonly string[] | null {
  const row = db.prepare(LOOKUP).get(hash)
  if (row === undefined) return null
  return effectiveScopes(String(row.role), parseTokenScopes(String(row.scopes)))
}

export function missingScopes(granted: readonly string[], required: readonly string[]): string[] {
  return required.filter((scope) => !granted.includes(scope))
}
