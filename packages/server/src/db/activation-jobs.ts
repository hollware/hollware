import { and, eq, lte, sql } from 'drizzle-orm'
import type {
  ActivationIntention,
  Actor,
  Clock,
  DueActivation,
  ScheduledActivation,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { judgedGuard, nullOnceMoved } from './judged.ts'
import { untriedFirst } from './schedules.ts'
import { activationJobs } from './site-schema.ts'
import { actorColumns, currentOperation } from './statements.ts'

const scheduledOf = (site: string, changeset: string) =>
  and(
    eq(activationJobs.siteId, site),
    eq(activationJobs.changesetId, changeset),
    eq(activationJobs.state, 'scheduled'),
  )

const shown = { id: activationJobs.id, runAt: activationJobs.runAt }

export async function scheduleActivation(
  db: Db,
  clock: Clock,
  site: string,
  job: {
    readonly id: string
    readonly runAt: string
    readonly changeset: string
    readonly actor: Actor
    readonly intention: ActivationIntention
  },
): Promise<ScheduledActivation> {
  const now = clock.now().toISOString()
  await db.batch([
    db
      .update(activationJobs)
      .set({ state: 'cancelled', updatedAt: now })
      .where(scheduledOf(site, job.changeset)),
    db.insert(activationJobs).values({
      id: job.id,
      siteId: site,
      changesetId: job.changeset,
      runAt: job.runAt,
      state: 'scheduled',
      write: JSON.stringify(job.intention),
      ...actorColumns(job.actor),
      createdAt: now,
      updatedAt: now,
      operationId: currentOperation,
    }),
  ])
  return { id: job.id, runAt: job.runAt }
}

export async function cancelActivation(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  generation: number,
): Promise<ScheduledActivation | null> {
  const [cancelled] = await db
    .update(activationJobs)
    .set({ state: 'cancelled', updatedAt: clock.now().toISOString() })
    .where(
      and(
        scheduledOf(site, changeset),
        sql`json_extract(${activationJobs.write}, '$.generation') = ${generation}`,
      ),
    )
    .returning(shown)
  return cancelled ?? null
}

export async function scheduledActivation(
  db: Db,
  site: string,
  changeset: string,
): Promise<ScheduledActivation | null> {
  const [found] = await db.select(shown).from(activationJobs).where(scheduledOf(site, changeset))
  return found ?? null
}

function actorOf(row: typeof activationJobs.$inferSelect): Actor {
  const meta: unknown = row.actorMeta === null ? null : JSON.parse(row.actorMeta)
  return {
    kind: row.actorKind === 'token' || row.actorKind === 'user' ? row.actorKind : 'oauth_client',
    userId: row.actorUserId,
    tokenId: row.actorTokenId,
    meta:
      typeof meta === 'object' && meta !== null ? Object.fromEntries(Object.entries(meta)) : null,
  }
}

function intentionOf(write: string): ActivationIntention {
  const parsed: unknown = JSON.parse(write)
  const field = (name: string) =>
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, name) : undefined
  const [generation, hash, review, baseSeq] = ['generation', 'hash', 'review', 'baseSeq'].map(field)
  if (
    typeof generation !== 'number' ||
    typeof hash !== 'string' ||
    typeof review !== 'string' ||
    typeof baseSeq !== 'number'
  ) {
    throw new Error(`A scheduled activation keeps no intention: ${write}`)
  }
  return { generation, hash, review, baseSeq }
}

export async function dueActivations(
  db: Db,
  site: string,
  now: string,
): Promise<readonly DueActivation[]> {
  const jobs = await db
    .select()
    .from(activationJobs)
    .where(
      and(
        eq(activationJobs.siteId, site),
        eq(activationJobs.state, 'scheduled'),
        lte(activationJobs.runAt, now),
      ),
    )
    .orderBy(...untriedFirst(activationJobs, activationJobs.runAt))
  return jobs.map((job) => ({
    id: job.id,
    changeset: job.changesetId,
    runAt: job.runAt,
    actor: actorOf(job),
    askedAt: job.createdAt,
    intention: intentionOf(job.write),
  }))
}

export async function failActivation(
  db: Db,
  clock: Clock,
  site: string,
  id: string,
  failure: string,
  judgedBy: number | undefined,
): Promise<boolean | null> {
  const written = await nullOnceMoved(
    db.batch([
      judgedGuard(db, site, judgedBy),
      db
        .update(activationJobs)
        .set({ state: 'failed', failure, updatedAt: clock.now().toISOString() })
        .where(
          and(
            eq(activationJobs.siteId, site),
            eq(activationJobs.id, id),
            eq(activationJobs.state, 'scheduled'),
          ),
        )
        .returning({ id: activationJobs.id }),
    ]),
  )
  return written === null ? null : written[1].length > 0
}
