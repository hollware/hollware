import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { id, siteId, timestamps } from './columns.ts'

export const hollwareMeta = sqliteTable('_hollware_meta', {
  key: text('key').primaryKey().notNull(),
  value: text('value').notNull(),
})

export const sites = sqliteTable('sites', {
  id: text('id').primaryKey(),
  definition: text('definition'),
  version: integer('version').notNull().default(0),
  deletedAt: text('deleted_at'),
  ...timestamps(),
  retentionFencedAt: text('retention_fenced_at'),
})

export const users = sqliteTable(
  'users',
  {
    id: id('usr'),
    name: text('name'),
    role: text('role').notNull(),
    ...timestamps(),
    email: text('email'),
    emailVerifiedAt: text('email_verified_at'),
    signInsSince: text('sign_ins_since'),
    adminSignInsSince: text('admin_sign_ins_since'),
    kind: text('kind', { enum: ['person', 'agent'] })
      .notNull()
      .default('person'),
  },
  (t) => [
    check('users_role', sql`${t.role} IN ('owner', 'editor', 'reviewer')`),
    uniqueIndex('users_email').on(t.email),
  ],
)

export const identities = sqliteTable(
  'identities',
  {
    id: id('idn'),
    userId: text('user_id').notNull(),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    ...timestamps(),
  },
  (t) => [
    unique('identities_subject').on(t.provider, t.subject),
    index('identities_user').on(t.userId),
    foreignKey({ name: 'identities_user_fk', columns: [t.userId], foreignColumns: [users.id] }),
  ],
)

export const members = sqliteTable(
  'members',
  {
    id: id('mbr'),
    siteId: siteId(),
    userId: text('user_id').notNull(),
    role: text('role').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('members_id_site').on(t.id, t.siteId),
    unique('members_person').on(t.siteId, t.userId),
    foreignKey({ name: 'members_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({ name: 'members_user', columns: [t.userId], foreignColumns: [users.id] }),
    check('members_role', sql`${t.role} IN ('owner', 'admin', 'editor', 'author', 'reviewer')`),
  ],
)

export const tokens = sqliteTable(
  'tokens',
  {
    id: id('tok'),
    siteId: siteId(),
    userId: text('user_id').notNull(),
    label: text('label').notNull(),
    hash: text('hash').notNull(),
    kind: text('kind', { enum: ['personal', 'read'] })
      .notNull()
      .default('personal'),
    scopes: text('scopes').notNull(),
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
    lastUsedAt: text('last_used_at'),
    ...timestamps(),
    bounds: text('bounds'),
  },
  (t) => [
    unique('tokens_id_site').on(t.id, t.siteId),
    unique('tokens_hash').on(t.hash),
    foreignKey({ name: 'tokens_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({ name: 'tokens_user', columns: [t.userId], foreignColumns: [users.id] }),
    check('tokens_scopes', sql`json_valid(${t.scopes}) AND json_type(${t.scopes}) = 'array'`),
  ],
)

export const anonymizations = sqliteTable(
  'anonymizations',
  {
    id: id('anm'),
    siteId: siteId(),
    userId: text('user_id').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('anonymizations_id_site').on(t.id, t.siteId),
    foreignKey({ name: 'anonymizations_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const grantCleanups = sqliteTable(
  'grant_cleanups',
  {
    id: id('anm'),
    siteId: siteId(),
    userId: text('user_id').notNull(),
    everywhere: integer('everywhere').notNull(),
    cursor: text('cursor'),
    pass: integer('pass').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    unique('grant_cleanups_id_site').on(t.id, t.siteId),
    unique('grant_cleanups_person').on(t.siteId, t.userId),
    index('grant_cleanups_order').on(t.createdAt, t.id),
    index('grant_cleanups_user').on(t.userId),
    foreignKey({ name: 'grant_cleanups_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const adminSignOuts = sqliteTable(
  'admin_sign_outs',
  {
    id: id('anm'),
    siteId: siteId(),
    userId: text('user_id').notNull(),
    closedBefore: text('closed_before').notNull(),
    origins: text('origins'),
    cursor: text('cursor'),
    pass: integer('pass').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    unique('admin_sign_outs_id_site').on(t.id, t.siteId),
    unique('admin_sign_outs_user').on(t.userId),
    index('admin_sign_outs_order').on(t.createdAt, t.id),
    foreignKey({ name: 'admin_sign_outs_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const grantDrains = sqliteTable(
  'grant_drains',
  {
    id: id('anm'),
    siteId: siteId(),
    name: text('name').notNull(),
    cursor: text('cursor'),
    pass: integer('pass').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('grant_drains_id_site').on(t.id, t.siteId),
    unique('grant_drains_name').on(t.name),
    foreignKey({ name: 'grant_drains_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const passkeys = sqliteTable(
  'passkeys',
  {
    id: id('pky'),
    userId: text('user_id').notNull(),
    credentialId: text('credential_id').notNull(),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull(),
    transports: text('transports').notNull(),
    label: text('label').notNull(),
    lastUsedAt: text('last_used_at'),
    ...timestamps(),
  },
  (t) => [
    unique('passkeys_credential').on(t.credentialId),
    index('passkeys_user').on(t.userId),
    foreignKey({ name: 'passkeys_user_fk', columns: [t.userId], foreignColumns: [users.id] }),
    check('passkeys_counter', sql`${t.counter} >= 0`),
    check(
      'passkeys_json',
      sql`json_valid(${t.transports}) AND json_type(${t.transports}) = 'array'`,
    ),
  ],
)

export const invitations = sqliteTable(
  'invitations',
  {
    id: id('inv'),
    siteId: siteId(),
    hash: text('hash').notNull(),
    role: text('role').notNull(),
    userId: text('user_id'),
    expiresAt: text('expires_at').notNull(),
    usedAt: text('used_at'),
    ...timestamps(),
    email: text('email'),
    revokedAt: text('revoked_at'),
    sentAt: text('sent_at'),
  },
  (t) => [
    unique('invitations_id_site').on(t.id, t.siteId),
    unique('invitations_hash').on(t.hash),
    foreignKey({ name: 'invitations_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({ name: 'invitations_user', columns: [t.userId], foreignColumns: [users.id] }),
    check('invitations_role', sql`${t.role} IN ('owner', 'admin', 'editor', 'author', 'reviewer')`),
  ],
)

export const authChallenges = sqliteTable(
  'auth_challenges',
  {
    id: id('chl'),
    challenge: text('challenge').notNull(),
    purpose: text('purpose').notNull(),
    invitationId: text('invitation_id'),
    userId: text('user_id'),
    expiresAt: text('expires_at').notNull(),
    ...timestamps(),
    provider: text('provider'),
    nonce: text('nonce'),
    codeVerifier: text('code_verifier'),
    returnTo: text('return_to'),
  },
  (t) => [
    check(
      'auth_challenges_purpose',
      sql`${t.purpose} IN ('register', 'authenticate', 'federate', 'enroll', 'accept')`,
    ),
  ],
)

export const sessions = sqliteTable(
  'sessions',
  {
    id: id('ses'),
    userId: text('user_id').notNull(),
    hash: text('hash').notNull(),
    expiresAt: text('expires_at').notNull(),
    method: text('method').notNull().default('unknown'),
    ...timestamps(),
  },
  (t) => [
    unique('sessions_hash').on(t.hash),
    foreignKey({ name: 'sessions_user', columns: [t.userId], foreignColumns: [users.id] }),
  ],
)

export const siteChanges = sqliteTable(
  'site_changes',
  {
    id: id('sit'),
    siteId: siteId(),
    version: integer('version').notNull(),
    actorUserId: text('actor_user_id'),
    actorMeta: text('actor_meta'),
    before: text('before'),
    after: text('after'),
    ...timestamps(),
  },
  (t) => [
    unique('site_changes_id_site').on(t.id, t.siteId),
    unique('site_changes_version').on(t.siteId, t.version),
    foreignKey({ name: 'site_changes_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({ name: 'site_changes_user', columns: [t.actorUserId], foreignColumns: [users.id] }),
    check(
      'site_changes_json',
      sql`(${t.before} IS NULL OR json_valid(${t.before})) AND (${t.after} IS NULL OR json_valid(${t.after})) AND (${t.actorMeta} IS NULL OR json_valid(${t.actorMeta}))`,
    ),
  ],
)

export const siteSecrets = sqliteTable(
  'site_secrets',
  {
    id: id('sec'),
    siteId: siteId(),
    name: text('name').notNull(),
    sealed: text('sealed').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('site_secrets_id_site').on(t.id, t.siteId),
    unique('site_secrets_name').on(t.siteId, t.name),
    foreignKey({ name: 'site_secrets_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const siteAnalytics = sqliteTable(
  'site_analytics',
  {
    id: id('ana'),
    siteId: siteId(),
    provider: text('provider', { enum: ['cloudflare', 'ga4', 'plausible', 'posthog'] }).notNull(),
    settings: text('settings').notNull(),
    sealed: text('sealed').notNull(),
    checkedAt: text('checked_at'),
    ...timestamps(),
  },
  (t) => [
    unique('site_analytics_id_site').on(t.id, t.siteId),
    unique('site_analytics_site').on(t.siteId),
    foreignKey({ name: 'site_analytics_site_fk', columns: [t.siteId], foreignColumns: [sites.id] }),
    check('site_analytics_json', sql`json_valid(${t.settings})`),
    check(
      'site_analytics_provider',
      sql`${t.provider} IN ('cloudflare', 'ga4', 'plausible', 'posthog')`,
    ),
  ],
)

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: id('aud'),
    siteId: siteId(),
    action: text('action').notNull(),
    outcome: text('outcome').notNull(),
    errorCode: text('error_code'),
    actorKind: text('actor_kind').notNull(),
    actorUserId: text('actor_user_id'),
    actorTokenId: text('actor_token_id'),
    actorClientId: text('actor_client_id'),
    actorMeta: text('actor_meta'),
    targetType: text('target_type'),
    targetId: text('target_id'),
    detail: text('detail'),
    requestId: text('request_id'),
    ipHash: text('ip_hash'),
    ...timestamps(),
  },
  (t) => [
    unique('audit_log_id_site').on(t.id, t.siteId),
    index('audit_log_site_time').on(t.siteId, t.createdAt, t.id),
    index('audit_log_actor').on(t.siteId, t.actorUserId, t.createdAt),
    index('audit_log_target').on(t.siteId, t.targetType, t.targetId, t.createdAt),
    foreignKey({ name: 'audit_log_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    check('audit_log_outcome', sql`${t.outcome} IN ('ok', 'denied', 'failed')`),
    check(
      'audit_log_actor_kind',
      sql`${t.actorKind} IN ('user', 'token', 'oauth_client', 'system')`,
    ),
    check(
      'audit_log_json',
      sql`(${t.actorMeta} IS NULL OR json_valid(${t.actorMeta})) AND (${t.detail} IS NULL OR json_valid(${t.detail}))`,
    ),
    check(
      'audit_log_sizes',
      sql`length(${t.action}) <= 64 AND (${t.detail} IS NULL OR length(${t.detail}) <= 2000) AND (${t.actorMeta} IS NULL OR length(${t.actorMeta}) <= 2000)`,
    ),
  ],
)

export const agentGrants = sqliteTable(
  'agent_grants',
  {
    id: id('agt'),
    siteId: siteId(),
    userId: text('user_id').notNull(),
    agent: text('agent').notNull(),
    reviewId: text('review_id'),
    hash: text('hash').notNull(),
    scopes: text('scopes').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    kind: text('kind').notNull().default('event'),
    memberId: text('member_id'),
    issuedBy: text('issued_by'),
    issuerMemberId: text('issuer_member_id'),
    intent: text('intent'),
    limits: text('limits'),
    changesetId: text('changeset_id'),
    generation: integer('generation'),
    changesetHash: text('changeset_hash'),
    snapshot: text('snapshot'),
    ...timestamps(),
  },
  (t) => [
    unique('agent_grants_id_site').on(t.id, t.siteId),
    index('agent_grants_issuer').on(t.siteId, t.issuedBy),
    check(
      'agent_grants_kind',
      sql`${t.kind} IN ('event', 'delegation', 'changeset_review') AND (${t.kind} = 'event' OR (${t.memberId} IS NOT NULL AND ${t.issuedBy} IS NOT NULL AND ${t.issuerMemberId} IS NOT NULL AND ${t.limits} IS NOT NULL AND json_valid(${t.limits}))) AND (${t.kind} = 'changeset_review') = (${t.changesetId} IS NOT NULL AND ${t.reviewId} IS NOT NULL AND ${t.generation} IS NOT NULL AND ${t.changesetHash} IS NOT NULL)`,
    ),
    unique('agent_grants_hash').on(t.hash),
    index('agent_grants_expiry').on(t.expiresAt),
    foreignKey({ name: 'agent_grants_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({ name: 'agent_grants_user', columns: [t.userId], foreignColumns: [users.id] }),
    check('agent_grants_scopes', sql`json_valid(${t.scopes}) AND json_type(${t.scopes}) = 'array'`),
  ],
)

export const presence = sqliteTable(
  'presence',
  {
    id: id('prs'),
    siteId: siteId(),
    entryId: text('entry_id').notNull(),
    userId: text('user_id').notNull(),
    seenAt: text('seen_at').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('presence_id_site').on(t.id, t.siteId),
    unique('presence_editor').on(t.siteId, t.entryId, t.userId),
    index('presence_user').on(t.userId),
    foreignKey({ name: 'presence_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const previewGrants = sqliteTable(
  'preview_grants',
  {
    id: id('pvg'),
    siteId: siteId(),
    changesetId: text('changeset_id'),
    entryId: text('entry_id'),
    generation: integer('generation').notNull(),
    origin: text('origin').notNull(),
    hash: text('hash').notNull(),
    expiresAt: text('expires_at').notNull(),
    redeemedAt: text('redeemed_at'),
    createdBy: text('created_by').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('preview_grants_id_site').on(t.id, t.siteId),
    unique('preview_grants_hash').on(t.hash),
    index('preview_grants_expiry').on(t.expiresAt),
    foreignKey({ name: 'preview_grants_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({ name: 'preview_grants_user', columns: [t.createdBy], foreignColumns: [users.id] }),
    check('preview_grants_target', sql`(${t.changesetId} is null) <> (${t.entryId} is null)`),
  ],
)
