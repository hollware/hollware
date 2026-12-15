import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core'
import { id, siteId, timestamps } from './columns.ts'
import { sites } from './site-schema.ts'

export const grants = sqliteTable(
  'grants',
  {
    id: id('agt'),
    siteId: siteId(),
    kind: text('kind').notNull(),
    agentUserId: text('agent_user_id').notNull(),
    agent: text('agent').notNull(),
    issuedBy: text('issued_by'),
    intent: text('intent'),
    scopes: text('scopes').notNull(),
    collections: text('collections'),
    paths: text('paths'),
    expiresAt: text('expires_at').notNull(),
    maxOperations: integer('max_operations'),
    maxRevisions: integer('max_revisions'),
    maxBytes: integer('max_bytes'),
    usedOperations: integer('used_operations').notNull().default(0),
    usedRevisions: integer('used_revisions').notNull().default(0),
    usedBytes: integer('used_bytes').notNull().default(0),
    revokedAt: text('revoked_at'),
    checkedAt: text('checked_at'),
    changesetId: text('changeset_id'),
    reviewId: text('review_id'),
    generation: integer('generation'),
    changesetHash: text('changeset_hash'),
    ...timestamps(),
  },
  (t) => [
    unique('grants_id_site').on(t.id, t.siteId),
    index('grants_active').on(t.siteId, t.kind, t.expiresAt),
    foreignKey({ name: 'grants_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    check(
      'grants_kind',
      sql`${t.kind} IN ('event', 'delegation', 'changeset_review') AND (${t.kind} = 'changeset_review') = (${t.changesetId} IS NOT NULL AND ${t.reviewId} IS NOT NULL AND ${t.generation} IS NOT NULL AND ${t.changesetHash} IS NOT NULL)`,
    ),
    check(
      'grants_json',
      sql`json_valid(${t.scopes}) AND (${t.collections} IS NULL OR json_valid(${t.collections})) AND (${t.paths} IS NULL OR json_valid(${t.paths}))`,
    ),
    check(
      'grants_used',
      sql`${t.usedOperations} >= 0 AND ${t.usedRevisions} >= 0 AND ${t.usedBytes} >= 0`,
    ),
  ],
)
