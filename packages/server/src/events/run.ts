import { chunk } from '../db/chunks.ts'
import type { Db } from '../db/d1.ts'
import { abandonEvent, completeEvent, markSent, type EventRef } from '../db/events.ts'
import type { Clock } from '../ports.ts'
import { deliverEvent, type DeliveryDeps } from './deliver.ts'

export type { EventRef }

const QUEUE_BATCH = 100

async function finish(deps: DeliveryDeps, event: EventRef) {
  const result = await deliverEvent(deps, event.id, event.generation)
  if (result === null) return 0
  if (result.failed.length > 0) return null
  return completeEvent(deps.db, deps.site.key, event, deps.clock.now().toISOString())
}

/** A message of the events Queue: the site, the id of an outbox row and the dispatch it is. */
export interface EventMessage {
  readonly site: string
  readonly id: string
  readonly generation?: number
  readonly abandon?: boolean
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
  readonly queue: EventQueue | undefined
  readonly deps: DeliveryDeps
  readonly events: readonly EventRef[]
  readonly current: () => Promise<boolean>
}): Promise<{ readonly swept: number }> {
  const { deps, queue, events } = input
  if (queue !== undefined) {
    return {
      swept: await enqueue({ queue, db: deps.db, site: deps.site.key, events, clock: deps.clock }),
    }
  }
  let swept = 0
  for (const event of events) {
    if (!(await input.current())) break
    swept += (await finish(deps, event)) ?? 0
  }
  return { swept }
}

export interface EventDelivery {
  readonly body: unknown
  ack(): void
  retry(): void
}

export function isEventMessage(body: unknown): body is EventMessage {
  return (
    typeof body === 'object' &&
    body !== null &&
    'site' in body &&
    'id' in body &&
    typeof body.site === 'string' &&
    typeof body.id === 'string'
  )
}

export type Standing = (site: string) => Promise<DeliveryDeps | 'wait' | null>

export async function consumeEvents(
  messages: readonly EventDelivery[],
  standing: Standing,
  failed: (event: EventMessage, error: unknown) => void,
  gaveUp: (site: DeliveryDeps['site'], event: string) => Promise<void>,
  dead = false,
): Promise<EventDelivery[]> {
  const later: EventDelivery[] = []
  const abandon = async (deps: DeliveryDeps, event: EventMessage) => {
    const { id, generation = 0 } = event
    if (
      await abandonEvent(deps.db, event.site, { id, generation }, deps.clock.now().toISOString())
    ) {
      await gaveUp(deps.site, event.id)
    }
    return true
  }
  const deliver = (deps: DeliveryDeps, event: EventMessage) =>
    finish(deps, { id: event.id, generation: event.generation ?? 0 }).then(
      (completed) => completed !== null,
      (error: unknown) => {
        failed(event, error)
        return false
      },
    )
  for (const message of messages) {
    const { body } = message
    const deps = isEventMessage(body) ? await standing(body.site) : null
    if (deps === 'wait') later.push(message)
    else if (
      deps === null ||
      !isEventMessage(body) ||
      (await (dead || body.abandon === true ? abandon : deliver)(deps, body))
    )
      message.ack()
    else message.retry()
  }
  return later
}

export function isDeadLetters(queue: string | undefined): boolean {
  return queue?.endsWith('-dlq') === true
}
