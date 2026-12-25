import { creationOf } from '../structure/compiling.ts'
import type { ResolvedSite } from '@hollware/core'
import { analyticsSourcesOf } from '../analytics/env.ts'
import { grantSecretsOf, membersOf } from '../auth/members.ts'
import { backupsOf } from '../backup/run.ts'
import { connect } from '../db/d1.ts'
import { unsealable } from '../bounded.ts'
import { contentStore, siteDb } from '../site/content.ts'
import { atSite } from '../site/near.ts'
import { enqueue } from '../events/run.ts'
import type { HollwareEnv, RateLimiter } from '../index.ts'
import type { McpCall } from '../mcp/types.ts'
import { mediaOfEnv } from '../media/cloudflare.ts'
import type { Clock, Structure, WriteLimiter } from '../ports.ts'
import { previewGrantsOf } from '../preview/grants.ts'
import { semanticOfEnv } from '../semantic/cloudflare.ts'
import { newWebhookSecret, seal, unseal } from '../structure/seal.ts'
import { matchingSite, createSecretStore, createStructureStore } from '../structure/store.ts'
import type { EnqueueFailedLog } from './types.ts'

export interface OperationContextDeps {
  readonly clock: Clock
  readonly log: (entry: EnqueueFailedLog) => void
  readonly refresh?: (db: D1Database, options?: { readonly force?: boolean }) => Promise<void>
}

export type SharedContext = McpCall['context']

export function structureOf(
  deps: OperationContextDeps,
  env: HollwareEnv,
  executionCtx: Pick<ExecutionContext, 'waitUntil'>,
): Structure {
  const { DB: db, HOLLWARE_SECRET: master } = env
  return {
    store: createStructureStore(
      db,
      () => deps.clock.now(),
      (site) => siteDb(env, site),
    ),
    changed: async () => {
      await deps.refresh?.(db, { force: true })
    },
    wake: (site) => {
      const wake = () => atSite(env, site, (store) => store.wake(site))
      return wake().catch(wake)
    },
    place: (site) => {
      executionCtx.waitUntil(
        atSite(env, site, (store) => store.wake(site), true).catch(() => undefined),
      )
    },
    secrets: {
      make: async (site, name) => {
        if (master === undefined) return null
        const secret = newWebhookSecret()
        const sealed = await seal(master, secret, { site, name })
        await createSecretStore(db, () => deps.clock.now()).write(site, name, sealed)
        return secret
      },
    },
  }
}

function writesOf(limiter: RateLimiter | undefined): WriteLimiter | null {
  if (limiter === undefined) return null
  return { limit: async (key) => (await limiter.limit({ key })).success }
}

export async function operationContext(
  deps: OperationContextDeps,
  env: HollwareEnv,
  executionCtx: Pick<ExecutionContext, 'waitUntil'>,
  site: ResolvedSite,
  requestId: string,
): Promise<SharedContext> {
  const created = creationOf(site)
  if (created !== undefined) await matchingSite(env.DB, siteDb(env, site.key), site.key, created)
  const { clock, log } = deps
  const master = env.HOLLWARE_SECRET
  const place = (name: string) => ({ site: site.key, name })
  return {
    site,
    store: contentStore(env, { clock }),
    clock,
    notify: (ids) => {
      executionCtx.waitUntil(
        enqueue({
          queue: env.EVENTS,
          db: connect(siteDb(env, site.key)),
          site: site.key,
          events: ids.map((id) => ({ id, generation: 0 })),
          clock,
        }).catch((error: unknown) => {
          log({ kind: 'enqueue_failed', requestId, message: String(error) })
        }),
      )
    },
    semantic: semanticOfEnv(env),
    analytics: analyticsSourcesOf(env, () => clock.now()),
    structure: structureOf(deps, env, executionCtx),
    media: mediaOfEnv(env, siteDb(env, site.key)),
    backups: backupsOf(created, env),
    previews: previewGrantsOf(env.DB, clock, master),
    sealer: {
      seal: async (value, name) => seal(sealing(master), value, place(name)),
      unseal: async (sealed, name) => unseal(sealing(master), sealed, place(name)),
    },
    receipts: true,
    members: membersOf(env.DB),
    grants: grantSecretsOf(env.DB),
    writes: writesOf(env.HOLLWARE_WRITE_LIMIT),
  }
}

function sealing(master: string | undefined): string {
  if (master === undefined || master.length < 32) throw unsealable()
  return master
}
