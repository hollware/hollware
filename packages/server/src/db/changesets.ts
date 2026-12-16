import { newId } from '@hollware/core'
import { and, desc, eq, inArray, lt, notExists, or, sql, type SQL } from 'drizzle-orm'
import type { Actor, Clock, ContentStore, StoredChangeset } from '../ports.ts'
import type { Db } from './d1.ts'
import { underPaths } from './reads.ts'
import { activationJobs, changesetItems, changesets, entries, sites } from './site-schema.ts'
import { changesetVersions } from './versions-schema.ts'
import { actorColumns } from './statements.ts'

const COLUMNS = {
  id: changesets.id,
  title: changesets.title,
  status: changesets.status,
  createdBy: changesets.actorUserId,
  createdAt: changesets.createdAt,
  updatedAt: changesets.updatedAt,
  abandonedAt: changesets.abandonedAt,
  activatedAt: changesets.activatedAt,
  releaseId: changesets.releaseId,
  generation: changesets.generation,
}

const STATUSES = ['open', 'abandoned', 'activated'] as const

function stored(
  row: Omit<StoredChangeset, 'status'> & { readonly status: string },
): StoredChangeset {
  const status = STATUSES.find((known) => known === row.status)
  if (status === undefined) throw new Error(`a ChangeSet has the status ${row.status}`)
  return { ...row, status }
}

export async function createChangeset(
  db: Db,
  clock: Clock,
  site: string,
  write: { readonly title: string; readonly actor: Actor },
): Promise<StoredChangeset> {
  const now = clock.now().toISOString()
  const [row] = await db
    .insert(changesets)
    .values({
      id: newId('chs'),
      siteId: site,
      title: write.title,
      status: 'open',
      ...actorColumns(write.actor),
      abandonedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning(COLUMNS)
  if (row === undefined) throw new Error('the insert of a ChangeSet returned no row')
  return stored(row)
}

export async function findChangeset(
  db: Db,
  site: string,
  id: string,
): Promise<StoredChangeset | null> {
  const [row] = await db
    .select(COLUMNS)
    .from(changesets)
    .where(and(eq(changesets.siteId, site), eq(changesets.id, id)))
  return row === undefined ? null : stored(row)
}

type Covered = NonNullable<Parameters<ContentStore['listChangesets']>[1]['covered']>

const baseOf = (collection: SQL | typeof entries.collection) =>
  sql<string>`case when instr(${collection}, '@') > 0 then substr(${collection}, 1, instr(${collection}, '@') - 1) else ${collection} end`

function outsidePaths(paths: readonly string[] | null, path: SQL | typeof entries.slugPath) {
  if (paths === null) return sql`0`
  return sql`not coalesce(${underPaths(paths, path)}, 0)`
}

export function coveredBy(db: Db, covered: Covered): SQL | undefined {
  const outside = or(
    covered.collections === null
      ? undefined
      : sql`not ${inArray(baseOf(entries.collection), [...covered.collections])}`,
    outsidePaths(covered.paths, entries.slugPath),
    and(
      sql`${changesetItems.slugPath} is not null`,
      outsidePaths(covered.paths, sql`${changesetItems.slugPath}`),
    ),
    and(
      sql`${changesetItems.baseSlugPath} is not null`,
      outsidePaths(covered.paths, sql`${changesetItems.baseSlugPath}`),
    ),
    and(
      sql`${changesetItems.portRevisionId} is not null`,
      sql`not exists (select 1 from revisions pr join entries pe on pe.site_id = pr.site_id and pe.id = pr.entry_id where pr.site_id = ${changesetItems.siteId} and pr.id = ${changesetItems.portRevisionId} and not ${or(
        covered.collections === null
          ? sql`0`
          : sql`not ${inArray(baseOf(sql`pe.collection`), [...covered.collections])}`,
        outsidePaths(covered.paths, sql`pe.slug_path`),
      )})`,
    ),
  )
  return and(
    eq(changesets.actorUserId, covered.agent),
    notExists(
      db
        .select({ one: sql`1` })
        .from(changesetVersions)
        .where(
          and(
            eq(changesetVersions.siteId, changesets.siteId),
            eq(changesetVersions.changesetId, changesets.id),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(changesetItems)
        .innerJoin(
          entries,
          and(eq(entries.id, changesetItems.entryId), eq(entries.siteId, changesetItems.siteId)),
        )
        .where(
          and(
            eq(changesetItems.siteId, changesets.siteId),
            eq(changesetItems.changesetId, changesets.id),
            outside,
          ),
        ),
    ),
  )
}

export async function listChangesets(
  db: Db,
  site: string,
  query: {
    readonly status: StoredChangeset['status']
    readonly limit: number
    readonly cursor: { readonly createdAt: string; readonly id: string } | null
    readonly covered?: Covered
  },
): Promise<readonly StoredChangeset[]> {
  const rows = await db
    .select(COLUMNS)
    .from(changesets)
    .where(
      and(
        eq(changesets.siteId, site),
        eq(changesets.status, query.status),
        query.covered === undefined ? undefined : coveredBy(db, query.covered),
        query.cursor === null
          ? undefined
          : or(
              lt(changesets.createdAt, query.cursor.createdAt),
              and(
                eq(changesets.createdAt, query.cursor.createdAt),
                lt(changesets.id, query.cursor.id),
              ),
            ),
      ),
    )
    .orderBy(desc(changesets.createdAt), desc(changesets.id))
    .limit(query.limit)
  return rows.map(stored)
}

export async function abandonChangeset(
  db: Db,
  clock: Clock,
  site: string,
  id: string,
): Promise<StoredChangeset | null> {
  const now = clock.now().toISOString()
  const [[row]] = await db.batch([
    db
      .update(changesets)
      .set({ status: 'abandoned', abandonedAt: now, updatedAt: now })
      .where(and(eq(changesets.siteId, site), eq(changesets.id, id), eq(changesets.status, 'open')))
      .returning(COLUMNS),
    db
      .update(activationJobs)
      .set({ state: 'cancelled', updatedAt: now })
      .where(
        and(
          eq(activationJobs.siteId, site),
          eq(activationJobs.changesetId, id),
          eq(activationJobs.state, 'scheduled'),
        ),
      ),
  ])
  return row === undefined ? null : stored(row)
}

export async function productionBase(
  db: Db,
  site: string,
): Promise<{ readonly releaseId: string | null; readonly activationSeq: number }> {
  const [row] = await db
    .select({ releaseId: sites.releaseId, activationSeq: sites.activationSeq })
    .from(sites)
    .where(eq(sites.id, site))
  if (row === undefined) throw new Error(`the site ${site} has no row in its store`)
  return row
}
