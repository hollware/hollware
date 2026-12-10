export async function migrateSite(storage: DurableObjectStorage): Promise<void> {
  const { SITE_MIGRATIONS } = await import('./migrations.ts')
  storage.transactionSync(() => {
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS site_schema (version integer PRIMARY KEY NOT NULL)',
    )
    const { version } = storage.sql
      .exec<{ version: number }>('SELECT coalesce(max(version), 0) AS version FROM site_schema')
      .one()
    SITE_MIGRATIONS.slice(version).forEach((statements, index) => {
      for (const statement of statements) storage.sql.exec(statement)
      storage.sql.exec('INSERT INTO site_schema (version) VALUES (?)', version + index + 1)
    })
  })
}
