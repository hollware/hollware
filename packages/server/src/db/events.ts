import { newId } from '@hollware/core'
import { and, desc, eq, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm'
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core'
import type { Db } from './d1.ts'
import { deliveries, outbox } from './site-schema.ts'
import { oneOf } from './lists.ts'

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
    .select({
      id: outbox.id,
      kind: outbox.kind,
      payload: outbox.payload,
      state: outbox.state,
      generation: outbox.generation,
    })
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

async function move(
  db: Db,
  site: string,
  events: readonly EventRef[],
  from: readonly DispatchState[],
  to: SQLiteUpdateSetSource<typeof outbox>,
) {
  const rows = await db
    .update(outbox)
    .set(to)
    .where(
      and(
        eq(outbox.siteId, site),
        oneOf(
          sql`${outbox.id} || ' ' || ${outbox.generation}`,
          events.map(({ id, generation }) => `${id} ${generation}`),
        ),
        oneOf(outbox.state, from),
      ),
    )
    .returning({ id: outbox.id })
  return rows.length
}

export function markSent(db: Db, site: string, events: readonly EventRef[], now: string) {
  return move(db, site, events, ['pending'], { state: 'queued', sentAt: now, updatedAt: now })
}

export function completeEvent(db: Db, site: string, event: EventRef, now: string) {
  return move(db, site, [event], [...OPEN, 'abandoned'], {
    state: 'delivered',
    sentAt: sql`coalesce(${outbox.sentAt}, ${now})`,
    abandonedAt: null,
    updatedAt: now,
  })
}

export async function abandonEvent(db: Db, site: string, event: EventRef, now: string) {
  return (
    (await move(db, site, [event], OPEN, {
      state: 'abandoned',
      abandonedAt: now,
      updatedAt: now,
    })) > 0
  )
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
    .where(and(eq(outbox.siteId, site), eq(outbox.id, id), ne(outbox.state, 'delivered')))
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
      and(eq(outbox.siteId, site), or(isNotNull(deliveries.id), eq(outbox.state, 'abandoned'))),
    )
    .orderBy(desc(triedAt), desc(outbox.id), desc(deliveries.id))
    .limit(limit)
}

export async function deliveredTo(db: Db, site: string, eventId: string): Promise<Set<string>> {
  const rows = await db
    .select({ subscriber: deliveries.subscriber, deliveredAt: deliveries.deliveredAt })
    .from(deliveries)
    .where(and(eq(deliveries.siteId, site), eq(deliveries.eventId, eventId)))
  return new Set(rows.filter((row) => row.deliveredAt !== null).map((row) => row.subscriber))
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
