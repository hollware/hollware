import { SCHEMA } from './schema.ts'
import {
  rootText,
  sha256,
  type Activation,
  type Pointer,
  type ReleaseStore,
  type Sealed,
  bodyOf,
  chunks,
  pathOf,
  SEED_RELEASE,
} from './store.ts'

function lostGuard(error: unknown): boolean {
  return error instanceof Error && /CHECK constraint failed/.test(error.message)
}

export class D1Store implements ReleaseStore {
  private readonly databaseOf: (site: string) => D1Database
  lastBatchMs = 0

  constructor(databaseOf: (site: string) => D1Database) {
    this.databaseOf = databaseOf
  }

  static async migrate(db: D1Database): Promise<void> {
    await db.batch(SCHEMA.map((statement) => db.prepare(statement)))
  }

  async ensureSite(site: string): Promise<void> {
    await this.databaseOf(site)
      .prepare(`INSERT OR IGNORE INTO channel (site_id, release_id, seq) VALUES (?, NULL, 0)`)
      .bind(site)
      .run()
  }

  async writeDraft(
    site: string,
    changeset: string,
    path: string,
    body: string | null,
  ): Promise<number> {
    const db = this.databaseOf(site)
    const hash = body === null ? null : await sha256(body)
    const statements = [
      db
        .prepare(
          `INSERT INTO cas_guard (fail) SELECT 1 WHERE EXISTS (SELECT 1 FROM changesets WHERE site_id = ? AND id = ? AND state = 'active')`,
        )
        .bind(site, changeset),
      db
        .prepare(
          `INSERT INTO changesets (site_id, id, state, generation) VALUES (?, ?, 'open', 1)
           ON CONFLICT (site_id, id) DO UPDATE SET state = 'open', generation = generation + 1`,
        )
        .bind(site, changeset),
      db
        .prepare(
          `INSERT OR REPLACE INTO changeset_items (site_id, changeset_id, path, blob_hash) VALUES (?, ?, ?, ?)`,
        )
        .bind(site, changeset, path, hash),
      db
        .prepare(`SELECT generation FROM changesets WHERE site_id = ? AND id = ?`)
        .bind(site, changeset),
    ]
    if (hash !== null && body !== null) {
      statements.unshift(
        db.prepare(`INSERT OR IGNORE INTO blobs (hash, body) VALUES (?, ?)`).bind(hash, body),
      )
    }
    const results = await db.batch<{ generation: number }>(statements)
    const generation = results.at(-1)?.results[0]?.generation
    if (generation === undefined) throw new Error('the changeset has no generation')
    return generation
  }

  async seal(site: string, changeset: string): Promise<Sealed> {
    const db = this.databaseOf(site)
    const [heads, items] = await db.batch<
      { generation: number } & { path: string; blob_hash: string | null }
    >([
      db
        .prepare(
          `SELECT generation FROM changesets WHERE site_id = ? AND id = ? AND state = 'open'`,
        )
        .bind(site, changeset),
      db
        .prepare(
          `SELECT path, blob_hash FROM changeset_items WHERE site_id = ? AND changeset_id = ? ORDER BY path`,
        )
        .bind(site, changeset),
    ])
    const head = heads?.results[0]
    if (head === undefined || items === undefined) {
      throw new Error(`the changeset ${changeset} is not open`)
    }
    const root = await sha256(rootText(items.results))
    await db.batch([
      db
        .prepare(
          `INSERT INTO cas_guard (fail) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM changesets WHERE site_id = ? AND id = ? AND state = 'open' AND generation = ?)`,
        )
        .bind(site, changeset, head.generation),
      db
        .prepare(`INSERT INTO generations (site_id, changeset_id, seq, root) VALUES (?, ?, ?, ?)`)
        .bind(site, changeset, head.generation, root),
      db
        .prepare(`UPDATE changesets SET state = 'sealed' WHERE site_id = ? AND id = ?`)
        .bind(site, changeset),
    ])
    return { generation: head.generation, root }
  }

  async activate(
    site: string,
    changeset: string,
    generation: number,
    expected: Pointer,
  ): Promise<Activation> {
    const db = this.databaseOf(site)
    const releaseId = crypto.randomUUID()
    const seq = expected.seq + 1
    try {
      const results = await db.batch([
        db
          .prepare(
            `INSERT INTO cas_guard (fail) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM channel WHERE site_id = ? AND release_id IS ? AND seq = ?)`,
          )
          .bind(site, expected.releaseId, expected.seq),
        db
          .prepare(
            `INSERT INTO cas_guard (fail) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM changesets WHERE site_id = ? AND id = ? AND state = 'sealed' AND generation = ?)`,
          )
          .bind(site, changeset, generation),
        db
          .prepare(
            `INSERT INTO releases (site_id, id, seq, base_id, changeset_id, root)
             SELECT ?, ?, ?, ?, ?, root FROM generations WHERE site_id = ? AND changeset_id = ? AND seq = ?`,
          )
          .bind(site, releaseId, seq, expected.releaseId, changeset, site, changeset, generation),
        db
          .prepare(
            `INSERT INTO release_changes (site_id, release_id, path, blob_hash)
             SELECT site_id, ?, path, blob_hash FROM changeset_items WHERE site_id = ? AND changeset_id = ?`,
          )
          .bind(releaseId, site, changeset),
        db
          .prepare(
            `DELETE FROM published WHERE site_id = ? AND path IN (SELECT path FROM changeset_items WHERE site_id = ? AND changeset_id = ? AND blob_hash IS NULL)`,
          )
          .bind(site, site, changeset),
        db
          .prepare(
            `INSERT OR REPLACE INTO published (site_id, path, blob_hash, release_id)
             SELECT site_id, path, blob_hash, ? FROM changeset_items WHERE site_id = ? AND changeset_id = ? AND blob_hash IS NOT NULL`,
          )
          .bind(releaseId, site, changeset),
        db
          .prepare(`UPDATE channel SET release_id = ?, seq = ? WHERE site_id = ?`)
          .bind(releaseId, seq, site),
        db
          .prepare(`UPDATE changesets SET state = 'active' WHERE site_id = ? AND id = ?`)
          .bind(site, changeset),
        db
          .prepare(`INSERT INTO outbox (site_id, seq, release_id) VALUES (?, ?, ?)`)
          .bind(site, seq, releaseId),
      ])
      this.lastBatchMs = results.reduce(
        (sum, result) => sum + (result.meta.timings?.sql_duration_ms ?? 0),
        0,
      )
    } catch (error) {
      if (lostGuard(error)) return { ok: false }
      throw error
    }
    return { ok: true, releaseId, seq }
  }

  async readPublished(site: string, path: string): Promise<string | null> {
    const row = await this.databaseOf(site)
      .prepare(
        `SELECT blobs.body FROM published JOIN blobs ON blobs.hash = published.blob_hash WHERE published.site_id = ? AND published.path = ?`,
      )
      .bind(site, path)
      .first<{ body: string }>()
    return row?.body ?? null
  }

  async pointer(site: string): Promise<Pointer> {
    const row = await this.databaseOf(site)
      .prepare(`SELECT release_id, seq FROM channel WHERE site_id = ?`)
      .bind(site)
      .first<{ release_id: string | null; seq: number }>()
    if (row === null) throw new Error(`the site ${site} has no channel`)
    return { releaseId: row.release_id, seq: row.seq }
  }

  async events(site: string): Promise<number> {
    const row = await this.databaseOf(site)
      .prepare(`SELECT count(*) AS n FROM outbox WHERE site_id = ?`)
      .bind(site)
      .first<{ n: number }>()
    return row?.n ?? 0
  }

  async seed(site: string, from: number, count: number): Promise<void> {
    const db = this.databaseOf(site)
    const rows = await Promise.all(
      Array.from({ length: count }, async (_, offset) => {
        const body = bodyOf(from + offset)
        return { path: pathOf(from + offset), body, hash: await sha256(body) }
      }),
    )
    const statements: D1PreparedStatement[] = [
      db
        .prepare(`UPDATE channel SET release_id = ? WHERE site_id = ? AND seq = 0`)
        .bind(SEED_RELEASE, site),
    ]
    for (const part of chunks(rows, 25)) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO blobs (hash, body) VALUES ${part.map(() => '(?, ?)').join(', ')}`,
          )
          .bind(...part.flatMap((row) => [row.hash, row.body])),
        db
          .prepare(
            `INSERT OR REPLACE INTO published (site_id, path, blob_hash, release_id) VALUES ${part.map(() => '(?, ?, ?, ?)').join(', ')}`,
          )
          .bind(...part.flatMap((row) => [site, row.path, row.hash, SEED_RELEASE])),
      )
    }
    await db.batch(statements)
  }

  async size(site: string): Promise<number> {
    const result = await this.databaseOf(site).prepare(`SELECT 1`).run()
    return result.meta.size_after
  }
}
