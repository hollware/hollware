import { and, asc, eq, sql, type SQL } from 'drizzle-orm'

import type { BlockUse, StoredBlock } from '../ports.ts'
import { revisionBlocks } from './blocks-schema.ts'
import type { Db } from './d1.ts'

function pathOf(text: string): number[] {
  const parsed: unknown = JSON.parse(text)
  return Array.isArray(parsed) ? parsed.map(Number) : []
}

export async function blocksOf(
  db: Db,
  site: string,
  revisionId: string,
): Promise<readonly StoredBlock[]> {
  const rows = await db
    .select({
      id: revisionBlocks.blockId,
      name: revisionBlocks.name,
      parent: revisionBlocks.parentBlockId,
      slot: revisionBlocks.slot,
      hash: revisionBlocks.hash,
      line: revisionBlocks.line,
      path: revisionBlocks.path,
    })
    .from(revisionBlocks)
    .where(and(eq(revisionBlocks.siteId, site), eq(revisionBlocks.revisionId, revisionId)))
    .orderBy(asc(revisionBlocks.position))
  return rows.map((row) => ({ ...row, path: pathOf(row.path) }))
}

export async function blockUses(
  db: Db,
  site: string,
  query: {
    readonly names: readonly string[]
    readonly limit: number
    readonly changeset: string
    readonly entries?: readonly string[]
  },
): Promise<readonly BlockUse[]> {
  if (query.names.length === 0 || query.entries?.length === 0) return []
  const only =
    query.entries === undefined
      ? sql``
      : sql`and e.id in (${sql.join(
          query.entries.map((entry) => sql`${entry}`),
          sql`, `,
        )})`
  const names = sql.join(
    query.names.map((name) => sql`${name}`),
    sql`, `,
  )
  const holds = (revision: SQL) =>
    sql`exists (select 1 from revision_blocks as k where k.site_id = e.site_id and k.revision_id = ${revision} and k.name in (${names}))`
  const rows = await db.all<{
    entryId: string
    collection: string
    revisionId: string | null
    draft: number
    pending: string
  }>(sql`
    select e.id as "entryId", e.collection as "collection",
      case when e.published_rev is not null and ${holds(sql`e.published_rev`)}
        then e.published_rev end as "revisionId",
      (e.published_rev is null or e.head_rev <> e.published_rev) as "draft",
      (select json_group_array(i.changeset_id) from changeset_items as i
        join changesets as c on c.id = i.changeset_id and c.site_id = i.site_id
        where i.site_id = e.site_id and i.entry_id = e.id and c.status = 'open'
          and i.changeset_id <> ${query.changeset}) as "pending"
    from entries as e
    where e.site_id = ${site} and e.deleted_at is null and e.changeset_id is null ${only}
      and not exists (select 1 from changeset_items as m where m.site_id = e.site_id
        and m.changeset_id = ${query.changeset} and m.entry_id = e.id and m.revision_id is not null)
      and (${holds(sql`e.published_rev`)} or ${holds(sql`e.head_rev`)}
        or exists (select 1 from changeset_items as i join changesets as c
          on c.id = i.changeset_id and c.site_id = i.site_id
          where i.site_id = e.site_id and i.entry_id = e.id and c.status = 'open'
            and i.changeset_id <> ${query.changeset} and ${holds(sql`i.revision_id`)}))
    order by e.id
    limit ${query.limit}`)
  return rows.map((row) => ({
    entryId: row.entryId,
    collection: row.collection,
    revisionId: row.revisionId,
    draft: row.draft === 1,
    pending: (JSON.parse(row.pending) as unknown[]).map(String),
  }))
}
