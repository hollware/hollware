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
import { changesets, sites } from './site-schema.ts'

export const changesetContributors = sqliteTable(
  'changeset_contributors',
  {
    id: id('ctb'),
    siteId: siteId(),
    changesetId: text('changeset_id').notNull(),
    operationId: text('operation_id'),
    operation: text('operation'),
    actorKind: text('actor_kind'),
    actorUserId: text('actor_user_id'),
    actorTokenId: text('actor_token_id'),
    grantId: text('grant_id'),
    onBehalfOf: text('on_behalf_of'),
    agent: text('agent'),
    ...timestamps(),
  },
  (t) => [
    unique('changeset_contributors_id_site').on(t.id, t.siteId),
    unique('changeset_contributors_operation').on(t.siteId, t.changesetId, t.operationId),
    foreignKey({
      name: 'changeset_contributors_site',
      columns: [t.siteId],
      foreignColumns: [sites.id],
    }),
    foreignKey({
      name: 'changeset_contributors_changeset',
      columns: [t.changesetId, t.siteId],
      foreignColumns: [changesets.id, changesets.siteId],
    }),
  ],
)

export const changesetEvidence = sqliteTable(
  'changeset_evidence',
  {
    id: id('evd'),
    siteId: siteId(),
    changesetId: text('changeset_id').notNull(),
    generation: integer('generation').notNull(),
    hash: text('hash').notNull(),
    activationSeq: integer('activation_seq').notNull(),
    definitionVersion: integer('definition_version').notNull(),
    digest: text('digest'),
    build: text('build').notNull(),
    check: text('check').notNull(),
    verdict: text('verdict').notNull(),
    findings: text('findings').notNull(),
    coverage: text('coverage').notNull(),
    complete: integer('complete', { mode: 'boolean' }).notNull(),
    tool: text('tool'),
    toolVersion: text('tool_version'),
    claims: text('claims'),
    operationId: text('operation_id').notNull(),
    producerKind: text('producer_kind').notNull(),
    producerUserId: text('producer_user_id').notNull(),
    producerTokenId: text('producer_token_id'),
    producerGrantId: text('producer_grant_id'),
    producerOnBehalfOf: text('producer_on_behalf_of'),
    producerAgent: text('producer_agent'),
    ...timestamps(),
  },
  (t) => [
    unique('changeset_evidence_id_site').on(t.id, t.siteId),
    index('changeset_evidence_changeset').on(t.siteId, t.changesetId, t.id),
    index('changeset_evidence_producer_grant').on(t.siteId, t.producerGrantId),
    foreignKey({
      name: 'changeset_evidence_site',
      columns: [t.siteId],
      foreignColumns: [sites.id],
    }),
    foreignKey({
      name: 'changeset_evidence_changeset',
      columns: [t.changesetId, t.siteId],
      foreignColumns: [changesets.id, changesets.siteId],
    }),
    check('changeset_evidence_verdict', sql`${t.verdict} IN ('pass', 'fail', 'warn', 'error')`),
    check('changeset_evidence_producer', sql`${t.producerKind} IN ('person', 'agent')`),
    check(
      'changeset_evidence_json',
      sql`json_valid(${t.build}) AND json_valid(${t.findings}) AND json_type(${t.findings}) = 'array' AND json_valid(${t.coverage}) AND json_type(${t.coverage}) = 'array' AND (${t.claims} IS NULL OR json_valid(${t.claims}))`,
    ),
  ],
)
