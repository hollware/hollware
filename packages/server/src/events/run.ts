import { chunk } from '../db/chunks.ts'
import type { Db } from '../db/d1.ts'
import { abandonEvent, completeEvent, findEvent, markSent, type EventRef } from '../db/events.ts'
import type { Clock } from '../ports.ts'
import { deliverEvent, holds, wantedBy, type DeliveryDeps } from './deliver.ts'

export type { EventRef }

const QUEUE_BATCH = 100

type Finished = 'delivered' | 'gone' | 'retry' | 'moved'

async function finish(deps: DeliveryDeps, event: EventRef): Promise<Finished> {
  const result = await deliverEvent(deps, event.id, event.generation)
  if (result === null) return 'gone'
  if (result === 'moved') return 'moved'
  if (result.failed.length > 0) return 'retry'
  const completed = await completeEvent(
    deps.db,
    deps.site.key,
    event,
    deps.clock.now().toISOString(),
    deps.version,
  )
  if (completed === 'recovered') await deps.recovered?.(event)
  return completed !== null ? 'delivered' : (await holds(deps)) ? 'gone' : 'moved'
}

/** A message of the events Queue: the site, the id of an outbox row and the dispatch it is. */
export interface EventMessage {
  readonly site: string
  readonly id: string
  readonly generation?: number
  readonly abandon?: boolean
  readonly deferredAt?: string
}

export interface EventQueue {
  sendBatch(
    messages: Iterable<{ readonly body: EventMessage; readonly delaySeconds?: number }>,
  ): Promise<unknown>
}

export async function enqueue(input: {
  readonly queue: EventQueue | undefined
  readonly db: Db
  readonly site: string
  readonly events: readonly EventRef[]
  readonly clock: Clock
}): Promise<number> {
  let marked = 0
  for (const events of input.queue === undefined ? [] : chunk(input.events, QUEUE_BATCH)) {
    await input.queue?.sendBatch(events.map((event) => ({ body: { site: input.site, ...event } })))
    marked += await markSent(input.db, input.site, events, input.clock.now().toISOString())
  }
  return marked
}

const LATE_DELAY_SECONDS = 60

export async function sendLater(
  queue: EventQueue | undefined,
  messages: readonly EventDelivery[],
  abandon: boolean,
): Promise<void> {
  if (messages.length === 0) return
  const sent =
    queue !== undefined &&
    (await queue
      .sendBatch(
        messages.flatMap(({ body }) =>
          isEventMessage(body)
            ? [{ body: abandon ? { ...body, abandon } : body, delaySeconds: LATE_DELAY_SECONDS }]
            : [],
        ),
      )
      .then(
        () => true,
        () => false,
      ))
  for (const message of messages) {
    if (sent) message.ack()
    else message.retry()
  }
}

export async function sweepOutbox(input: {
  readonly gaveUp?: (site: DeliveryDeps['site'], event: EventRef) => Promise<void>
  readonly queue: EventQueue | undefined
  readonly deps: DeliveryDeps
  readonly events: readonly EventRef[]
}): Promise<{ readonly swept: number }> {
  const { deps, queue, events } = input
  if (queue !== undefined) {
    return {
      swept: await enqueue({ queue, db: deps.db, site: deps.site.key, events, clock: deps.clock }),
    }
  }
  let swept = 0
  for (const event of events) {
    const finished = event.abandon
      ? await settle(deps, event, input.gaveUp ?? (async () => {}))
      : await finish(deps, event)
    if (finished === 'moved') break
    if (finished === 'delivered') swept += 1
  }
  return { swept }
}

export interface EventDelivery {
  readonly body: unknown
  ack(): void
  retry(): void
}

export function isEventMessage(body: unknown): body is EventMessage {
  if (typeof body !== 'object' || body === null) return false
  const {
    site,
    id,
    generation = 0,
    abandon = false,
    deferredAt,
  }: Partial<Record<string, unknown>> = body
  return (
    typeof site === 'string' &&
    typeof id === 'string' &&
    Number.isSafeInteger(generation) &&
    Number(generation) >= 0 &&
    typeof abandon === 'boolean' &&
    (deferredAt === undefined ||
      (typeof deferredAt === 'string' && Number.isFinite(Date.parse(deferredAt))))
  )
}

export type Standing = (site: string) => Promise<DeliveryDeps | 'wait' | null>

async function settle(
  deps: DeliveryDeps,
  event: EventRef,
  gaveUp: (site: DeliveryDeps['site'], event: EventRef) => Promise<void>,
) {
  const stored = await findEvent(deps.db, deps.site.key, event.id)
  if (!(await holds(deps))) return 'moved'
  const settled =
    stored &&
    (await abandonEvent(
      deps.db,
      deps.site.key,
      event,
      deps.clock.now().toISOString(),
      wantedBy(deps, JSON.parse(stored.payload)),
      deps.version,
    ))
  if (settled === 'abandoned') await gaveUp(deps.site, event)
  if (settled === 'recovered') await deps.recovered?.(event)
  return settled || (await holds(deps)) ? 'gone' : 'moved'
}

export async function consumeEvents(
  messages: readonly EventDelivery[],
  standing: Standing,
  failed: (event: EventMessage, error: unknown) => void,
  gaveUp: (site: DeliveryDeps['site'], event: EventRef) => Promise<void>,
  dead = false,
  unlisted?: (event: EventMessage) => Promise<string | null>,
): Promise<EventDelivery[]> {
  const later: EventDelivery[] = []
  for (const message of messages) {
    const { body } = message
    const deps = isEventMessage(body) ? await standing(body.site) : null
    if (deps === 'wait') {
      later.push(message)
      continue
    }
    if (deps === null || !isEventMessage(body)) {
      if (isEventMessage(body) && unlisted) {
        try {
          const deferredAt = await unlisted(body)
          if (deferredAt !== null) {
            later.push({
              body: { ...body, deferredAt },
              ack: () => message.ack(),
              retry: () => message.retry(),
            })
            continue
          }
        } catch (error) {
          failed(body, error)
          message.retry()
          continue
        }
      }
      message.ack()
      continue
    }
    const event = { id: body.id, generation: body.generation ?? 0 }
    const verdict = await (
      dead || body.abandon === true ? settle(deps, event, gaveUp) : finish(deps, event)
    ).catch((error: unknown) => {
      failed(body, error)
      return 'retry'
    })
    if (verdict === 'moved') later.push(message)
    else if (verdict === 'retry') message.retry()
    else message.ack()
  }
  return later
}

export function isDeadLetters(queue: string | undefined): boolean {
  return queue?.endsWith('-dlq') === true
}
