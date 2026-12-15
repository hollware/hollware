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

export const revisionAssets = sqliteTable(
  'revision_assets',
  {
    id: id('ras'),
    siteId: siteId(),
    revisionId: text('revision_id').notNull(),
    assetId: text('asset_id').notNull(),
    source: text('source').notNull(),
    jsonPath: text('json_path').notNull(),
    node: integer('node'),
    kind: text('kind').notNull(),
    alt: text('alt'),
    ...timestamps(),
  },
  (t) => [
    unique('revision_assets_id_site').on(t.id, t.siteId),
    index('revision_assets_asset').on(t.siteId, t.assetId, t.revisionId),
    index('revision_assets_revision').on(t.siteId, t.revisionId),
    foreignKey({ name: 'revision_assets_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({
      name: 'revision_assets_revision',
      columns: [t.revisionId, t.siteId],
      foreignColumns: [revisions.id, revisions.siteId],
    }),
    check('revision_assets_source', sql`${t.source} IN ('frontmatter', 'body')`),
    check('revision_assets_kind', sql`${t.kind} IN ('image', 'link', 'field')`),
    check('revision_assets_node', sql`(${t.source} = 'body') = (${t.node} IS NOT NULL)`),
  ],
)
