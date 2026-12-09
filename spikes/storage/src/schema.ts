export const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, body TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS changesets (
    site_id TEXT NOT NULL,
    id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'sealed', 'active')),
    generation INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (site_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS changeset_items (
    site_id TEXT NOT NULL,
    changeset_id TEXT NOT NULL,
    path TEXT NOT NULL,
    blob_hash TEXT,
    PRIMARY KEY (site_id, changeset_id, path)
  )`,
  `CREATE TABLE IF NOT EXISTS generations (
    site_id TEXT NOT NULL,
    changeset_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    root TEXT NOT NULL,
    PRIMARY KEY (site_id, changeset_id, seq)
  )`,
  `CREATE TRIGGER IF NOT EXISTS generations_no_update BEFORE UPDATE ON generations
    BEGIN SELECT RAISE(ABORT, 'generations are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS generations_no_delete BEFORE DELETE ON generations
    BEGIN SELECT RAISE(ABORT, 'generations are append-only'); END`,
  `CREATE TABLE IF NOT EXISTS releases (
    site_id TEXT NOT NULL,
    id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    base_id TEXT,
    changeset_id TEXT NOT NULL,
    root TEXT NOT NULL,
    PRIMARY KEY (site_id, id)
  )`,
  `CREATE TRIGGER IF NOT EXISTS releases_no_update BEFORE UPDATE ON releases
    BEGIN SELECT RAISE(ABORT, 'releases are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS releases_no_delete BEFORE DELETE ON releases
    BEGIN SELECT RAISE(ABORT, 'releases are append-only'); END`,
  `CREATE TABLE IF NOT EXISTS release_changes (
    site_id TEXT NOT NULL,
    release_id TEXT NOT NULL,
    path TEXT NOT NULL,
    blob_hash TEXT,
    PRIMARY KEY (site_id, release_id, path)
  )`,
  `CREATE TABLE IF NOT EXISTS published (
    site_id TEXT NOT NULL,
    path TEXT NOT NULL,
    blob_hash TEXT NOT NULL,
    release_id TEXT NOT NULL,
    PRIMARY KEY (site_id, path)
  )`,
  `CREATE TABLE IF NOT EXISTS channel (
    site_id TEXT PRIMARY KEY,
    release_id TEXT,
    seq INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS outbox (
    site_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    release_id TEXT NOT NULL,
    PRIMARY KEY (site_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS cas_guard (fail INTEGER NOT NULL CHECK (fail = 0))`,
]
