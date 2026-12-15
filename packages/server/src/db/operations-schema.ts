import { sql } from 'drizzle-orm'
import {
  check,
  foreignKey,
  index,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import { id, siteId, timestamps } from './columns.ts'
import { sites } from './site-schema.ts'

export const operations = sqliteTable(
  'operations',
  {
    id: id('opn'),
    siteId: siteId(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    argsHash: text('args_hash').notNull(),
    state: text('state').notNull(),
    outcome: text('outcome'),
    result: text('result'),
    actorKind: text('actor_kind').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorTokenId: text('actor_token_id'),
    actorMeta: text('actor_meta'),
    ...timestamps(),
    run: text('run'),
    parentOperationId: text('parent_operation_id'),
    onBehalfOf: text('on_behalf_of'),
    agentId: text('agent_id'),
    claims: text('claims'),
    resultHash: text('result_hash'),
    grantId: text('grant_id'),
    retiredAt: text('retired_at'),
  },
  (t) => [
    unique('operations_id_site').on(t.id, t.siteId),
    uniqueIndex('operations_key')
      .on(t.siteId, t.key)
      .where(sql`${t.retiredAt} IS NULL`),
    index('operations_created').on(t.siteId, t.createdAt),
    index('operations_run').on(t.siteId, t.run, t.id),
    index('operations_grant').on(t.siteId, t.grantId),
    foreignKey({ name: 'operations_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    check('operations_state', sql`${t.state} IN ('running', 'succeeded', 'refused', 'failed')`),
    check(
      'operations_settled',
      sql`(${t.state} = 'running') = (${t.result} IS NULL) AND (${t.result} IS NULL) = (${t.outcome} IS NULL)`,
    ),
    check('operations_actor_kind', sql`${t.actorKind} IN ('token', 'user', 'oauth_client')`),
    check(
      'operations_json',
      sql`(${t.result} IS NULL OR json_valid(${t.result})) AND (${t.actorMeta} IS NULL OR json_valid(${t.actorMeta}))`,
    ),
  ],
)
