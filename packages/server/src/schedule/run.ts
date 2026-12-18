import { systemActor, type AuditActor, type AuditLog } from '../audit/log.ts'
import {
  HollwareError,
  publish as publishSpec,
  unpublish as unpublishSpec,
  type ErrorCode,
  type ResolvedSite,
  type Scope,
} from '@hollware/core'
import { cross, Refusal } from '../boundary.ts'
import { runScheduledActivation } from '../ops/changeset-activate.ts'
import { DefinitionChanged, productionChanged, unlessMoved } from '../ops/layout-basis.ts'
import { Superseded } from '../ops/unpublish.ts'
import type { Handlers, OperationContext } from '../ops/types.ts'
import type { Principal } from '../auth/types.ts'
import type { Actor, Clock, ContentStore, DueWorkId, Structure } from '../ports.ts'
import { definitionVersionOf } from '../structure/compiling.ts'

const GIVES_UP_AFTER_MS = 86_400_000

const PASSES: ReadonlySet<ErrorCode> = new Set([
  'conflict',
  'rate_limited',
  'timeout',
  'unavailable',
  'internal',
])

function principalOf(actor: Actor, site: string, scopes: readonly Scope[]): Principal {
  if (actor.kind === 'oauth_client') {
    const client = actor.meta?.['oauthClient']
    return {
      kind: 'oauth',
      userId: actor.userId,
      clientId: typeof client === 'string' ? client : 'unknown',
      site,
      scopes,
    }
  }
  if (actor.tokenId === null) {
    throw new Error(`A schedule of a ${actor.kind} has no token to publish with`)
  }
  return {
    kind: 'token',
    userId: actor.userId,
    tokenId: actor.tokenId,
    site,
    scopes,
  }
}

function refusedAsNull(error: unknown): null {
  if (error instanceof Refusal) return null
  throw error
}

export interface ScheduleRun {
  readonly published: number
  readonly cancelled: number
}

interface DueRun {
  readonly key: string
  readonly site: () => Promise<ResolvedSite | null>
  readonly store: ContentStore
  readonly clock: Clock
  readonly log: (entry: object) => void
  readonly audit?: (actor: AuditActor, requestId: string) => AuditLog
}

interface Job {
  readonly dueAt: string
  readonly work: DueWorkId
  readonly line: Readonly<Record<string, unknown>>
  readonly run: (requestId: string) => Promise<void>
  readonly giveUp: (failure: string, requestId: string) => Promise<void>
}

const failureOf = (error: unknown) => (error instanceof HollwareError ? error.code : 'internal')

async function alone(input: DueRun, job: Job): Promise<void> {
  const { key, store, clock, log } = input
  const requestId = `cron_${crypto.randomUUID()}`
  const failed = async (error: unknown): Promise<void> => {
    const failure = failureOf(error)
    const late = clock.now().getTime() - Date.parse(job.dueAt) > GIVES_UP_AFTER_MS
    const again = error instanceof DefinitionChanged || (PASSES.has(failure) && !late)
    log({ ...job.line, requestId, outcome: failure, again, message: String(error) })
    const next = again ? store.putBack(key, job.work) : job.giveUp(failure, requestId)
    await next.catch((cause: unknown) => {
      if (cause instanceof DefinitionChanged) return failed(cause)
      const outcome = again ? 'not_put_back' : 'not_dropped'
      return log({ ...job.line, requestId, outcome, message: String(cause) })
    })
  }
  await job.run(requestId).catch(failed)
}

export async function runDueSchedules(
  input: DueRun & {
    readonly handlers: Handlers
    readonly scopesOf: (actor: Actor, askedAt: string) => Promise<readonly Scope[]>
  },
): Promise<ScheduleRun> {
  const { key, store, handlers, clock, log } = input
  const due = await store.dueSchedules(key, clock.now().toISOString())
  let published = 0
  let cancelled = 0
  const groups = new Set<string>()
  for (const schedule of due) {
    const { group } = schedule
    if (group !== null) {
      if (groups.has(group)) continue
      groups.add(group)
    }
    const site = await input.site()
    if (site === null) break
    const line = { kind: 'schedule', entryId: schedule.entryId, scheduledAt: schedule.scheduledAt }
    const membersNow = async () =>
      group === null ? [schedule] : store.groupSchedules(site.key, group)
    const asScheduled = async (members: Awaited<ReturnType<typeof membersNow>>) => {
      const found = await Promise.all(
        members.map((member) => store.findEntryById(key, member.entryId, 'head')),
      )
      return members.every((member, index) => found[index]?.entry.version === member.version)
    }
    const settle = async (
      members: Awaited<ReturnType<typeof membersNow>>,
      requestId: string,
      outcome: string,
    ) => {
      const done = outcome === 'published'
      const dropped = done
        ? []
        : unlessMoved(
            await store.cancelSchedules(
              site.key,
              members.map((member) => member.id),
              definitionVersionOf(site),
            ),
          )
      const settled = done ? members : members.filter((member) => dropped.includes(member.id))
      if (done) published += settled.length
      else cancelled += settled.length
      for (const member of settled) {
        await input.audit?.(systemActor(member.actor.userId), requestId).write(site, {
          action: 'schedule.publish',
          outcome: done ? 'ok' : outcome === 'insufficient_scope' ? 'denied' : 'failed',
          errorCode: done ? null : outcome,
          target: { type: 'entry', id: member.entryId },
          detail: {
            scheduledAt: member.scheduledAt,
            scheduledBy: { kind: member.actor.kind, tokenId: member.actor.tokenId },
          },
        })
      }
      log({ ...line, requestId, outcome: settled.length === 0 ? 'superseded' : outcome })
    }
    await alone(input, {
      dueAt: schedule.scheduledAt,
      work: { kind: 'schedule', id: schedule.id, group },
      line,
      run: async (requestId) => {
        const members = await membersNow()
        const [main, ...rest] = members
        if (main === undefined || (group !== null && members.length !== schedule.groupSize)) {
          return settle(members, requestId, 'group_changed')
        }
        const scopes = await input.scopesOf(main.actor, main.askedAt)
        const answer = scopes.includes('content:publish')
          ? await cross(
              { handlers, audit: null },
              publishSpec,
              {
                id: main.entryId,
                version: main.version,
                acknowledgeWarnings: members.flatMap((member) => member.acknowledged),
                group: rest.map((member) => ({ id: member.entryId, version: member.version })),
              },
              {
                site,
                principal: principalOf(main.actor, site.key, scopes),
                view: 'head',
                store,
                clock,
                client: main.actor.meta,
                requestId,
                scheduled: true,
              },
            ).catch(refusedAsNull)
          : null
        if (answer?.outcome === 'conflict' && (await asScheduled(members))) {
          throw productionChanged(`the publication of ${main.entryId}`)
        }
        return settle(members, requestId, answer === null ? 'insufficient_scope' : answer.outcome)
      },
      giveUp: async (failure, requestId) => settle(await membersNow(), requestId, failure),
    })
  }
  return { published, cancelled }
}

export async function runDueUnpublishes(
  input: DueRun & {
    readonly handlers: Handlers
    readonly scopesOf: (actor: Actor, askedAt: string) => Promise<readonly Scope[]>
  },
): Promise<ScheduleRun> {
  const { key, store, handlers, clock, log } = input
  const due = await store.dueUnpublishes(key, clock.now().toISOString())
  let published = 0
  let cancelled = 0
  for (const unpublication of due) {
    const site = await input.site()
    if (site === null) break
    const { actor } = unpublication
    const line = {
      kind: 'unpublish_schedule',
      entryId: unpublication.entryId,
      unpublishAt: unpublication.unpublishAt,
    }
    const settle = async (requestId: string, outcome: string) => {
      const done = outcome === 'unpublished'
      const judgedBy = definitionVersionOf(site)
      if (
        !done &&
        !unlessMoved(await store.dropDueUnpublish(site.key, unpublication.id, judgedBy))
      ) {
        log({ ...line, requestId, outcome: 'superseded' })
        return
      }
      if (done) published += 1
      else cancelled += 1
      await input.audit?.(systemActor(actor.userId), requestId).write(site, {
        action: 'schedule.unpublish',
        outcome: done ? 'ok' : outcome === 'insufficient_scope' ? 'denied' : 'failed',
        errorCode: done ? null : outcome,
        target: { type: 'entry', id: unpublication.entryId },
        detail: {
          unpublishAt: unpublication.unpublishAt,
          scheduledBy: { kind: actor.kind, tokenId: actor.tokenId },
        },
      })
      log({ ...line, requestId, outcome })
    }
    await alone(input, {
      dueAt: unpublication.unpublishAt,
      work: { kind: 'unpublish', id: unpublication.id },
      line,
      run: async (requestId) => {
        const scopes = await input.scopesOf(actor, unpublication.askedAt)
        if (!scopes.includes('content:publish')) return settle(requestId, 'insufficient_scope')
        const context: OperationContext = {
          site,
          principal: principalOf(actor, site.key, scopes),
          view: 'head',
          store,
          clock,
          client: actor.meta,
          requestId,
          due: unpublication.id,
          warningsAccepted: true,
          scheduled: true,
        }
        const answer = await cross(
          { handlers, audit: null },
          unpublishSpec,
          { id: unpublication.entryId, acknowledgeWarnings: [] },
          context,
        ).catch((error: unknown) =>
          error instanceof Superseded ? { outcome: 'superseded' as const } : refusedAsNull(error),
        )
        return settle(requestId, answer === null ? 'insufficient_scope' : answer.outcome)
      },
      giveUp: (failure, requestId) => settle(requestId, failure),
    })
  }
  return { published, cancelled }
}

export async function runDueActivations(
  input: DueRun & {
    readonly mayActivate: (userId: string, askedAt: string) => Promise<boolean>
    readonly structure?: Structure
  },
): Promise<number> {
  const { key, store, clock, log } = input
  const due = await store.dueActivations(key, clock.now().toISOString())
  if (due.length === 0) return 0
  let activated = 0
  for (const job of due) {
    const site = await input.site()
    if (site === null) break
    const line = { kind: 'schedule_activation', changeset: job.changeset, runAt: job.runAt }
    const settle = async (
      requestId: string,
      run: Awaited<ReturnType<typeof runScheduledActivation>>,
    ) => {
      if (!run.ran) return
      if (run.release !== null) activated += 1
      await input.audit?.(systemActor(job.actor.userId), requestId).write(site, {
        action: 'schedule.activate',
        outcome: run.release === null ? 'failed' : 'ok',
        errorCode: run.failure,
        target: { type: 'changeset', id: job.changeset },
        detail: {
          runAt: job.runAt,
          job: job.id,
          release: run.release,
          scheduledBy: { kind: job.actor.kind, tokenId: job.actor.tokenId },
          ...run.warnings,
        },
      })
      log({ ...line, requestId, outcome: run.failure ?? 'activated' })
      if (run.unmirrored !== undefined) {
        log({ ...line, requestId, outcome: 'not_mirrored', message: run.unmirrored })
      }
    }
    const giveUp = async (failure: string, requestId: string) =>
      settle(requestId, {
        release: null,
        failure,
        ran: unlessMoved(
          await store.failActivation(site.key, job.id, failure, definitionVersionOf(site)),
        ),
      })
    await alone(input, {
      dueAt: job.runAt,
      work: { kind: 'activation', id: job.id },
      line,
      run: async (requestId) => {
        if (!(await input.mayActivate(job.actor.userId, job.askedAt))) {
          return giveUp('forbidden', requestId)
        }
        const version = definitionVersionOf(site)
        return settle(
          requestId,
          await runScheduledActivation(
            {
              site,
              principal: principalOf(job.actor, site.key, ['content:publish']),
              view: 'head',
              store,
              clock,
              client: job.actor.meta,
              requestId,
              ...(version === undefined ? {} : { definitionVersion: version }),
              ...(input.structure === undefined ? {} : { structure: input.structure }),
            },
            job,
          ),
        )
      },
      giveUp,
    })
  }
  return activated
}
