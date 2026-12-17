export async function migrateSite(storage: DurableObjectStorage): Promise<void> {
  const { SITE_BASELINE, SITE_BASELINE_VERSION, SITE_MIGRATIONS } = await import('./migrations.ts')
  storage.transactionSync(() => {
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS site_schema (version integer PRIMARY KEY NOT NULL)',
    )
    const { version } = storage.sql
      .exec<{ version: number }>('SELECT coalesce(max(version), 0) AS version FROM site_schema')
      .one()
    if (version === 0) {
      for (const statement of SITE_BASELINE) storage.sql.exec(statement)
      storage.sql.exec('INSERT INTO site_schema (version) VALUES (?)', SITE_BASELINE_VERSION)
    } else if (version < SITE_BASELINE_VERSION) {
      throw new Error(
        `The store of this site is at version ${version} of its schema, older than ${SITE_BASELINE_VERSION}: upgrade to Hollware 2.2.2, read or write the site once, then upgrade to this version.`,
      )
    }
    const from = Math.max(version, SITE_BASELINE_VERSION)
    SITE_MIGRATIONS.slice(from - SITE_BASELINE_VERSION).forEach((statements, index) => {
      for (const statement of statements) storage.sql.exec(statement)
      storage.sql.exec('INSERT INTO site_schema (version) VALUES (?)', from + index + 1)
    })
  })
}
