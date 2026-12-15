import { sql } from 'drizzle-orm'
import { check, foreignKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { id, siteId, timestamps } from './columns.ts'
import { assets, sites } from './site-schema.ts'

export const assetAlts = sqliteTable(
  'asset_alts',
  {
    id: id('aal'),
    siteId: siteId(),
    assetId: text('asset_id').notNull(),
    locale: text('locale').notNull(),
    alt: text('alt').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('asset_alts_id_site').on(t.id, t.siteId),
    unique('asset_alts_locale').on(t.siteId, t.assetId, t.locale),
    foreignKey({ name: 'asset_alts_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({
      name: 'asset_alts_asset',
      columns: [t.assetId, t.siteId],
      foreignColumns: [assets.id, assets.siteId],
    }),
    check('asset_alts_alt', sql`length(${t.alt}) BETWEEN 1 AND 500`),
  ],
)
