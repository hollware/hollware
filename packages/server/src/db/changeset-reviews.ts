import { newId } from '@hollware/core'
import { and, desc, eq, isNotNull, ne, sql } from 'drizzle-orm'
import type { Clock, DefinitionBasis, ReviewedItem, StoredChangesetReview } from '../ports.ts'
import type { Db } from './d1.ts'
import { isUniqueViolation } from './errors.ts'
import { changesetReviews, changesets, sites } from './site-schema.ts'
import { valuesOf } from './statements.ts'

type Row = typeof changesetReviews.$inferSelect

const STATUSES = ['pending', 'approved', 'changes_requested', 'rejected', 'cancelled'] as const

function statusOf(text: string): StoredChangesetReview['status'] {
  const status = STATUSES.find((known) => known === text)
  if (status === undefined) throw new Error(`a review of a ChangeSet has the status ${text}`)
  return status
}

function stored(row: Row): StoredChangesetReview {
  return {
    id: row.id,
    changeset: row.changesetId,
    status: statusOf(row.status),
    generation: row.generation,
    hash: row.hash,
    requestedBy: row.requestedBy,
    requestedAt: row.createdAt,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    decision: row.decision,
    base:
      row.baseActivationSeq === null
        ? null
        : { releaseId: row.baseReleaseId, activationSeq: row.baseActivationSeq },
    note: row.note,
    items: row.items === null ? null : (JSON.parse(row.items) as readonly ReviewedItem[]),
  }
}

export async function findChangesetReview(
  db: Db,
  site: string,
  id: string,
): Promise<StoredChangesetReview | null> {
  const [row] = await db
    .select()
    .from(changesetReviews)
    .where(and(eq(changesetReviews.siteId, site), eq(changesetReviews.id, id)))
  return row === undefined ? null : stored(row)
}

export async function pendingChangesetReview(
  db: Db,
  site: string,
  changeset: string,
): Promise<StoredChangesetReview | null> {
  const [row] = await db
    .select()
    .from(changesetReviews)
    .where(
      and(
        eq(changesetReviews.siteId, site),
        eq(changesetReviews.changesetId, changeset),
        eq(changesetReviews.status, 'pending'),
      ),
    )
  return row === undefined ? null : stored(row)
}

export async function lastChangesetDecision(
  db: Db,
  site: string,
  changeset: string,
): Promise<StoredChangesetReview | null> {
  const [row] = await db
    .select()
    .from(changesetReviews)
    .where(
      and(
        eq(changesetReviews.siteId, site),
        eq(changesetReviews.changesetId, changeset),
        isNotNull(changesetReviews.decision),
      ),
    )
    .orderBy(desc(changesetReviews.decision))
    .limit(1)
  return row === undefined ? null : stored(row)
}

export async function requestChangesetReview(
  db: Db,
  clock: Clock,
  site: string,
  write: {
    readonly changeset: string
    readonly generation: number
    readonly hash: string
    readonly userId: string
    readonly items: readonly ReviewedItem[]
  },
): Promise<{
  readonly outcome: 'pending_review' | 'conflict' | 'changed'
  readonly review: StoredChangesetReview | null
}> {
  const now = clock.now().toISOString()
  const id = newId('rvw')
  const atGeneration = sql`exists (select 1 from ${changesets} where ${and(
    eq(changesets.id, write.changeset),
    eq(changesets.siteId, site),
    eq(changesets.status, 'open'),
    eq(changesets.generation, write.generation),
  )})`
  try {
    await db.batch([
      db
        .update(changesetReviews)
        .set({ status: 'cancelled', updatedAt: now })
        .where(
          and(
            eq(changesetReviews.siteId, site),
            eq(changesetReviews.changesetId, write.changeset),
            eq(changesetReviews.status, 'pending'),
            ne(changesetReviews.generation, write.generation),
            atGeneration,
          ),
        ),
      db.insert(changesetReviews).select(
        sql`select ${valuesOf(changesetReviews, {
          id,
          siteId: site,
          changesetId: write.changeset,
          generation: write.generation,
          hash: write.hash,
          status: 'pending',
          requestedBy: write.userId,
          decidedBy: null,
          decidedAt: null,
          decision: null,
          baseReleaseId: null,
          baseActivationSeq: null,
          note: null,
          items: JSON.stringify(write.items),
          createdAt: now,
          updatedAt: now,
        })} where ${atGeneration}`,
      ),
    ])
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    return { outcome: 'conflict', review: await pendingChangesetReview(db, site, write.changeset) }
  }
  const review = await findChangesetReview(db, site, id)
  return review === null
    ? { outcome: 'changed', review: null }
    : { outcome: 'pending_review', review }
}

export async function decideChangesetReview(
  db: Db,
  clock: Clock,
  site: string,
  write: {
    readonly id: string
    readonly status: 'approved' | 'changes_requested' | 'rejected'
    readonly userId: string
    readonly note: string | null
    readonly base: {
      readonly generation: number
      readonly releaseId: string | null
      readonly activationSeq: number
    } | null
    readonly basis?: DefinitionBasis
  },
): Promise<
  | {
      readonly outcome: 'decided' | 'not_pending' | 'changed'
      readonly review: StoredChangesetReview
    }
  | { readonly outcome: 'not_found' }
> {
  const now = clock.now().toISOString()
  const found = await findChangesetReview(db, site, write.id)
  if (found === null) return { outcome: 'not_found' }
  if (found.status !== 'pending') return { outcome: 'not_pending', review: found }
  const { base } = write
  const decision = sql`(select coalesce(max(${changesetReviews.decision}), 0) + 1 from ${changesetReviews} where ${and(
    eq(changesetReviews.siteId, site),
    eq(changesetReviews.changesetId, found.changeset),
  )})`
  const [row] = await db
    .update(changesetReviews)
    .set({
      status: write.status,
      decidedBy: write.userId,
      decidedAt: now,
      decision,
      note: write.note,
      baseReleaseId: base === null ? null : base.releaseId,
      baseActivationSeq: base === null ? null : base.activationSeq,
      updatedAt: now,
    })
    .where(
      and(
        eq(changesetReviews.siteId, site),
        eq(changesetReviews.id, write.id),
        eq(changesetReviews.status, 'pending'),
        base === null
          ? undefined
          : and(
              sql`exists (select 1 from ${changesets} where ${and(
                eq(changesets.id, found.changeset),
                eq(changesets.siteId, site),
                eq(changesets.status, 'open'),
                eq(changesets.generation, base.generation),
              )})`,
              sql`exists (select 1 from ${sites} where ${and(
                eq(sites.id, site),
                eq(sites.activationSeq, base.activationSeq),
                write.basis === undefined ? undefined : eq(sites.version, write.basis.version),
              )})`,
            ),
      ),
    )
    .returning()
  if (row !== undefined) return { outcome: 'decided', review: stored(row) }
  const after = await findChangesetReview(db, site, write.id)
  if (after === null) return { outcome: 'not_found' }
  return after.status === 'pending'
    ? { outcome: 'changed', review: after }
    : { outcome: 'not_pending', review: after }
}
