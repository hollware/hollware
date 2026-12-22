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

function isScope(value: string): value is Scope {
  return SCOPES.some((scope) => scope === value)
}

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

function withImplied(scopes: readonly Scope[]): Scope[] {
  const all = new Set<Scope>(scopes)
  for (const scope of scopes) for (const implied of IMPLIED[scope] ?? []) all.add(implied)
  return SCOPES.filter((scope) => all.has(scope))
}

const ROLES = ['owner', 'admin', 'editor', 'author', 'reviewer'] as const

type Role = (typeof ROLES)[number]

function isRole(value: string): value is Role {
  return ROLES.some((role) => role === value)
}

const ROLE_SCOPES: Readonly<Record<Role, readonly Scope[]>> = {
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

function effectiveScopes(role: string, tokenScopes: readonly Scope[]): Scope[] {
  if (!isRole(role)) return []
  const granted = withImplied(tokenScopes)
  return ROLE_SCOPES[role].filter((scope) => granted.includes(scope))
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

export const PINNED_FROM =
  'git tags @hollware/core@2.4.1 and @hollware/server@2.4.1, checked by tests/conventions/pinned-release.test.ts, which derives the gate of each route from their source but the protocol of MCP, whose statuses a Worker of 2.4.1 answered a token of no scope in PROBED_2_4_1: @cloudflare/workers-oauth-provider 1.4.2 advertises requiredScopes and enforces none'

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

export type Gate = 'protocol' | 'operation' | 'admin' | readonly string[]

export const TOKEN_ROUTES_2_4_1: readonly (readonly [string, string, Gate])[] = [
  ['ALL', '/mcp', 'protocol'],
  ['ALL', '/mcp/editorial', 'protocol'],
  ['POST', '/v1/ops/:name', 'operation'],
  ['GET', '/v1/site', ['content:read']],
  ['GET', '/v1/redirects', ['content:read']],
  ['GET', '/v1/resolve', ['content:read']],
  ['GET', '/v1/search', ['content:read']],
  ['GET', '/v1/site/menus/:name', ['content:read']],
  ['GET', '/v1/:collection', ['content:read']],
  ['GET', '/v1/:collection/navigation', ['content:read']],
  ['GET', '/v1/:collection/translations/:group', ['content:read']],
  ['GET', '/v1/:collection/:locale/:slug', ['content:read']],
  ['POST', '/v1/preview/redeem', ['content:read']],
  ['PUT', '/v1/assets', ['media:write']],
  ['POST', '/v1/uploads', ['media:write']],
  ['PUT', '/v1/uploads/:id/parts/:part', ['media:write']],
  ['POST', '/v1/uploads/:id/complete', ['media:write']],
  ['DELETE', '/v1/uploads/:id', ['media:write']],
  ['GET', '/v1/backups/:date', ['site:owner']],
  ['GET', '/v1/assets/:id/original', ['content:read']],
  ['GET', '/v1/admin/me', 'admin'],
  ['GET', '/v1/admin/version', 'admin'],
  ['POST', '/v1/admin/preview', 'admin'],
  ['POST', '/v1/admin/preview/document', 'admin'],
  ['POST', '/v1/admin/presence', 'admin'],
  ['GET', '/v1/admin/tokens', 'admin'],
  ['POST', '/v1/admin/tokens', 'admin'],
  ['POST', '/v1/admin/tokens/:id/revoke', 'admin'],
  ['GET', '/v1/admin/people', 'admin'],
  ['POST', '/v1/admin/people/role', 'admin'],
  ['POST', '/v1/admin/people/remove', 'admin'],
  ['POST', '/v1/admin/people/anonymize', 'admin'],
  ['POST', '/v1/admin/invitations', 'admin'],
  ['POST', '/v1/admin/invitations/:id/renew', 'admin'],
  ['POST', '/v1/admin/invitations/:id/revoke', 'admin'],
  ['POST', '/v1/admin/entries/:id/purge', 'admin'],
  ['GET', '/v1/admin/agents', 'admin'],
  ['POST', '/v1/admin/agents', 'admin'],
  ['DELETE', '/v1/admin/agents/:id', 'admin'],
  ['POST', '/v1/admin/grants', 'admin'],
  ['POST', '/v1/admin/changesets/:id/review-grants', 'admin'],
  ['GET', '/v1/admin/agents/deliveries', 'admin'],
  ['GET', '/v1/admin/database', 'admin'],
  ['GET', '/v1/admin/deliveries', 'admin'],
  ['POST', '/v1/admin/events/:id/retry', 'admin'],
  ['GET', '/v1/admin/activity', 'admin'],
  ['GET', '/v1/admin/activity.csv', 'admin'],
  ['GET', '/v1/admin/account', 'admin'],
  ['POST', '/v1/admin/account/passkeys/remove', 'admin'],
  ['POST', '/v1/admin/account/passkeys/options', 'admin'],
  ['POST', '/v1/admin/account/passkeys/verify', 'admin'],
  ['POST', '/v1/admin/account/passkeys/rename', 'admin'],
  ['POST', '/v1/admin/account/name', 'admin'],
  ['POST', '/v1/admin/account/apps/revoke', 'admin'],
  ['POST', '/v1/admin/account/sessions/end', 'admin'],
]

export const PROBED_2_4_1: readonly (readonly [
  string,
  string,
  Gate,
  Readonly<Record<string, number>>,
])[] = [
  [
    'ALL',
    '/mcp',
    'protocol',
    { initialize: 200, ping: 200, 'tools/list': 200, 'prompts/list': 200, 'tools/call': 403 },
  ],
  [
    'ALL',
    '/mcp/editorial',
    'protocol',
    { initialize: 200, ping: 200, 'tools/list': 200, 'tools/call': 403 },
  ],
]

export const PUBLIC_ROUTES_2_4_1: readonly (readonly [string, string])[] = [
  ['GET', '/v1'],
  ['GET', '/v1/'],
  ['GET', '/v1/openapi.json'],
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

export function operationsServed(scopes: readonly string[]): string[] {
  return Object.entries(OPERATIONS_2_4_1)
    .filter(([, required]) => missingScopes(scopes, required).length === 0)
    .map(([name]) => name)
}

export function routesServed(scopes: readonly string[]): string[] {
  const operations = operationsServed(scopes)
  return TOKEN_ROUTES_2_4_1.filter(([, , gate]) =>
    gate === 'protocol'
      ? true
      : gate === 'operation'
        ? operations.length > 0
        : gate === 'admin'
          ? false
          : missingScopes(scopes, gate).length === 0,
  ).map(([method, path]) => `${method} ${path}`)
}
