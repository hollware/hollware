import { foreignKey, index, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { siteId, timestamps } from './columns.ts'
import { sites } from './site-schema.ts'

export const publishedLinks = sqliteTable(
  'published_links',
  {
    id: text('id').primaryKey(),
    siteId: siteId(),
    entryId: text('entry_id').notNull(),
    revisionId: text('revision_id').notNull(),
    routes: text('routes').notNull(),
    target: text('target'),
    href: text('href'),
    ...timestamps(),
  },
  (t) => [
    unique('published_links_id_site').on(t.id, t.siteId),
    index('published_links_target').on(t.siteId, t.target),
    index('published_links_entry').on(t.siteId, t.entryId, t.revisionId, t.routes),
    foreignKey({ name: 'published_links_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)
