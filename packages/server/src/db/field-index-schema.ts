import { foreignKey, index, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { id, siteId, timestamps } from './columns.ts'
import { entries, sites } from './site-schema.ts'

export const indexedFields = sqliteTable(
  'indexed_fields',
  {
    id: id('ixf'),
    siteId: siteId(),
    collection: text('collection').notNull(),
    field: text('field').notNull(),
    filledTo: text('filled_to'),
    readyAt: text('ready_at'),
    ...timestamps(),
  },
  (t) => [
    unique('indexed_fields_id_site').on(t.id, t.siteId),
    unique('indexed_fields_field').on(t.siteId, t.collection, t.field),
    foreignKey({ name: 'indexed_fields_site', columns: [t.siteId], foreignColumns: [sites.id] }),
  ],
)

export const fieldIndex = sqliteTable(
  'field_index',
  {
    id: id('fvl'),
    siteId: siteId(),
    collection: text('collection').notNull(),
    locale: text('locale').notNull(),
    entryId: text('entry_id').notNull(),
    field: text('field').notNull(),
    valueText: text('value_text'),
    valueNumber: real('value_number'),
    ...timestamps(),
  },
  (t) => [
    unique('field_index_id_site').on(t.id, t.siteId),
    index('field_index_text').on(t.siteId, t.collection, t.field, t.valueText, t.entryId),
    index('field_index_number').on(t.siteId, t.collection, t.field, t.valueNumber, t.entryId),
    index('field_index_entry').on(t.siteId, t.entryId, t.field),
    foreignKey({ name: 'field_index_site', columns: [t.siteId], foreignColumns: [sites.id] }),
    foreignKey({
      name: 'field_index_entry_site',
      columns: [t.entryId, t.siteId],
      foreignColumns: [entries.id, entries.siteId],
    }),
  ],
)
