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
import { revisions, sites } from './site-schema.ts'

export const revisionBlocks = sqliteTable(
  'revision_blocks',
  {
    id: id('rbk'),
    siteId: siteId(),
    revisionId: text('revision_id').notNull(),
    position: integer('position').notNull(),
    blockId: text('block_id').notNull(),
    name: text('name').notNull(),
    parentBlockId: text('parent_block_id'),
    slot: text('slot'),
    hash: text('hash').notNull(),
    line: integer('line'),
    path: text('path').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('revision_blocks_id_site').on(t.id, t.siteId),
    unique('revision_blocks_position').on(t.revisionId, t.position),
    unique('revision_blocks_block').on(t.revisionId, t.blockId, t.siteId),
    index('revision_blocks_name').on(t.siteId, t.name),
    check(
      'revision_blocks_shape',
      sql`${t.position} >= 0 AND ${t.blockId} GLOB 'blk_[0-9a-f]*' AND length(${t.blockId}) = 20 AND (${t.parentBlockId} IS NULL) = (${t.slot} IS NULL) AND (${t.parentBlockId} IS NULL OR ${t.parentBlockId} <> ${t.blockId}) AND json_valid(${t.path}) AND json_type(${t.path}) = 'array'`,
    ),
    foreignKey({ name: 'revision_blocks_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({
      name: 'revision_blocks_revision',
      columns: [t.revisionId, t.siteId],
      foreignColumns: [revisions.id, revisions.siteId],
    }),
    foreignKey({
      name: 'revision_blocks_parent',
      columns: [t.revisionId, t.parentBlockId, t.siteId],
      foreignColumns: [t.revisionId, t.blockId, t.siteId],
    }),
  ],
)
