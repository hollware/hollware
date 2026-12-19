import { mediaOfEnv } from './media/cloudflare.ts'
import { abortExpiredUploads } from './ops/uploads.ts'
import type { ResolvedSite } from '@hollware/core'
import type { HollwareEnv, HollwareWorker } from './index.ts'
import type { Handlers } from './ops/types.ts'
import type { Actor, Clock } from './ports.ts'
import { connect, type D1Like } from './db/d1.ts'
import { contentStore, siteDb } from './site/content.ts'
import { dueWork, type DueWork } from './site/tick.ts'
import { dropOperations } from './db/operations.ts'
import { unsentEvents } from './db/events.ts'
import { dropExpired } from './identity/store.ts'
import { stepGrantCleanups } from './oauth/grants.ts'
import { createAuditLog, dropExpiredLines, systemActor, type AuditActor } from './audit/log.ts'
import type { DeliveryDeps } from './events/deliver.ts'
import { failAgentRuns } from './events/agents.ts'
import {
  abandonEvents,
  consumeEvents,
  isDeadLetters,
  isEventMessage,
  sendLater,
  sweepOutbox,
} from './events/run.ts'
import { backupBucketOf, backUpSite } from './backup/run.ts'
import { reparseRevisions } from './derived/reparse.ts'
import { backfillSections } from './derived/sections.ts'
import { fillFieldIndex, indexedFieldsOf } from './derived/field-index.ts'
import { mayActivate, scopesNow } from './schedule/standing.ts'
import { runDueActivations, runDueSchedules, runDueUnpublishes } from './schedule/run.ts'
import { semanticOfEnv } from './semantic/cloudflare.ts'
import { healVectors, refreshRelated } from './semantic/index-entry.ts'
import { definitionVersionOf } from './structure/compiling.ts'
import type { SiteRegistry } from './structure/registry.ts'
import { heldVersion, listedSite, repairDefinition } from './structure/repair.ts'
import { openSealed } from './structure/seal.ts'
import { createSecretStore, createStructureStore } from './structure/store.ts'

export const AGENTS_EVERY_MINUTES = 10

export function wakesAgents(time: number): boolean {
  return Math.floor(time / 60_000) % AGENTS_EVERY_MINUTES === 0
}

export interface CronDeps {
  readonly registry: SiteRegistry
  readonly clock: Clock
  readonly handlers: Handlers
  readonly log: (entry: object) => void
}

export type Cron = Pick<HollwareWorker, 'scheduled' | 'queue'>

const TRASHED_PER_RUN = 5

export const IN_TRASH = `SELECT id FROM sites WHERE deleted_at IS NOT NULL ORDER BY id LIMIT ?2
  OFFSET (?1 * ?2) % max(1, (SELECT count(*) FROM sites WHERE deleted_at IS NOT NULL))`

export function createCron({ registry, clock, handlers, log: writeLog }: CronDeps): Cron {
  const { sites } = registry
  const refresh = (db: D1Database, options?: { readonly force?: boolean }) =>
    registry.refresh(db, options)
  const sealedSecret = async (
    env: HollwareEnv,
    site: ResolvedSite,
    name: string,
  ): Promise<string | undefined> => {
    const master = env.HOLLWARE_SECRET
    if (master === undefined) return undefined
    const secrets = createSecretStore(env.DB, () => clock.now())
    const sealed = await secrets.read(site.key, name)
    if (sealed === null) return undefined
    const value = await openSealed(master, sealed, { site: site.key, name }, (resealed) =>
      secrets.write(site.key, name, resealed),
    )
    return value ?? undefined
  }
  const deliveryDeps = (env: HollwareEnv, site: ResolvedSite): DeliveryDeps => ({
    db: connect(siteDb(env, site.key)),
    people: connect(env.DB),
    site,
    clock,
    fetch: (request) => fetch(request),
    secret: (name) => {
      const value: unknown = Reflect.get(env, name)
      return typeof value === 'string' ? value : undefined
    },
    semantic: semanticOfEnv(env),
    ownSecret: (webhook) => sealedSecret(env, site, `webhook:${webhook}`),
    sealed: (name) => sealedSecret(env, site, name),
    publicUrl: env.HOLLWARE_PUBLIC_URL,
    binding: (name) => Reflect.get(env, name),
  })
  const restoreLate = async (env: HollwareEnv, minute: number) => {
    const { results } = await env.DB.prepare(IN_TRASH)
      .bind(minute, TRASHED_PER_RUN)
      .all<{ id: string }>()
    for (const { id } of results) {
      const repaired = await repairDefinition(env.DB, siteDb(env, id), id, clock.now()).catch(
        (error: unknown) => {
          writeLog({ kind: 'cron_failed', site: id, step: 'definition', message: String(error) })
        },
      )
      if (repaired === true) writeLog({ kind: 'definition_repaired', site: id })
    }
  }
  return {
    scheduled: async (controller, env, ctx) => {
      const minute = Math.floor(controller.scheduledTime / 60_000)
      const cleans = minute % 2 === 1
      const standing = async (given: ResolvedSite, content: D1Like, work: DueWork) => {
        const failed = (error: unknown) => {
          writeLog({
            kind: 'cron_failed',
            site: given.key,
            step: 'definition',
            message: String(error),
          })
        }
        if (work.definition) {
          const repaired = await repairDefinition(env.DB, content, given.key, clock.now()).catch(
            failed,
          )
          if (repaired === true) writeLog({ kind: 'definition_repaired', site: given.key })
        }
        if (work.version > (definitionVersionOf(given) ?? 0)) {
          await refresh(env.DB, { force: true }).catch(failed)
        }
        return sites.get(given.key)
      }
      const each = async (given: ResolvedSite) => {
        const content = siteDb(env, given.key)
        const semantic = semanticOfEnv(env)
        const work = await dueWork(content, {
          site: given.key,
          now: clock.now(),
          version: definitionVersionOf(given) ?? 0,
          model: semantic?.embedder.model ?? null,
          indexed: indexedFieldsOf(given),
        })
        const site = await standing(given, content, work)
        if (site === undefined) return
        const behind = work.version > (definitionVersionOf(site) ?? 0)
        let told = false
        const deferred = () => {
          if (told) return
          told = true
          writeLog({ kind: 'cron_deferred', site: site.key, reason: 'definition_behind' })
        }
        if (behind) deferred()
        const current = async (): Promise<ResolvedSite | null> => {
          const one = sites.get(site.key)
          if (one === undefined) return null
          if ((await heldVersion(content, site.key)) <= (definitionVersionOf(one) ?? 0)) return one
          deferred()
          return null
        }
        const due = {
          key: site.key,
          site: current,
          store: contentStore(env, { clock }),
          handlers,
          clock,
          log: writeLog,
          scopesOf: (actor: Actor, askedAt: string) =>
            scopesNow({ db: env.DB, kv: env.OAUTH_KV }, actor, site.key, clock.now(), askedAt),
          audit: (actor: AuditActor, requestId: string) =>
            createAuditLog({
              db: env.DB,
              actor,
              requestId,
              address: null,
              master: env.HOLLWARE_SECRET,
              now: () => clock.now(),
              log: writeLog,
            }),
        }
        const now = () => clock.now().toISOString()
        const steps: readonly {
          readonly step: string
          readonly due: boolean
          readonly run: () => Promise<unknown>
        }[] = [
          { step: 'schedules', due: work.schedules && !behind, run: () => runDueSchedules(due) },
          {
            step: 'unpublishes',
            due: work.unpublishes && !behind,
            run: () => runDueUnpublishes(due),
          },
          {
            step: 'activations',
            due: work.activations && !behind,
            run: () =>
              runDueActivations({
                ...due,
                mayActivate: (userId, askedAt) => mayActivate(env.DB, site.key, userId, askedAt),
                structure: {
                  store: createStructureStore(
                    env.DB,
                    () => clock.now(),
                    (key) => siteDb(env, key),
                  ),
                  changed: () => refresh(env.DB, { force: true }),
                },
              }),
          },
          {
            step: 'activity',
            due: !behind && !cleans,
            run: async () => {
              const one = await current()
              if (one !== null) {
                await dropExpiredLines(env.DB, one, clock.now(), definitionVersionOf(one) ?? 0)
              }
            },
          },
          {
            step: 'operations',
            due: work.operations,
            run: () => dropOperations(content, site.key, clock.now()),
          },
          {
            step: 'copies',
            due: work.copies,
            run: async () => env.SITES.get(env.SITES.idFromName(site.key)).wake(site.key),
          },
          {
            step: 'uploads',
            due: work.uploads,
            run: async () => {
              const media = mediaOfEnv(env, content)
              if (media !== null) await abortExpiredUploads(media, site.key, clock.now())
            },
          },
          {
            step: 'backup',
            due: !behind,
            run: async () => {
              const backups = backupBucketOf(env)
              const one = backups === undefined ? null : await current()
              if (backups === undefined || one === null) return
              const at = new Date(controller.scheduledTime)
              const backup = await backUpSite(
                content,
                backups,
                one,
                at,
                async () => (await current()) === one,
              )
              if (backup === 'made') writeLog({ kind: 'backup', site: site.key, outcome: backup })
            },
          },
          {
            step: 'revisions',
            due: work.revisions,
            run: async () => {
              const one = await current()
              if (one !== null) await reparseRevisions(content, one, now(), writeLog)
            },
          },
          {
            step: 'sections',
            due: work.sections,
            run: async () => {
              const one = await current()
              if (one !== null) await backfillSections(content, one, now())
            },
          },
          {
            step: 'fields',
            due: work.fields,
            run: async () => {
              const one = await current()
              if (one !== null) await fillFieldIndex(content, one, now())
            },
          },
          {
            step: 'outbox',
            due:
              !behind &&
              (work.outbox ||
                work.definition ||
                work.schedules ||
                work.unpublishes ||
                work.activations),
            run: async () => {
              const ids = await unsentEvents(connect(content), site.key, now())
              const one = ids.length === 0 ? null : await current()
              if (one === null) return
              await sweepOutbox({
                queue: env.EVENTS,
                deps: deliveryDeps(env, one),
                ids,
                current: async () => (await current()) === one,
              })
            },
          },
          {
            step: 'vectors',
            due: work.vectors,
            run: async () => {
              if (semantic !== null)
                await healVectors(connect(content), semantic, { site: site.key, now: now() })
            },
          },
          {
            step: 'related',
            due: work.related,
            run: async () => {
              if (semantic !== null)
                await refreshRelated(connect(content), semantic, { site: site.key, now: now() })
            },
          },
        ]
        for (const { step, run } of steps.filter((one) => one.due)) {
          await run().catch((error: unknown) => {
            writeLog({ kind: 'cron_failed', site: site.key, step, message: String(error) })
          })
        }
      }
      const agents: unknown = env.AGENTS
      const run: unknown =
        typeof agents === 'object' && agents !== null ? Reflect.get(agents, 'run') : undefined
      if (typeof run === 'function' && wakesAgents(controller.scheduledTime)) {
        ctx.waitUntil(
          Promise.resolve(Reflect.apply(run, agents, [])).catch((error: unknown) => {
            writeLog({ kind: 'agents_failed', message: String(error) })
          }),
        )
      }
      ctx.waitUntil(
        (async () => {
          await dropExpired(connect(env.DB), clock.now()).catch((error: unknown) => {
            writeLog({ kind: 'cron_failed', site: null, message: String(error) })
          })
          await restoreLate(env, minute).catch((error: unknown) => {
            writeLog({ kind: 'cron_failed', site: null, message: String(error) })
          })
          await refresh(env.DB)
          for (const key of Array.from(sites.keys())) {
            const site = sites.get(key)
            if (site === undefined) continue
            await each(site).catch((error: unknown) => {
              writeLog({ kind: 'cron_failed', site: site.key, message: String(error) })
            })
          }
          if (cleans)
            await stepGrantCleanups(env.DB, env.OAUTH_KV, clock.now().toISOString()).catch(
              (error: unknown) => {
                writeLog({
                  kind: 'cron_failed',
                  site: null,
                  step: 'grants',
                  message: String(error),
                })
              },
            )
        })(),
      )
    },
    queue: async (batch, env) => {
      await refresh(env.DB).catch((error: unknown) => {
        if (isDeadLetters(batch.queue)) throw error
        writeLog({ kind: 'cron_failed', site: null, message: String(error) })
      })
      const behind = async (key: string) => {
        const site = sites.get(key)
        const held = () => heldVersion(siteDb(env, key), key)
        if (site !== undefined) return (await held()) > (definitionVersionOf(site) ?? 0)
        const listed = await listedSite(env.DB, key)
        return listed !== null && (listed.served === 1 || (await held()) > listed.version)
      }
      const isLate = async (key: string) => {
        if (sites.has(key) && !(await behind(key))) return false
        await refresh(env.DB, { force: true })
        return behind(key)
      }
      const late = new Set<string>()
      for (const key of new Set(
        batch.messages.flatMap(({ body }) => (isEventMessage(body) ? [body.site] : [])),
      )) {
        const waits = await isLate(key).catch((error: unknown) => {
          writeLog({ kind: 'events_deferred', site: key, message: String(error) })
          return true
        })
        if (waits) late.add(key)
      }
      const depsOf = (key: string) => {
        const site = sites.get(key)
        return site === undefined ? undefined : deliveryDeps(env, site)
      }
      const waits = ({ body }: { readonly body: unknown }) =>
        isEventMessage(body) && late.has(body.site)
      const ready = batch.messages.filter((message) => !waits(message))
      if (!isDeadLetters(batch.queue)) {
        await sendLater(env.EVENTS, batch.messages.filter(waits))
        const moved = await consumeEvents(
          ready,
          depsOf,
          (event, error) => {
            writeLog({ kind: 'event_failed', ...event, message: String(error) })
          },
          (key) =>
            behind(key).catch((error: unknown) => {
              writeLog({ kind: 'events_deferred', site: key, message: String(error) })
              return true
            }),
        )
        await sendLater(env.EVENTS, moved)
        return
      }
      for (const message of batch.messages.filter(waits)) message.retry()
      await abandonEvents(ready, depsOf, async (site, event) => {
        const requestId = `queue_${crypto.randomUUID()}`
        writeLog({ kind: 'event_abandoned', requestId, site: site.key, event })
        if (site.agents.length > 0) {
          await failAgentRuns(connect(siteDb(env, site.key)), clock, site.key, event)
        }
        await createAuditLog({
          db: env.DB,
          actor: systemActor(null),
          requestId,
          address: null,
          master: env.HOLLWARE_SECRET,
          now: () => clock.now(),
          log: writeLog,
        }).write(site, {
          action: 'event.abandon',
          outcome: 'failed',
          target: { type: 'event', id: event },
        })
      })
    },
  }
}
