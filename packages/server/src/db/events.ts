import { newId } from '@hollware/core'
import { and, desc, eq, isNotNull, isNull, lte, ne, or, sql, type SQLWrapper } from 'drizzle-orm'
import type { Db } from './d1.ts'
import { deliveries, outbox, reviewAgentRuns } from './site-schema.ts'
import { listsOf, oneOf } from './lists.ts'
import { valuesOf } from './statements.ts'

export type DispatchState = (typeof outbox.$inferSelect)['state']

export interface StoredEvent {
  readonly id: string
  readonly kind: string
  readonly payload: string
  readonly state: DispatchState
  readonly generation: number
}

export interface EventRef {
  readonly id: string
  readonly generation: number
}

export async function findEvent(db: Db, site: string, id: string): Promise<StoredEvent | null> {
  const [row] = await db
    .select()
    .from(outbox)
    .where(and(eq(outbox.siteId, site), eq(outbox.id, id)))
    .limit(1)
  return row ?? null
}

export function unsentEvents(db: Db, site: string, before: string, limit = 100) {
  return db
    .select({ id: outbox.id, generation: outbox.generation })
    .from(outbox)
    .where(and(eq(outbox.siteId, site), eq(outbox.state, 'pending'), lte(outbox.createdAt, before)))
    .orderBy(outbox.createdAt)
    .limit(limit)
}

const OPEN = ['pending', 'queued'] as const

function at(site: string, event: EventRef) {
  return and(
    eq(outbox.siteId, site),
    eq(outbox.id, event.id),
    eq(outbox.generation, event.generation),
  )
}

function givenUp(site: string, event: EventRef) {
  return and(at(site, event), eq(outbox.state, 'abandoned'), eq(outbox.kind, 'review.requested'))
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

function done(db: Db, site: string, event: EventRef, now: string, ...from: SQLWrapper[]) {
  return db
    .update(outbox)
    .set({
      state: 'delivered',
      sentAt: sql`coalesce(${outbox.sentAt}, ${now})`,
      abandonedAt: null,
      updatedAt: now,
    })
    .where(and(at(site, event), ...from))
    .returning({ id: outbox.id })
}

export type Completed = 'delivered' | 'recovered' | null

export async function completeEvent(
  db: Db,
  site: string,
  event: EventRef,
  now: string,
): Promise<Completed> {
  const [, recovered, completed] = await db.batch([
    db
      .update(reviewAgentRuns)
      .set({ status: 'queued', updatedAt: now })
      .where(
        and(
          eq(reviewAgentRuns.siteId, site),
          eq(reviewAgentRuns.status, 'failed'),
          eq(
            reviewAgentRuns.reviewId,
            sql`(select json_extract(${outbox.payload}, '$.review.id') from ${outbox} where ${givenUp(site, event)})`,
          ),
          delivered(site, event.id, sql`'agent:' || ${reviewAgentRuns.agent}`),
        ),
      ),
    done(db, site, event, now, eq(outbox.state, 'abandoned')),
    done(db, site, event, now, oneOf(outbox.state, OPEN)),
  ])
  if (recovered.length > 0) return 'recovered'
  return completed.length > 0 ? 'delivered' : null
}

export type Settled = 'abandoned' | 'delivered' | null

export async function abandonEvent(
  db: Db,
  site: string,
  event: EventRef,
  now: string,
  wanted: { readonly subscribers: readonly string[]; readonly agents: readonly string[] },
): Promise<Settled> {
  const open = and(at(site, event), oneOf(outbox.state, OPEN))
  const missing = undelivered(site, event.id, wanted.subscribers)
  const [abandoned, completed] = await db.batch([
    db
      .update(outbox)
      .set({ state: 'abandoned', abandonedAt: now, updatedAt: now })
      .where(and(open, missing))
      .returning({ id: outbox.id }),
    done(db, site, event, now, oneOf(outbox.state, OPEN), sql`not ${missing}`),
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
          })} from ${outbox} where ${and(givenUp(site, event), sql`not ${delivered(site, event.id, sql`${`agent:${agent}`}`)}`)}`,
        )
        .onConflictDoUpdate({
          target: [reviewAgentRuns.reviewId, reviewAgentRuns.agent],
          set: { status: 'failed', updatedAt: now },
          setWhere: and(eq(reviewAgentRuns.siteId, site), eq(reviewAgentRuns.status, 'queued')),
        }),
    ),
  ])
  if (abandoned.length > 0) return 'abandoned'
  return completed.length > 0 ? 'delivered' : null
}

export async function sendAgain(db: Db, site: string, id: string, now: string) {
  const [row] = await db
    .update(outbox)
    .set({
      state: 'pending',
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
  const rows = await db
    .select({ subscriber: deliveries.subscriber })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.siteId, site),
        eq(deliveries.eventId, eventId),
        isNotNull(deliveries.deliveredAt),
      ),
    )
  return new Set(rows.map((row) => row.subscriber))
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
  },
) {
  const { site, eventId, now, error } = input
  const written = await db.run(
    sql`INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, last_error, created_at, updated_at)
      SELECT ${newId('dlv')}, ${site}, ${eventId}, ${input.subscriber}, 1, ${error === null ? now : null}, ${error}, ${now}, ${now}
      WHERE EXISTS (SELECT 1 FROM outbox WHERE site_id = ${site} AND id = ${eventId} AND generation = ${input.generation})
      ON CONFLICT (event_id, subscriber) DO UPDATE SET attempts = attempts + 1, delivered_at = excluded.delivered_at,
        last_error = excluded.last_error, updated_at = excluded.updated_at
      WHERE delivered_at IS NULL`,
  )
  return written.meta.changes > 0
}
