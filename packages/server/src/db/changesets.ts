import { newId } from '@hollware/core'
import { and, desc, eq, lt, or } from 'drizzle-orm'
import type { Actor, Clock, StoredChangeset } from '../ports.ts'
import type { Db } from './d1.ts'
import { activationJobs, changesets, sites } from './site-schema.ts'
import { actorColumns } from './statements.ts'

const COLUMNS = {
  id: changesets.id,
  title: changesets.title,
  status: changesets.status,
  createdBy: changesets.actorUserId,
  createdByToken: changesets.actorTokenId,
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

export async function listChangesets(
  db: Db,
  site: string,
  query: {
    readonly status: StoredChangeset['status']
    readonly limit: number
    readonly cursor: { readonly createdAt: string; readonly id: string } | null
  },
): Promise<readonly StoredChangeset[]> {
  const rows = await db
    .select(COLUMNS)
    .from(changesets)
    .where(
      and(
        eq(changesets.siteId, site),
        eq(changesets.status, query.status),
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
