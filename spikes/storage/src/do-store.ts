import { DurableObject } from 'cloudflare:workers'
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

export class SiteStore extends DurableObject<Env> {
  private readonly sql: SqlStorage

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    for (const statement of SCHEMA) this.sql.exec(statement)
  }

  async colo(): Promise<string> {
    const trace = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text()
    return /colo=(\w+)/.exec(trace)?.[1] ?? 'unknown'
  }

  ensureSite(site: string): void {
    this.sql.exec(
      `INSERT OR IGNORE INTO channel (site_id, release_id, seq) VALUES (?, NULL, 0)`,
      site,
    )
  }

  async writeDraft(
    site: string,
    changeset: string,
    path: string,
    body: string | null,
  ): Promise<number> {
    const hash = body === null ? null : await sha256(body)
    return this.ctx.storage.transactionSync(() => {
      const state = this.sql
        .exec<{ state: string }>(
          `SELECT state FROM changesets WHERE site_id = ? AND id = ?`,
          site,
          changeset,
        )
        .toArray()[0]?.state
      if (state === 'active') throw new Error(`the changeset ${changeset} is already active`)
      if (hash !== null && body !== null) {
        this.sql.exec(`INSERT OR IGNORE INTO blobs (hash, body) VALUES (?, ?)`, hash, body)
      }
      this.sql.exec(
        `INSERT INTO changesets (site_id, id, state, generation) VALUES (?, ?, 'open', 1)
         ON CONFLICT (site_id, id) DO UPDATE SET state = 'open', generation = generation + 1`,
        site,
        changeset,
      )
      this.sql.exec(
        `INSERT OR REPLACE INTO changeset_items (site_id, changeset_id, path, blob_hash) VALUES (?, ?, ?, ?)`,
        site,
        changeset,
        path,
        hash,
      )
      return this.sql
        .exec<{ generation: number }>(
          `SELECT generation FROM changesets WHERE site_id = ? AND id = ?`,
          site,
          changeset,
        )
        .one().generation
    })
  }

  async seal(site: string, changeset: string): Promise<Sealed> {
    const head = this.sql
      .exec<{ generation: number }>(
        `SELECT generation FROM changesets WHERE site_id = ? AND id = ? AND state = 'open'`,
        site,
        changeset,
      )
      .toArray()[0]
    if (head === undefined) throw new Error(`the changeset ${changeset} is not open`)
    const items = this.sql
      .exec<{ path: string; blob_hash: string | null }>(
        `SELECT path, blob_hash FROM changeset_items WHERE site_id = ? AND changeset_id = ? ORDER BY path`,
        site,
        changeset,
      )
      .toArray()
    const root = await sha256(rootText(items))
    this.ctx.storage.transactionSync(() => {
      const still = this.sql
        .exec(
          `SELECT 1 FROM changesets WHERE site_id = ? AND id = ? AND state = 'open' AND generation = ?`,
          site,
          changeset,
          head.generation,
        )
        .toArray()
      if (still.length === 0) throw new Error(`the changeset ${changeset} moved while sealing`)
      this.sql.exec(
        `INSERT INTO generations (site_id, changeset_id, seq, root) VALUES (?, ?, ?, ?)`,
        site,
        changeset,
        head.generation,
        root,
      )
      this.sql.exec(
        `UPDATE changesets SET state = 'sealed' WHERE site_id = ? AND id = ?`,
        site,
        changeset,
      )
    })
    return { generation: head.generation, root }
  }

  activate(site: string, changeset: string, generation: number, expected: Pointer): Activation {
    const releaseId = crypto.randomUUID()
    const seq = expected.seq + 1
    return this.ctx.storage.transactionSync((): Activation => {
      const current = this.sql
        .exec(
          `SELECT 1 FROM channel WHERE site_id = ? AND release_id IS ? AND seq = ?`,
          site,
          expected.releaseId,
          expected.seq,
        )
        .toArray()
      const sealed = this.sql
        .exec(
          `SELECT 1 FROM changesets WHERE site_id = ? AND id = ? AND state = 'sealed' AND generation = ?`,
          site,
          changeset,
          generation,
        )
        .toArray()
      if (current.length === 0 || sealed.length === 0) return { ok: false }
      this.sql.exec(
        `INSERT INTO releases (site_id, id, seq, base_id, changeset_id, root)
         SELECT ?, ?, ?, ?, ?, root FROM generations WHERE site_id = ? AND changeset_id = ? AND seq = ?`,
        site,
        releaseId,
        seq,
        expected.releaseId,
        changeset,
        site,
        changeset,
        generation,
      )
      this.sql.exec(
        `INSERT INTO release_changes (site_id, release_id, path, blob_hash)
         SELECT site_id, ?, path, blob_hash FROM changeset_items WHERE site_id = ? AND changeset_id = ?`,
        releaseId,
        site,
        changeset,
      )
      this.sql.exec(
        `DELETE FROM published WHERE site_id = ? AND path IN (SELECT path FROM changeset_items WHERE site_id = ? AND changeset_id = ? AND blob_hash IS NULL)`,
        site,
        site,
        changeset,
      )
      this.sql.exec(
        `INSERT OR REPLACE INTO published (site_id, path, blob_hash, release_id)
         SELECT site_id, path, blob_hash, ? FROM changeset_items WHERE site_id = ? AND changeset_id = ? AND blob_hash IS NOT NULL`,
        releaseId,
        site,
        changeset,
      )
      this.sql.exec(
        `UPDATE channel SET release_id = ?, seq = ? WHERE site_id = ?`,
        releaseId,
        seq,
        site,
      )
      this.sql.exec(
        `UPDATE changesets SET state = 'active' WHERE site_id = ? AND id = ?`,
        site,
        changeset,
      )
      this.sql.exec(
        `INSERT INTO outbox (site_id, seq, release_id) VALUES (?, ?, ?)`,
        site,
        seq,
        releaseId,
      )
      return { ok: true, releaseId, seq }
    })
  }

  readPublished(site: string, path: string): string | null {
    const row = this.sql
      .exec<{ body: string }>(
        `SELECT blobs.body FROM published JOIN blobs ON blobs.hash = published.blob_hash WHERE published.site_id = ? AND published.path = ?`,
        site,
        path,
      )
      .toArray()[0]
    return row?.body ?? null
  }

  pointer(site: string): Pointer {
    const row = this.sql
      .exec<{ release_id: string | null; seq: number }>(
        `SELECT release_id, seq FROM channel WHERE site_id = ?`,
        site,
      )
      .toArray()[0]
    if (row === undefined) throw new Error(`the site ${site} has no channel`)
    return { releaseId: row.release_id, seq: row.seq }
  }

  events(site: string): number {
    return this.sql
      .exec<{ n: number }>(`SELECT count(*) AS n FROM outbox WHERE site_id = ?`, site)
      .one().n
  }

  async seed(site: string, from: number, count: number): Promise<void> {
    const rows = await Promise.all(
      Array.from({ length: count }, async (_, offset) => {
        const body = bodyOf(from + offset)
        return { path: pathOf(from + offset), body, hash: await sha256(body) }
      }),
    )
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `UPDATE channel SET release_id = ? WHERE site_id = ? AND seq = 0`,
        SEED_RELEASE,
        site,
      )
      for (const part of chunks(rows, 25)) {
        this.sql.exec(
          `INSERT OR IGNORE INTO blobs (hash, body) VALUES ${part.map(() => '(?, ?)').join(', ')}`,
          ...part.flatMap((row) => [row.hash, row.body]),
        )
        this.sql.exec(
          `INSERT OR REPLACE INTO published (site_id, path, blob_hash, release_id) VALUES ${part.map(() => '(?, ?, ?, ?)').join(', ')}`,
          ...part.flatMap((row) => [site, row.path, row.hash, SEED_RELEASE]),
        )
      }
    })
  }

  size(): number {
    return this.sql.databaseSize
  }
}

export class DurableObjectStore implements ReleaseStore {
  private readonly namespace: DurableObjectNamespace<SiteStore>

  constructor(namespace: DurableObjectNamespace<SiteStore>) {
    this.namespace = namespace
  }

  private stub(site: string): DurableObjectStub<SiteStore> {
    return this.namespace.get(this.namespace.idFromName(site), { locationHint: 'enam' })
  }

  async ensureSite(site: string): Promise<void> {
    await this.stub(site).ensureSite(site)
  }

  writeDraft(site: string, changeset: string, path: string, body: string | null): Promise<number> {
    return this.stub(site).writeDraft(site, changeset, path, body)
  }

  async seal(site: string, changeset: string): Promise<Sealed> {
    return this.stub(site).seal(site, changeset)
  }

  async activate(
    site: string,
    changeset: string,
    generation: number,
    expected: Pointer,
  ): Promise<Activation> {
    return this.stub(site).activate(site, changeset, generation, expected)
  }

  async readPublished(site: string, path: string): Promise<string | null> {
    return this.stub(site).readPublished(site, path)
  }

  async pointer(site: string): Promise<Pointer> {
    return this.stub(site).pointer(site)
  }

  async events(site: string): Promise<number> {
    return this.stub(site).events(site)
  }

  async seed(site: string, from: number, count: number): Promise<void> {
    await this.stub(site).seed(site, from, count)
  }

  async size(site: string): Promise<number> {
    return this.stub(site).size()
  }
}
