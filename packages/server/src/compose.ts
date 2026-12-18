import {
  definitionsFromConfig,
  resolveAdmin,
  resolveAuth,
  resolveConfig,
  type HollwareConfig,
} from '@hollware/core'
import manifest from '../package.json' with { type: 'json' }
import type { Cron } from './cron.ts'
import type { GatewayOptions } from './http/index.ts'
import type { HollwareWorker } from './index.ts'
import { lazily } from './lazily.ts'
import type { McpEndpoint } from './mcp/types.ts'
import type { ReadHandlers } from './ops/read-handlers.ts'
import type { Handlers } from './ops/types.ts'
import type { Clock } from './ports.ts'
import {
  createEntrypoint,
  createOpsEntrypoint,
  createPreviewEntrypoint,
  createPreviewRpc,
  createReadCache,
  createRpc,
} from './rpc/index.ts'
import { createSiteRegistry } from './structure/registry.ts'

export interface ComposeOptions {
  readonly clock?: Clock
}

export interface HandlerSource {
  readonly reads: ReadHandlers
  readonly all: () => Promise<Handlers>
}

export function everyHandler(handlers: Handlers): HandlerSource {
  return { reads: handlers, all: () => Promise.resolve(handlers) }
}

const systemClock: Clock = { now: () => new Date() }

const SERVER_INFO = { name: 'hollware', title: 'Hollware', version: manifest.version }

function writeLog(entry: object): void {
  console.log(JSON.stringify(entry))
}

export function createHollwareWith(
  config: HollwareConfig | undefined,
  handlers: HandlerSource,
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
  const endpoint = lazily(async () => {
    const [{ createMcpEndpoint }, all] = await Promise.all([
      import('./mcp/endpoint.ts'),
      handlers.all(),
    ])
    return createMcpEndpoint({ handlers: all, serverInfo: SERVER_INFO, log: writeLog })
  })
  const mcp: McpEndpoint = {
    async fetch(request, call) {
      return (await endpoint()).fetch(request, call)
    },
  }
  const readDeps = {
    sites,
    handlers: handlers.reads,
    clock,
    refresh,
    isCurrent: (db: D1Database, site: string) => registry.isCurrent(db, site),
  }
  const gatewayOptions: Omit<GatewayOptions, 'handlers'> = {
    sites,
    siteKeys: registry.keys,
    refresh,
    mcp,
    clock,
    log: writeLog,
    read: (env) => createRpc({ ...readDeps, log: writeLog }, env),
    preview: (env) => createPreviewRpc({ ...readDeps, log: writeLog }, env),
    auth,
    admin,
  }
  const gateway = lazily(async () => {
    const [{ createGateway }, all] = await Promise.all([import('./http/index.ts'), handlers.all()])
    return createGateway({ ...gatewayOptions, handlers: all })
  })
  const cron = lazily(async (): Promise<Cron> => {
    const [{ createCron }, all] = await Promise.all([import('./cron.ts'), handlers.all()])
    return createCron({ registry, clock, handlers: all, log: writeLog })
  })
  return {
    fetch: async (request, env, ctx) => (await gateway())(request, env, ctx),
    scheduled: async (controller, env, ctx) => (await cron()).scheduled(controller, env, ctx),
    queue: async (batch, env, ctx) => (await cron()).queue(batch, env, ctx),
    Hollware: createEntrypoint({
      ...readDeps,
      refresh,
      log: writeLog,
      reads: {
        cache: createReadCache(),
        tag: (db, content, site) => registry.readTag(db, content, site),
      },
    }),
    HollwarePreview: createPreviewEntrypoint({ ...readDeps, refresh, log: writeLog }),
    HollwareOps: createOpsEntrypoint({
      sites,
      siteKeys: registry.keys,
      refresh,
      handlers: handlers.all,
      mcp,
      clock,
      log: writeLog,
    }),
  }
}
