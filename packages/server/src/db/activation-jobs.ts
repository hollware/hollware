import { and, asc, eq, lte } from 'drizzle-orm'
import type {
  ActivationJobRun,
  ActivationWrite,
  Actor,
  Clock,
  ScheduledActivation,
} from '../ports.ts'
import { activateChangeset } from './activations.ts'
import type { Db } from './d1.ts'
import { activationJobs, changesets, sites } from './schema.ts'
import { actorColumns } from './statements.ts'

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
  job: { readonly id: string; readonly runAt: string; readonly write: ActivationWrite },
): Promise<ScheduledActivation> {
  const now = clock.now().toISOString()
  const { actor, ...write } = job.write
  await db.batch([
    db
      .update(activationJobs)
      .set({ state: 'cancelled', updatedAt: now })
      .where(scheduledOf(site, write.changeset)),
    db.insert(activationJobs).values({
      id: job.id,
      siteId: site,
      changesetId: write.changeset,
      key: write.key,
      runAt: job.runAt,
      state: 'scheduled',
      write: JSON.stringify(write),
      ...actorColumns(actor),
      createdAt: now,
      updatedAt: now,
    }),
  ])
  return { id: job.id, runAt: job.runAt }
}

export async function cancelActivation(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
): Promise<ScheduledActivation | null> {
  const [cancelled] = await db
    .update(activationJobs)
    .set({ state: 'cancelled', updatedAt: clock.now().toISOString() })
    .where(scheduledOf(site, changeset))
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

const due = (site: string) =>
  and(eq(activationJobs.siteId, site), eq(activationJobs.state, 'scheduled'))

export async function nextActivationAt(db: Db, site: string): Promise<string | null> {
  const [next] = await db
    .select({ runAt: activationJobs.runAt })
    .from(activationJobs)
    .where(due(site))
    .orderBy(asc(activationJobs.runAt))
    .limit(1)
  return next?.runAt ?? null
}

async function failureOf(
  db: Db,
  site: string,
  write: ActivationWrite,
  outcome: string,
): Promise<string> {
  const [state] = await db
    .select({
      status: changesets.status,
      generation: changesets.generation,
      seq: sites.activationSeq,
    })
    .from(changesets)
    .innerJoin(sites, eq(sites.id, changesets.siteId))
    .where(and(eq(changesets.siteId, site), eq(changesets.id, write.changeset)))
  if (state === undefined || state.status !== 'open') return outcome
  if (state.generation !== write.generation) return 'changed'
  if (state.seq !== write.baseSeq) return 'production_moved'
  return outcome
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

export async function runDueActivations(
  db: Db,
  clock: Clock,
  site: string,
  now: string,
  activators: readonly string[],
): Promise<ActivationJobRun[]> {
  const jobs = await db
    .select()
    .from(activationJobs)
    .where(and(due(site), lte(activationJobs.runAt, now)))
    .orderBy(asc(activationJobs.runAt))
  const runs: ActivationJobRun[] = []
  for (const job of jobs) {
    const actor = actorOf(job)
    const planned: Omit<ActivationWrite, 'actor'> = JSON.parse(job.write)
    const write: ActivationWrite = { ...planned, actor, job: job.id }
    const answer = activators.includes(actor.userId)
      ? await activateChangeset(db, clock, site, write)
      : null
    const release = answer?.outcome === 'activated' ? answer.release.id : null
    const failure =
      answer === null
        ? 'forbidden'
        : answer.outcome === 'activated'
          ? null
          : await failureOf(db, site, write, answer.outcome)
    const marked = await db
      .update(activationJobs)
      .set(
        release === null
          ? { state: 'failed', failure, updatedAt: clock.now().toISOString() }
          : { state: 'done', releaseId: release, updatedAt: clock.now().toISOString() },
      )
      .where(
        and(
          eq(activationJobs.siteId, site),
          eq(activationJobs.id, job.id),
          eq(activationJobs.state, 'scheduled'),
        ),
      )
      .returning({ id: activationJobs.id })
    const ran = answer?.outcome === 'activated' && !answer.replayed
    if (marked.length > 0 || ran) {
      runs.push({
        id: job.id,
        changeset: job.changesetId,
        runAt: job.runAt,
        actor,
        release,
        failure,
      })
    }
  }
  return runs
}
