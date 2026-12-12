import { DurableObject } from 'cloudflare:workers'

import { createAuditLog } from '../audit/log.ts'
import type { D1Like } from '../db/d1.ts'
import { createSiteStore, type SiteContent } from '../db/store.ts'
import { runDueActivations } from '../schedule/run.ts'
import { activatorsOf } from '../schedule/standing.ts'
import { migrateSite } from './migrate.ts'
import { executeIn, sqlStorageD1, type Executed, type Statement } from './sql.ts'

export interface SiteRow {
  readonly id: string
  readonly definition: string | null
  readonly version: number
  readonly deletedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export class SiteStore extends DurableObject<unknown> {
  readonly #db: D1Like

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env)
    this.#db = sqlStorageD1(ctx.storage)
    void ctx.blockConcurrencyWhile(() => migrateSite(ctx.storage))
  }

  #site(): string | null {
    const [row] = this.ctx.storage.sql.exec<{ id: string }>('SELECT id FROM sites').toArray()
    return row?.id ?? null
  }

  async putSite(row: SiteRow): Promise<void> {
    const held = this.#site()
    if (held !== null && held !== row.id) {
      throw new Error(`The store of the site ${held} is asked to hold the site ${row.id}`)
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO sites (id, definition, version, deleted_at, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT (id) DO UPDATE SET definition = ?2, version = ?3, deleted_at = ?4, updated_at = ?6`,
      row.id,
      row.definition,
      row.version,
      row.deletedAt,
      row.createdAt,
      row.updatedAt,
    )
  }

  async run(statements: readonly Statement[]): Promise<readonly Executed[]> {
    if (this.#site() === null) throw new Error('The store of no site is asked to run statements')
    return executeIn(this.ctx.storage, statements)
  }

  async call(method: string, args: readonly unknown[], now: string): Promise<unknown> {
    const held = this.#site()
    if (held === null || args[0] !== held) {
      throw new Error(`The store of the site ${held ?? 'none'} is asked about ${String(args[0])}`)
    }
    const store = createSiteStore(this.#db, { clock: { now: () => new Date(now) } })
    const run: unknown = store[method as keyof SiteContent]
    if (typeof run !== 'function') throw new Error(`The store of a site has no ${method}`)
    const answer: unknown = await run(...args)
    if (ARMING.has(method)) await this.#arm(store, held)
    return answer
  }

  async #arm(store: SiteContent, site: string): Promise<void> {
    const next = await store.nextActivationAt(site)
    if (next === null) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(Date.parse(next))
  }

  override async alarm(): Promise<void> {
    const site = this.#site()
    if (site === null) return
    const store = createSiteStore(this.#db)
    const control = controlOf(this.env)
    const clock = { now: () => new Date() }
    const log = (entry: object) => console.log(JSON.stringify(entry))
    await runDueActivations({
      site: { key: site, audit: { ipAddresses: 'off', retentionDays: null } },
      store,
      clock,
      activators: () => activatorsOf(control, site),
      log,
      audit: (actor, requestId) =>
        createAuditLog({
          db: control,
          actor,
          requestId,
          address: null,
          master: undefined,
          now: clock.now,
          log,
        }),
    })
    await this.#arm(store, site)
  }
}

const ARMING = new Set([
  'scheduleActivation',
  'cancelActivation',
  'runDueActivations',
  'abandonChangeset',
])

function controlOf(env: unknown): D1Database {
  const db: unknown = typeof env === 'object' && env !== null ? Reflect.get(env, 'DB') : undefined
  if (typeof db !== 'object' || db === null || !('prepare' in db)) {
    throw new Error('The store of a site runs its activations with no DB binding')
  }
  return db as D1Database
}
