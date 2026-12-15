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

export const contentVersionJobs = sqliteTable(
  'content_version_jobs',
  {
    id: id('cvj'),
    siteId: siteId(),
    operationId: text('operation_id'),
    source: text('source'),
    target: text('target').notNull(),
    mode: text('mode').notNull(),
    phase: text('phase').notNull(),
    cursor: text('cursor'),
    copied: integer('copied').notNull().default(0),
    total: integer('total'),
    failure: text('failure'),
    state: text('state').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('content_version_jobs_id_site').on(t.id, t.siteId),
    uniqueIndex('content_version_jobs_running')
      .on(t.siteId, t.target)
      .where(sql`${t.state} = 'running'`),
    index('content_version_jobs_due').on(t.siteId, t.state, t.updatedAt),
    foreignKey({
      name: 'content_version_jobs_site',
      columns: [t.siteId],
      foreignColumns: [sites.id],
    }),
    check('content_version_jobs_mode', sql`${t.mode} IN ('empty', 'published', 'drafts')`),
    check(
      'content_version_jobs_phase',
      sql`${t.phase} IN ('ids', 'entries', 'redirects', 'links', 'finish')`,
    ),
    check('content_version_jobs_state', sql`${t.state} IN ('running', 'done', 'failed')`),
    check('content_version_jobs_failed', sql`(${t.state} = 'failed') = (${t.failure} IS NOT NULL)`),
    check('content_version_jobs_copied', sql`${t.copied} >= 0`),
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
