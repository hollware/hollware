import { newId } from '@hollware/core'
import { and, desc, eq, isNotNull, isNull, lte, ne, or, sql, type SQLWrapper } from 'drizzle-orm'
import type { Db } from './d1.ts'
import { deliveries, outbox, reviewAgentRuns, sites } from './site-schema.ts'
import { listsOf, oneOf } from './lists.ts'
import { valuesOf } from './statements.ts'

export type DispatchState = (typeof outbox.$inferSelect)['state']

export interface StoredEvent {
  readonly id: string
  readonly kind: string
  readonly payload: string
  readonly state: DispatchState
  readonly generation: number
  readonly dispatch: number | null
}

export interface EventRef {
  readonly abandon?: boolean
  readonly id: string
  readonly generation: number
}

const eventOf = (db: Db, site: string, id: string, version?: number) =>
  db
    .select()
    .from(outbox)
    .where(and(eq(outbox.siteId, site), eq(outbox.id, id), holding(site, version)))
    .limit(1)

const reachedOf = (db: Db, site: string, eventId: string) =>
  db
    .select({ subscriber: deliveries.subscriber })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.siteId, site),
        eq(deliveries.eventId, eventId),
        isNotNull(deliveries.deliveredAt),
      ),
    )

export async function findEvent(
  db: Db,
  site: string,
  id: string,
  version?: number,
): Promise<StoredEvent | null> {
  const [row] = await eventOf(db, site, id, version)
  return row ?? null
}

export async function dispatchOf(db: Db, site: string, id: string, version?: number) {
  const [[row], reached] = await db.batch([eventOf(db, site, id, version), reachedOf(db, site, id)])
  return { event: row ?? null, reached: new Set(reached.map((one) => one.subscriber)) }
}

export async function unsentEvents(db: Db, site: string, before: string, limit = 100) {
  const rows = await db
    .select({ id: outbox.id, generation: outbox.generation, abandon: outbox.abandon })
    .from(outbox)
    .where(and(eq(outbox.siteId, site), eq(outbox.state, 'pending'), lte(outbox.createdAt, before)))
    .orderBy(outbox.createdAt)
    .limit(limit)
  return rows.map(({ abandon, ...ref }) => (abandon ? { ...ref, abandon } : ref))
}

const OPEN = ['pending', 'queued'] as const

function at(site: string, event: EventRef, settle = false) {
  return and(
    eq(outbox.siteId, site),
    eq(outbox.id, event.id),
    settle
      ? sql`${event.generation} between coalesce(${outbox.dispatch},${outbox.generation}) and ${outbox.generation}`
      : eq(outbox.generation, event.generation),
  )
}

function holding(site: string, version: number | undefined) {
  return version === undefined
    ? undefined
    : sql`coalesce((select ${sites.version} from ${sites} where ${eq(sites.id, site)}), 0) <= ${version}`
}

function tried(site: string, event: string, ...where: SQLWrapper[]) {
  return sql`exists (select 1 from ${deliveries} where ${and(
    eq(deliveries.siteId, site),
    eq(deliveries.eventId, event),
    ...where,
  )})`
}

function delivered(site: string, event: string, subscriber: SQLWrapper) {
  return tried(
    site,
    event,
    eq(deliveries.subscriber, subscriber),
    isNotNull(deliveries.deliveredAt),
  )
}

function undelivered(site: string, event: string, subscribers: readonly string[]) {
  const lists = listsOf(subscribers).map(
    (list) =>
      sql`exists (select 1 from json_each(${list}) as "s" where not ${delivered(site, event, sql`"s"."value"`)})`,
  )
  return sql`(${sql.join(lists, sql` or `)})`
}

export async function markSent(db: Db, site: string, events: readonly EventRef[], now: string) {
  const [first, ...rest] = events.map((event) =>
    db
      .update(outbox)
      .set({ state: 'queued', sentAt: now, updatedAt: now })
      .where(and(at(site, event), eq(outbox.state, 'pending')))
      .returning({ id: outbox.id }),
  )
  if (first === undefined) return 0
  const moved = await db.batch([first, ...rest])
  return moved.reduce((count, rows) => count + rows.length, 0)
}

export function pendEvent(db: Db, site: string, event: EventRef, now: string) {
  return db
    .update(outbox)
    .set({
      state: 'pending',
      dispatch: sql`coalesce(${outbox.dispatch},${outbox.generation})`,
      abandon: event.abandon ? true : outbox.abandon,
      sentAt: null,
      updatedAt: now,
      generation: sql`${outbox.generation} + 1`,
    })
    .where(
      and(
        eq(outbox.siteId, site),
        eq(outbox.id, event.id),
        event.abandon
          ? sql`${event.generation} between coalesce(${outbox.dispatch},${outbox.generation}) and ${outbox.generation} and (not ${outbox.abandon} or ${event.generation}=${outbox.generation})`
          : eq(outbox.generation, event.generation),
        or(eq(outbox.state, 'queued'), eq(outbox.state, 'pending')),
      ),
    )
}

function done(
  db: Db,
  site: string,
  event: EventRef,
  now: string,
  ...from: (SQLWrapper | undefined)[]
) {
  return db
    .update(outbox)
    .set({
      state: 'delivered',
      sentAt: sql`coalesce(${outbox.sentAt}, ${now})`,
      abandonedAt: null,
      updatedAt: now,
    })
    .where(and(at(site, event, true), ...from))
    .returning({ id: outbox.id })
}

export type Completed = 'delivered' | 'recovered' | null

export async function completeEvent(
  db: Db,
  site: string,
  event: EventRef,
  now: string,
  version?: number,
): Promise<Completed> {
  const held = holding(site, version)
  const [recovered, completed] = await db.batch([
    done(db, site, event, now, eq(outbox.state, 'abandoned'), held),
    done(db, site, event, now, oneOf(outbox.state, OPEN), held),
  ])
  if (recovered.length > 0) return 'recovered'
  return completed.length > 0 ? 'delivered' : null
}

export type Settled = 'abandoned' | Completed

export async function abandonEvent(
  db: Db,
  site: string,
  event: EventRef,
  now: string,
  wanted: { readonly subscribers: readonly string[]; readonly agents: readonly string[] },
  version?: number,
): Promise<Settled> {
  const held = holding(site, version)
  const open = and(at(site, event, true), oneOf(outbox.state, OPEN), held)
  const missing = undelivered(site, event.id, wanted.subscribers)
  const settled = await db.batch([
    done(db, site, event, now, eq(outbox.state, 'abandoned'), held, sql`not ${missing}`),
    ...wanted.agents.map((agent) =>
      db
        .insert(reviewAgentRuns)
        .select(
          sql`select ${valuesOf(reviewAgentRuns, {
            id: newId('rar'),
            siteId: site,
            reviewId: sql`json_extract(${outbox.payload}, '$.review.id')`,
            agent,
            status: 'failed',
            createdAt: now,
            updatedAt: now,
          })} from ${outbox} where ${and(open, missing, eq(outbox.kind, 'review.requested'), sql`not ${delivered(site, event.id, sql`${`agent:${agent}`}`)}`)}`,
        )
        .onConflictDoUpdate({
          target: [reviewAgentRuns.reviewId, reviewAgentRuns.agent],
          set: { status: 'failed', updatedAt: now },
          setWhere: and(eq(reviewAgentRuns.siteId, site), eq(reviewAgentRuns.status, 'queued')),
        })
        .returning({ id: reviewAgentRuns.id }),
    ),
    db
      .update(outbox)
      .set({ state: 'abandoned', abandonedAt: now, updatedAt: now })
      .where(and(open, missing))
      .returning({ id: outbox.id }),
    done(db, site, event, now, open, sql`not ${missing}`),
  ])
  if (settled[0].length > 0) return 'recovered'
  if ((settled.at(-2)?.length ?? 0) > 0) return 'abandoned'
  return (settled.at(-1)?.length ?? 0) > 0 ? 'delivered' : null
}

export async function sendAgain(db: Db, site: string, id: string, now: string) {
  const [row] = await db
    .update(outbox)
    .set({
      state: 'pending',
      dispatch: null,
      abandon: false,
      abandonedAt: null,
      sentAt: null,
      updatedAt: now,
      generation: sql`${outbox.generation} + 1`,
    })
    .where(
      and(
        eq(outbox.siteId, site),
        eq(outbox.id, id),
        ne(outbox.state, 'delivered'),
        or(eq(outbox.state, 'abandoned'), tried(site, id, isNull(deliveries.deliveredAt))),
      ),
    )
    .returning({ id: outbox.id, generation: outbox.generation })
  return row
}

export interface FailedDelivery {
  readonly event: string
  readonly kind: string
  readonly payload: string
  readonly subscriber: string
  readonly attempts: number
  readonly lastError: string | null
  readonly triedAt: string
  readonly abandonedAt: string | null
}

export async function failedDeliveries(
  db: Db,
  site: string,
  limit: number,
): Promise<FailedDelivery[]> {
  const triedAt = sql<string>`coalesce(${deliveries.updatedAt}, ${outbox.updatedAt})`
  return db
    .select({
      event: outbox.id,
      kind: outbox.kind,
      payload: outbox.payload,
      subscriber: sql<string>`coalesce(${deliveries.subscriber}, '')`,
      attempts: sql<number>`coalesce(${deliveries.attempts}, 0)`,
      lastError: deliveries.lastError,
      triedAt,
      abandonedAt: outbox.abandonedAt,
    })
    .from(outbox)
    .leftJoin(
      deliveries,
      and(
        eq(deliveries.eventId, outbox.id),
        eq(deliveries.siteId, outbox.siteId),
        isNull(deliveries.deliveredAt),
      ),
    )
    .where(
      and(
        eq(outbox.siteId, site),
        ne(outbox.state, 'delivered'),
        or(isNotNull(deliveries.id), eq(outbox.state, 'abandoned')),
      ),
    )
    .orderBy(desc(triedAt), desc(outbox.id), desc(deliveries.id))
    .limit(limit)
}

export async function deliveredTo(db: Db, site: string, eventId: string): Promise<Set<string>> {
  return new Set((await reachedOf(db, site, eventId)).map((row) => row.subscriber))
}

export async function recordAttempt(
  db: Db,
  input: {
    readonly site: string
    readonly eventId: string
    readonly generation: number
    readonly subscriber: string
    readonly now: string
    readonly error: string | null
    readonly open?: boolean
    readonly version?: number
  },
) {
  const { site, eventId, now, error } = input
  const open = input.open
    ? sql` AND state IN ('pending', 'queued') AND ${holding(site, input.version) ?? sql`1`}`
    : sql``
  const written = await db.run(
    sql`INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, last_error, created_at, updated_at)
      SELECT ${newId('dlv')}, ${site}, ${eventId}, ${input.subscriber}, 1, ${error === null ? now : null}, ${error}, ${now}, ${now}
      WHERE EXISTS (SELECT 1 FROM outbox WHERE site_id = ${site} AND id = ${eventId} AND ${input.generation} BETWEEN coalesce(dispatch,generation) AND generation${open})
      ON CONFLICT (event_id, subscriber) DO UPDATE SET attempts = attempts + 1, delivered_at = excluded.delivered_at,
        last_error = excluded.last_error, updated_at = excluded.updated_at
      WHERE delivered_at IS NULL`,
  )
  return written.meta.changes > 0
}
