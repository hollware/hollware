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
import { changesets, sites } from './site-schema.ts'

export const pageRelations = sqliteTable(
  'page_relations',
  {
    id: id('prl'),
    siteId: siteId(),
    kind: text('kind').notNull(),
    pageKey: text('page_key').notNull(),
    other: text('other').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('page_relations_id_site').on(t.id, t.siteId),
    unique('page_relations_pair').on(t.siteId, t.pageKey, t.kind, t.other),
    index('page_relations_other').on(t.siteId, t.other),
    foreignKey({ name: 'page_relations_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    check('page_relations_kind', sql`${t.kind} IN ('splitFrom', 'mergedInto')`),
  ],
)

export const jobs = sqliteTable(
  'jobs',
  {
    id: id('cvj'),
    siteId: siteId(),
    kind: text('kind').notNull(),
    operationId: text('operation_id'),
    source: text('source'),
    target: text('target').notNull(),
    mode: text('mode').notNull(),
    phase: text('phase').notNull(),
    cursor: text('cursor'),
    done: integer('done').notNull().default(0),
    total: integer('total'),
    attempts: integer('attempts').notNull().default(0),
    nextRunAt: text('next_run_at'),
    lastError: text('last_error'),
    cancelRequestedAt: text('cancel_requested_at'),
    failure: text('failure'),
    state: text('state').notNull(),
    ...timestamps(),
    mirrorVersion: integer('mirror_version'),
    mirrorChange: text('mirror_change'),
    mirrorAttempts: integer('mirror_attempts').notNull().default(0),
    mirrorNextAt: text('mirror_next_at'),
    mirrorError: text('mirror_error'),
    mirrorAt: text('mirror_at'),
    mirrorBefore: text('mirror_before'),
    mirrorAfter: text('mirror_after'),
    mirrorDeletedAt: text('mirror_deleted_at'),
  },
  (t) => [
    unique('jobs_id_site').on(t.id, t.siteId),
    index('jobs_mirror')
      .on(t.siteId, t.mirrorNextAt)
      .where(sql`${t.mirrorNextAt} IS NOT NULL`),
    uniqueIndex('jobs_running')
      .on(t.siteId, t.kind, t.target)
      .where(sql`${t.state} = 'running'`),
    index('jobs_due').on(t.siteId, t.state, t.updatedAt),
    index('jobs_operation').on(t.siteId, t.operationId),
    foreignKey({
      name: 'jobs_site',
      columns: [t.siteId],
      foreignColumns: [sites.id],
    }),
    check('jobs_kind', sql`${t.kind} IN ('content_version_copy')`),
    check('jobs_mode', sql`${t.mode} IN ('empty', 'published', 'drafts')`),
    check('jobs_phase', sql`${t.phase} IN ('ids', 'entries', 'redirects', 'links', 'finish')`),
    check('jobs_state', sql`${t.state} IN ('running', 'done', 'failed', 'cancelled')`),
    check('jobs_failed', sql`(${t.state} = 'failed') = (${t.failure} IS NOT NULL)`),
    check('jobs_counts', sql`${t.done} >= 0 AND ${t.attempts} >= 0`),
  ],
)

export const changesetVersions = sqliteTable(
  'changeset_versions',
  {
    id: id('csv'),
    siteId: siteId(),
    changesetId: text('changeset_id').notNull(),
    path: text('path').notNull(),
    value: text('value'),
    base: text('base'),
    revision: integer('revision').notNull().default(1),
    ceiling: integer('ceiling').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    unique('changeset_versions_id_site').on(t.id, t.siteId),
    unique('changeset_versions_path').on(t.siteId, t.changesetId, t.path),
    foreignKey({
      name: 'changeset_versions_site',
      columns: [t.siteId],
      foreignColumns: [sites.id],
    }),
    foreignKey({
      name: 'changeset_versions_changeset',
      columns: [t.changesetId, t.siteId],
      foreignColumns: [changesets.id, changesets.siteId],
    }),
    check(
      'changeset_versions_json',
      sql`json_valid(${t.path}) AND (${t.value} IS NULL OR json_valid(${t.value}))`,
    ),
  ],
)

export const definitionChanges = sqliteTable(
  'definition_changes',
  {
    id: id('dch'),
    siteId: siteId(),
    seq: integer('seq').notNull(),
    path: text('path').notNull(),
    before: text('before'),
    after: text('after'),
    ...timestamps(),
  },
  (t) => [
    unique('definition_changes_id_site').on(t.id, t.siteId),
    index('definition_changes_seq').on(t.siteId, t.seq),
    index('definition_changes_path').on(t.siteId, t.path, t.seq),
    foreignKey({
      name: 'definition_changes_site',
      columns: [t.siteId],
      foreignColumns: [sites.id],
    }),
    check(
      'definition_changes_json',
      sql`json_valid(${t.path}) AND (${t.before} IS NULL OR json_valid(${t.before})) AND (${t.after} IS NULL OR json_valid(${t.after}))`,
    ),
  ],
)
