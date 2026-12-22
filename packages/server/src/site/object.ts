import { HollwareError, type ErrorCode } from '@hollware/core'
import { DurableObject } from 'cloudflare:workers'

import { connect, type D1Like } from '../db/d1.ts'
import type { EventRef } from '../db/events.ts'
import { archivedRefusal, unreachableRefusal } from '../db/errors.ts'
import { createSiteStore, type SiteContent } from '../db/store.ts'
import type { GrantUsage } from '../db/refusals.ts'
import type { Clock, OperationStamp } from '../ports.ts'
import { Transient } from '../ports.ts'
import { migrateSite } from './migrate.ts'
import type { Reach } from './reach.ts'
import { d1Over, executeIn, runIn, type Executed, type Statement } from './sql.ts'

interface SiteStoreEnv {
  readonly DB: D1Database
}

interface SiteRow {
  readonly id: string
  readonly definition: string | null
  readonly version: number
  readonly deleted_at: string | null
  readonly created_at: string
  readonly updated_at: string
}

export type Answer =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false
      readonly refused: {
        readonly code: ErrorCode
        readonly message: string
        readonly fix: string
        readonly transient?: boolean
      }
    }

const READ = /^\s*select\b/i

const systemClock: Clock = { now: () => new Date() }

export class SiteStore extends DurableObject<SiteStoreEnv> {
  readonly #db: D1Like
  clock: Clock = systemClock
  #reach: Reach | null = null

  constructor(ctx: DurableObjectState, env: SiteStoreEnv) {
    super(ctx, env)
    this.#db = d1Over((statements) => this.#execute(statements))
    void ctx.blockConcurrencyWhile(() => migrateSite(ctx.storage))
  }

  async #hold(site: unknown): Promise<string> {
    if (typeof site !== 'string') throw new Error('The store of a site is asked about no site')
    const { name } = this.ctx.id
    if (name !== undefined && name !== site) {
      throw new Error(`The store named ${name} is asked about the site ${site}`)
    }
    const [held] = this.ctx.storage.sql
      .exec<{ id: string; definition: string | null }>('SELECT id, definition FROM sites')
      .toArray()
    if (held !== undefined && held.id !== site) {
      throw new Error(`The store of the site ${held.id} is asked about ${site}`)
    }
    if (held !== undefined && held.definition !== null) return site
    const row = await this.env.DB.prepare(
      'SELECT id, definition, version, deleted_at, created_at, updated_at FROM sites WHERE id = ?1',
    )
      .bind(site)
      .first<SiteRow>()
    if (row === null) throw new Error(`There is no site ${site} for its store to hold`)
    this.ctx.storage.sql.exec(
      `INSERT INTO sites (id, definition, version, deleted_at, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT (id) DO UPDATE SET definition = ?2, version = ?3, deleted_at = ?4, updated_at = ?6
        WHERE sites.definition IS NULL`,
      row.id,
      row.definition,
      row.version,
      row.deleted_at,
      row.created_at,
      row.updated_at,
    )
    return site
  }

  async deferEvent(site: string, event: EventRef, now: string, abandon: boolean): Promise<boolean> {
    if (this.ctx.id.name !== undefined && this.ctx.id.name !== site)
      throw new Error('The event belongs to another site')
    const { pendEvent, findEvent } = await import('../db/events.ts')
    const db = connect(this.#db)
    const row = await findEvent(db, site, event.id)
    if (row?.state === 'abandoned')
      return (
        event.generation >= (row.dispatch ?? row.generation) &&
        event.generation <= row.generation &&
        this.ctx.storage.sql
          .exec('SELECT 1 FROM sites WHERE id = ?1 AND deleted_at IS NULL', site)
          .toArray().length > 0
      )
    await pendEvent(db, site, { ...event, abandon }, now)
    return false
  }

  async wake(site: string): Promise<void> {
    await this.#hold(site)
    const now = Date.now()
    const [due] = this.ctx.storage.sql
      .exec<{ at: string }>(
        "SELECT min(coalesce(next_run_at, '')) AS at FROM jobs WHERE state = 'running' HAVING count(*) > 0",
      )
      .toArray()
    const owed = (await import('../versions/copy.ts')).owedAt(this.ctx.storage, new Date(now))
    const job = due === undefined ? null : Math.max(due.at === '' ? now : Date.parse(due.at), now)
    const at = job === null ? owed : owed === null ? job : Math.min(job, owed)
    if (at === null) return
    const armed = await this.ctx.storage.getAlarm()
    if (armed === null || armed > at) await this.ctx.storage.setAlarm(at)
  }

  override async alarm(): Promise<void> {
    const { jobStep } = await import('./jobs.ts')
    const next = await jobStep(this.ctx.storage, this.env.DB, new Date())
    if (next !== null) await this.ctx.storage.setAlarm(next)
  }

  async run(site: string, statements: readonly Statement[]): Promise<readonly Executed[]> {
    await this.#hold(site)
    return this.#execute(statements)
  }

  async #execute(statements: readonly Statement[]): Promise<readonly Executed[]> {
    const { storage } = this.ctx
    if (!statements.some(({ query }) => !READ.test(query))) return executeIn(storage, statements)
    this.#reach ??= new (await import('./reach.ts')).Reach()
    return this.#reach.kept(storage, () => runIn(storage, statements))
  }

  async call(
    method: string,
    args: readonly unknown[],
    now: string,
    operation?: OperationStamp,
  ): Promise<Answer> {
    const site = await this.#hold(args[0])
    const db =
      operation === undefined
        ? this.#db
        : d1Over(
            (await import('./stamp.ts')).stamped(
              (statements) => this.#execute(statements),
              site,
              operation,
              () => this.clock.now().toISOString(),
            ),
          )
    const store = createSiteStore(db, { clock: { now: () => new Date(now) } })
    const [name = '', looked] = method.split('.')
    const lookup =
      name === 'lookup' && looked !== undefined
        ? store.lookup(String(args[0]), typeof args[1] === 'string' ? args[1] : null)
        : null
    const run: unknown =
      lookup === null
        ? store[method as keyof SiteContent]
        : lookup[looked as keyof typeof lookup]?.bind(lookup)
    if (typeof run !== 'function') throw new Error(`The store of a site has no ${method}`)
    try {
      return { ok: true, value: await run(...(lookup === null ? args : args.slice(2))) }
    } catch (error) {
      const refusal =
        error instanceof HollwareError
          ? error
          : (archivedRefusal(error) ??
            unreachableRefusal(error) ??
            (await import('../db/refusals.ts')).refusalOf(error, operation?.grant, (id) =>
              this.ctx.storage.sql
                .exec<GrantUsage>(
                  'SELECT used_operations, used_revisions, used_bytes, max_operations, max_revisions, max_bytes FROM grants WHERE id = ?1',
                  id,
                )
                .toArray()
                .at(0),
            ))
      if (refusal === null) throw error
      return {
        ok: false,
        refused: {
          code: refusal.code,
          message: refusal.message,
          fix: refusal.fix,
          transient: refusal instanceof Transient,
        },
      }
    }
  }
}
