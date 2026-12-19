import { newId } from '@hollware/core'
import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm'
import type { Db } from './d1.ts'
import { deliveries, outbox } from './site-schema.ts'
import { oneOf } from './lists.ts'

export interface StoredEvent {
  readonly id: string
  readonly kind: string
  readonly payload: string
  readonly abandonedAt: string | null
  readonly generation: number
}

export async function findEvent(db: Db, site: string, id: string): Promise<StoredEvent | null> {
  const [row] = await db
    .select({
      id: outbox.id,
      kind: outbox.kind,
      payload: outbox.payload,
      abandonedAt: outbox.abandonedAt,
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
    .where(and(eq(outbox.siteId, site), isNull(outbox.sentAt), lte(outbox.createdAt, before)))
    .orderBy(outbox.createdAt)
    .limit(limit)
}

export async function markSent(
  db: Db,
  site: string,
  events: readonly { readonly id: string; readonly generation: number }[],
  now: string,
) {
  const rows = await db
    .update(outbox)
    .set({ sentAt: now, updatedAt: now })
    .where(
      and(
        eq(outbox.siteId, site),
        oneOf(
          sql`${outbox.id} || ' ' || ${outbox.generation}`,
          events.map(({ id, generation }) => `${id} ${generation}`),
        ),
        isNull(outbox.sentAt),
      ),
    )
    .returning({ id: outbox.id })
  return rows.length
}

const undelivered = sql`exists (select 1 from ${deliveries} where ${deliveries.eventId} = ${outbox.id} and ${deliveries.siteId} = ${outbox.siteId} and ${deliveries.deliveredAt} is null)`

export async function abandonEvent(
  db: Db,
  site: string,
  id: string,
  generation: number,
  now: string,
) {
  const rows = await db
    .update(outbox)
    .set({ abandonedAt: now, updatedAt: now })
    .where(
      and(
        eq(outbox.siteId, site),
        eq(outbox.id, id),
        eq(outbox.generation, generation),
        isNull(outbox.abandonedAt),
        undelivered,
      ),
    )
    .returning({ id: outbox.id })
  return rows.length > 0
}

export async function sendAgain(db: Db, site: string, id: string, now: string) {
  const [row] = await db
    .update(outbox)
    .set({
      abandonedAt: null,
      sentAt: null,
      updatedAt: now,
      generation: sql`${outbox.generation} + 1`,
    })
    .where(and(eq(outbox.siteId, site), eq(outbox.id, id), undelivered))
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
  return db
    .select({
      event: deliveries.eventId,
      kind: outbox.kind,
      payload: outbox.payload,
      subscriber: deliveries.subscriber,
      attempts: deliveries.attempts,
      lastError: deliveries.lastError,
      triedAt: deliveries.updatedAt,
      abandonedAt: outbox.abandonedAt,
    })
    .from(deliveries)
    .innerJoin(outbox, and(eq(outbox.id, deliveries.eventId), eq(outbox.siteId, deliveries.siteId)))
    .where(and(eq(deliveries.siteId, site), isNull(deliveries.deliveredAt)))
    .orderBy(desc(deliveries.updatedAt), desc(deliveries.id))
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
