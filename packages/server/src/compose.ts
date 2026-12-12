import { mediaOfEnv } from './media/cloudflare.ts'
import { abortExpiredUploads } from './ops/uploads.ts'
import {
  definitionsFromConfig,
  resolveAdmin,
  resolveAuth,
  resolveConfig,
  type HollwareConfig,
  type ResolvedSite,
} from '@hollware/core'
import manifest from '../package.json' with { type: 'json' }
import type { GatewayOptions } from './http/index.ts'
import type { HollwareEnv, HollwareWorker } from './index.ts'
import type { McpEndpoint } from './mcp/types.ts'
import type { Handlers } from './ops/types.ts'
import type { Actor, Clock } from './ports.ts'
import { connect } from './db/d1.ts'
import { contentStore, siteDb } from './site/content.ts'
import { dueWork } from './site/tick.ts'
import { moveSite } from './site/move.ts'
import { retireCopy, sitesWithACopy } from './site/retire.ts'
import type { SiteRow } from './site/object.ts'
import { dropExpired } from './identity/store.ts'
import { createAuditLog, dropExpiredLines, systemActor, type AuditActor } from './audit/log.ts'
import type { DeliveryDeps } from './events/deliver.ts'
import { failAgentRuns } from './events/agents.ts'
import { abandonEvents, consumeEvents, isDeadLetters, sweepOutbox } from './events/run.ts'
import {
  createEntrypoint,
  createOpsEntrypoint,
  createPreviewEntrypoint,
  createPreviewRpc,
  createReadCache,
  createRpc,
} from './rpc/index.ts'
import { backupBucketOf, backUpSite } from './backup/run.ts'
import { reparseRevisions } from './derived/reparse.ts'
import { activatorsOf, scopesNow } from './schedule/standing.ts'
import { runDueActivations, runDueSchedules, runDueUnpublishes } from './schedule/run.ts'
import { semanticOfEnv } from './semantic/cloudflare.ts'
import { healVectors, refreshRelated } from './semantic/index-entry.ts'
import { createSiteRegistry } from './structure/registry.ts'
import { openSealed } from './structure/seal.ts'
import { createSecretStore } from './structure/store.ts'

export interface ComposeOptions {
  readonly clock?: Clock
}

const systemClock: Clock = { now: () => new Date() }

export const AGENTS_EVERY_MINUTES = 10

export function wakesAgents(time: number): boolean {
  return Math.floor(time / 60_000) % AGENTS_EVERY_MINUTES === 0
}

const SERVER_INFO = { name: 'hollware', title: 'Hollware', version: manifest.version }

function lazyGateway(options: GatewayOptions): HollwareWorker['fetch'] {
  let gateway: Promise<HollwareWorker['fetch']> | undefined
  return async (request, env, ctx) => {
    gateway ??= import('./http/index.ts').then(
      ({ createGateway }) => createGateway(options),
      (error: unknown) => {
        gateway = undefined
        throw error
      },
    )
    return (await gateway)(request, env, ctx)
  }
}

function writeLog(entry: object): void {
  console.log(JSON.stringify(entry))
}

export function createHollwareWith(
  config: HollwareConfig | undefined,
  handlers: Handlers,
  options: ComposeOptions = {},
): HollwareWorker {
  const clock = options.clock ?? systemClock
  const moving = config?.sites !== undefined
  if (moving) resolveConfig(config)
  const admin = resolveAdmin(config?.admin)
  const auth = resolveAuth(config?.auth)
  const registry = createSiteRegistry({
    ...(moving ? { seed: definitionsFromConfig(config) } : {}),
    now: () => clock.now(),
    log: writeLog,
  })
  const { sites } = registry
  const refresh = (db: D1Database, options?: { readonly force?: boolean }) =>
    registry.refresh(db, options)
  let endpoint: Promise<McpEndpoint> | undefined
  const mcp: McpEndpoint = {
    async fetch(request, call) {
      endpoint ??= import('./mcp/endpoint.ts').then(({ createMcpEndpoint }) =>
        createMcpEndpoint({ handlers, serverInfo: SERVER_INFO, log: writeLog }),
      )
      return (await endpoint).fetch(request, call)
    },
  }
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
  const moveSites = async (env: HollwareEnv) => {
    const { results } = await env.DB.prepare("SELECT id FROM sites WHERE store = 'moving'").all<{
      id: string
    }>()
    for (const { id } of results) {
      await Promise.resolve()
        .then(() => {
          const { SITES } = env
          if (SITES === undefined) {
            throw new Error('A site moves to its SiteStore, and this Worker binds no SITES')
          }
          const stub = SITES.get(SITES.idFromName(id))
          const target = {
            content: siteDb(env, 'site', id),
            putSite: (row: SiteRow) => stub.putSite(row),
          }
          return moveSite(env.DB, target, id)
        })
        .then(
          (outcome) => writeLog({ kind: 'site_move', site: id, outcome }),
          (error: unknown) =>
            writeLog({ kind: 'site_move_failed', site: id, message: String(error) }),
        )
    }
    if (results.length > 0) await refresh(env.DB, { force: true })
  }
  const retireCopies = async (env: HollwareEnv) => {
    for (const id of await sitesWithACopy(env.DB)) {
      await retireCopy(env.DB, id).then(
        (outcome) => writeLog({ kind: 'site_copy_retired', site: id, outcome }),
        (error: unknown) =>
          writeLog({ kind: 'site_copy_retire_failed', site: id, message: String(error) }),
      )
    }
  }
  const deliveryDeps = (env: HollwareEnv, site: ResolvedSite): DeliveryDeps => ({
    db: connect(siteDb(env, registry.placement(site.key), site.key)),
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
  return {
    fetch: lazyGateway({
      sites,
      siteKeys: registry.keys,
      refresh,
      mcp,
      clock,
      placement: registry.placement,
      log: writeLog,
      read: (env) =>
        createRpc({ sites, handlers, clock, placement: registry.placement, log: writeLog }, env),
      preview: (env) =>
        createPreviewRpc(
          { sites, handlers, clock, placement: registry.placement, log: writeLog },
          env,
        ),
      auth,
      admin,
      handlers,
    }),
    scheduled: async (controller, env, ctx) => {
      const each = async (site: ResolvedSite) => {
        const due = {
          site,
          store: contentStore(env, registry.placement(site.key), { clock }),
          handlers,
          clock,
          log: writeLog,
          scopesOf: (actor: Actor) =>
            scopesNow({ db: env.DB, kv: env.OAUTH_KV }, actor, site.key, clock.now()),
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
        const content = siteDb(env, registry.placement(site.key), site.key)
        const semantic = semanticOfEnv(env)
        const work = await dueWork(content, {
          site: site.key,
          now: clock.now(),
          model: semantic?.embedder.model ?? null,
        })
        if (work.schedules) await runDueSchedules(due)
        if (work.unpublishes) await runDueUnpublishes(due)
        const activated =
          work.activations &&
          (await runDueActivations({
            ...due,
            activators: () => activatorsOf(env.DB, site.key),
          })) > 0
        const published = work.schedules || work.unpublishes || activated
        await dropExpiredLines(env.DB, site, clock.now())
        const media = mediaOfEnv(env, content)
        if (media !== null && work.uploads) await abortExpiredUploads(media, site.key, clock.now())
        const backups = backupBucketOf(env)
        if (backups !== undefined) {
          const backup = await backUpSite(
            content,
            backups,
            site,
            new Date(controller.scheduledTime),
          )
          if (backup === 'made') writeLog({ kind: 'backup', site: site.key, outcome: backup })
        }
        if (work.revisions)
          await reparseRevisions(content, site, clock.now().toISOString(), writeLog)
        if (work.outbox || published)
          await sweepOutbox({ queue: env.EVENTS, deps: deliveryDeps(env, site) })
        if (semantic !== null) {
          const now = clock.now().toISOString()
          if (work.vectors) await healVectors(connect(content), semantic, { site: site.key, now })
          if (work.related)
            await refreshRelated(connect(content), semantic, { site: site.key, now })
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
          await refresh(env.DB)
          await moveSites(env)
          await retireCopies(env).catch((error: unknown) => {
            writeLog({ kind: 'cron_failed', site: null, message: String(error) })
          })
          for (const site of sites.values()) {
            await each(site).catch((error: unknown) => {
              writeLog({ kind: 'cron_failed', site: site.key, message: String(error) })
            })
          }
        })(),
      )
    },
    queue: async (batch, env) => {
      await refresh(env.DB)
      const depsOf = (key: string) => {
        const site = sites.get(key)
        return site === undefined ? undefined : deliveryDeps(env, site)
      }
      if (!isDeadLetters(batch.queue)) {
        await consumeEvents(batch.messages, depsOf)
        return
      }
      await abandonEvents(batch.messages, depsOf, async (site, event) => {
        const requestId = `queue_${crypto.randomUUID()}`
        writeLog({ kind: 'event_abandoned', requestId, site: site.key, event })
        if (site.agents.length > 0) {
          await failAgentRuns(
            connect(siteDb(env, registry.placement(site.key), site.key)),
            clock,
            site.key,
            event,
          )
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
    Hollware: createEntrypoint({
      sites,
      refresh,
      handlers,
      clock,
      placement: registry.placement,
      log: writeLog,
      reads: {
        cache: createReadCache(),
        tag: (db, content, site) => registry.readTag(db, content, site),
      },
    }),
    HollwarePreview: createPreviewEntrypoint({
      sites,
      refresh,
      handlers,
      clock,
      placement: registry.placement,
      log: writeLog,
    }),
    HollwareOps: createOpsEntrypoint({
      sites,
      siteKeys: registry.keys,
      refresh,
      handlers,
      mcp,
      clock,
      placement: registry.placement,
      log: writeLog,
    }),
  }
}
