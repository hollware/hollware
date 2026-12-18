import { chunk } from '../db/chunks.ts'
import type { Db } from '../db/d1.ts'
import { abandonEvent, markSent } from '../db/events.ts'
import type { Clock } from '../ports.ts'
import { deliverEvent, type DeliveryDeps } from './deliver.ts'

const QUEUE_BATCH = 100

/** A message of the events Queue: the site and the id of an outbox row. */
export interface EventMessage {
  readonly site: string
  readonly id: string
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
  readonly ids: readonly string[]
  readonly clock: Clock
}): Promise<void> {
  if (input.queue === undefined || input.ids.length === 0) return
  for (const ids of chunk(input.ids, QUEUE_BATCH)) {
    await input.queue.sendBatch(ids.map((id) => ({ body: { site: input.site, id } })))
    await markSent(input.db, input.site, ids, input.clock.now().toISOString())
  }
}

const LATE_DELAY_SECONDS = 60

export async function sendLater(
  queue: EventQueue | undefined,
  messages: readonly EventDelivery[],
): Promise<void> {
  if (messages.length === 0) return
  const sent =
    queue !== undefined &&
    (await queue
      .sendBatch(
        messages.flatMap(({ body }) =>
          isEventMessage(body) ? [{ body, delaySeconds: LATE_DELAY_SECONDS }] : [],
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
  readonly ids: readonly string[]
  readonly current: () => Promise<boolean>
}): Promise<{ readonly swept: number }> {
  const { deps, queue, ids } = input
  const now = deps.clock.now().toISOString()
  if (queue !== undefined) {
    await enqueue({ queue, db: deps.db, site: deps.site.key, ids, clock: deps.clock })
    return { swept: ids.length }
  }
  let swept = 0
  for (const id of ids) {
    if (!(await input.current())) break
    const result = await deliverEvent(deps, id)
    if (result.failed.length === 0) {
      await markSent(deps.db, deps.site.key, [id], now)
      swept += 1
    }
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

export async function consumeEvents(
  messages: readonly EventDelivery[],
  depsOf: (site: string) => DeliveryDeps | undefined,
  failed: (event: EventMessage, error: unknown) => void,
  moved: (site: string) => Promise<boolean>,
): Promise<EventDelivery[]> {
  const later: EventDelivery[] = []
  for (const message of messages) {
    const { body } = message
    if (isEventMessage(body) && (await moved(body.site))) {
      later.push(message)
      continue
    }
    const deps = isEventMessage(body) ? depsOf(body.site) : undefined
    if (!isEventMessage(body) || deps === undefined) {
      message.ack()
      continue
    }
    const delivered = await deliverEvent(deps, body.id).then(
      (result) => result.failed.length === 0,
      (error: unknown) => {
        failed(body, error)
        return false
      },
    )
    if (delivered) message.ack()
    else message.retry()
  }
  return later
}

export function isDeadLetters(queue: string | undefined): boolean {
  return queue?.endsWith('-dlq') === true
}

export async function abandonEvents(
  messages: readonly EventDelivery[],
  depsOf: (site: string) => DeliveryDeps | undefined,
  gaveUp: (site: DeliveryDeps['site'], event: string) => Promise<void>,
): Promise<void> {
  for (const message of messages) {
    const { body } = message
    const deps = isEventMessage(body) ? depsOf(body.site) : undefined
    if (
      isEventMessage(body) &&
      deps !== undefined &&
      (await abandonEvent(deps.db, body.site, body.id, deps.clock.now().toISOString()))
    ) {
      await gaveUp(deps.site, body.id)
    }
    message.ack()
  }
}
