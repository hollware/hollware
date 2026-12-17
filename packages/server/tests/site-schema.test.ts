import { expect, it } from 'vite-plus/test'

import { SITE_TABLES } from './support/site-only.ts'
import { describedSite, migratedSite, tableShapes } from './support/site-schema.ts'

it('builds in a site, with all its migrations, the tables, columns, indexes, keys and checks of src/db/site-tables.ts', async () => {
  expect(tableShapes(migratedSite())).toEqual(tableShapes(await describedSite()))
})

it('builds in a site no table but those of src/db/site-tables.ts and the index of search', () => {
  const tables = migratedSite()
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'entries_fts_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row['name']))

  expect(tables).toEqual([...SITE_TABLES].sort())
})
