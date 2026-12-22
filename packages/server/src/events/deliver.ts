import {
  EVENT_ID_HEADER,
  matchRoute,
  SIGNATURE_HEADER,
  signWebhook,
  TIMESTAMP_HEADER,
  type ResolvedCollection,
  type ResolvedSite,
} from '@hollware/core'
import type { Db } from '../db/d1.ts'
import {
  deliveredTo,
  dispatchOf,
  findEvent,
  recordAttempt,
  type StoredEvent,
} from '../db/events.ts'
import type { Clock } from '../ports.ts'
import type { EventPayload } from '../ops/event.ts'
import { routesOf } from '../ops/resolve.ts'
import type { Semantic } from '../ports.ts'
import { syncEntryVectors } from '../semantic/index-entry.ts'
import { deliverToAgent } from './agents.ts'

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow'

interface Subscriber {
  readonly name: string
  readonly wants?: (payload: EventPayload) => boolean
  send(payload: EventPayload, body: string, ready: () => Promise<void>): Promise<void>
}

export interface DeliveryDeps {
  readonly db: Db
  readonly people: Db
  readonly site: ResolvedSite
  readonly clock: Clock
  readonly fetch: (request: Request) => Promise<Response>
  readonly secret: (name: string) => string | undefined
  readonly ownSecret?: (webhook: string) => Promise<string | undefined>
  readonly sealed?: (name: string) => Promise<string | undefined>
  readonly semantic?: Semantic | null
  readonly publicUrl?: string
  readonly binding?: (name: string) => unknown
  readonly holds?: () => Promise<boolean>
  readonly listed?: () => boolean
  readonly deferred?: (error: unknown) => void
  readonly version?: number
  readonly recovered?: (event: {
    readonly id: string
    readonly generation: number
  }) => Promise<void>
}

async function ensureOk(response: Response, what: string): Promise<void> {
  if (response.ok) return
  throw new Error(`${what} answered ${response.status}`)
}

function isPublic(edition: ResolvedCollection['edition']): boolean {
  return edition === null || (edition.visibility === 'public' && edition.state !== 'preparing')
}

function announced(
  site: ResolvedSite,
  url: string,
  entry: {
    readonly collection: string
    readonly locale: string
    readonly contentVersion?: string
  },
): boolean {
  if (!site.locales.includes(entry.locale)) return false
  const owner = matchRoute(new URL(url).pathname, routesOf(site))
  if (!isPublic(site.collections.get(owner?.collection ?? '')?.edition ?? null)) return false
  const family = site.families.get(entry.collection)
  if (family === undefined) {
    return entry.contentVersion === undefined && site.collections.has(entry.collection)
  }
  return family.versions.some((name) => {
    const edition = site.collections.get(name)?.edition ?? null
    const own =
      entry.contentVersion === undefined
        ? name === entry.collection
        : edition?.key === entry.contentVersion
    return own && isPublic(edition)
  })
}

export function subscribersOf(deps: DeliveryDeps): Subscriber[] {
  const { site } = deps
  const subscribers: Subscriber[] = site.events.webhooks.map((webhook) => ({
    name: `webhook:${webhook.name}`,
    async send(payload, body, ready) {
      const secret =
        webhook.secret === null ? await deps.ownSecret?.(webhook.name) : deps.secret(webhook.secret)
      if (secret === undefined) {
        throw new Error(
          webhook.secret === null
            ? `the webhook ${webhook.name} has no secret of Hollware's yet: make it with make_webhook_secret`
            : `the secret ${webhook.secret} is not set`,
        )
      }
      const timestamp = Math.floor(deps.clock.now().getTime() / 1000)
      const request = new Request(webhook.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [EVENT_ID_HEADER]: payload.id,
          [TIMESTAMP_HEADER]: String(timestamp),
          [SIGNATURE_HEADER]: await signWebhook(secret, timestamp, body),
        },
        body,
      })
      await ready()
      await ensureOk(await deps.fetch(request), `the webhook ${webhook.name}`)
    },
  }))
  for (const agent of site.agents) {
    subscribers.push({
      name: `agent:${agent.name}`,
      wants: (payload) => agent.events.includes(payload.kind),
      async send(payload, _body, ready) {
        await deliverToAgent(deps, agent, payload, ready)
      },
    })
  }
  const indexNow = site.events.indexNow
  if (indexNow !== null && site.url !== null) {
    const host = new URL(site.url).host
    const announces = (payload: EventPayload) =>
      'url' in payload && payload.url !== null && payload.listed === true
        ? announced(site, payload.url, payload.entry) && payload.url
        : false
    subscribers.push({
      name: 'indexnow',
      wants: (payload) => announces(payload) !== false,
      async send(payload, _body, ready) {
        const key = indexNow.key
        const request = new Request(INDEXNOW_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ host, key, urlList: [announces(payload)] }),
        })
        await ready()
        await ensureOk(await deps.fetch(request), 'IndexNow')
      },
    })
  }
  const semantic = deps.semantic
  if (semantic !== undefined && semantic !== null) {
    subscribers.push({
      name: 'vectors',
      wants: (payload) => payload.kind !== 'site.changed',
      async send(payload, _body, ready) {
        if (payload.kind === 'site.changed') return
        await ready()
        await syncEntryVectors(deps.db, semantic, {
          site: site.key,
          entryId: payload.entry.id,
          now: deps.clock.now().toISOString(),
        })
      },
    })
  }
  return subscribers
}

export function wantedBy(deps: DeliveryDeps, payload: EventPayload) {
  const subscribers = subscribersOf(deps)
    .filter((subscriber) => subscriber.wants?.(payload) !== false)
    .map((subscriber) => subscriber.name)
  const agents = subscribers.flatMap((name) =>
    payload.kind === 'review.requested' && name.startsWith('agent:') ? [name.slice(6)] : [],
  )
  return { subscribers, agents }
}

export interface DeliveryResult {
  readonly delivered: readonly string[]
  readonly failed: readonly string[]
}

const OPEN = new Set(['pending', 'queued'])

class Stopped extends Error {
  readonly moved: boolean
  constructor(moved: boolean) {
    super(moved ? 'moved' : 'closed')
    this.moved = moved
  }
}

export async function holds(deps: DeliveryDeps): Promise<boolean> {
  return (await deps.holds?.()) ?? true
}

export async function deliverEvent(
  deps: DeliveryDeps,
  eventId: string,
  generation = 0,
): Promise<DeliveryResult | 'moved' | null> {
  const open = (event: StoredEvent | null, also?: string, settling = false) =>
    event &&
    (event.generation === generation ||
      ((settling || event.state === 'abandoned') &&
        (event.dispatch ?? event.generation) <= generation &&
        generation <= event.generation)) &&
    (OPEN.has(event.state) || event.state === also)
      ? event
      : null
  const current = async (also?: string, version?: number) =>
    open(await findEvent(deps.db, deps.site.key, eventId, version), also)
  const away = (error: unknown) => {
    deps.deferred?.(error)
    return new Stopped(true)
  }
  const ready = async () => {
    if (!(await holds(deps).catch((error: unknown) => Promise.reject(away(error))))) {
      throw new Stopped(true)
    }
    const open = await current(undefined, deps.version).catch((error: unknown) =>
      Promise.reject(away(error)),
    )
    if (deps.listed?.() === false) throw new Stopped(true)
    if (open === null) throw new Stopped(false)
  }
  const event = await current('abandoned')
  if (event === null) return null
  const delivered: string[] = []
  const payload: EventPayload = JSON.parse(event.payload)
  const wanted = subscribersOf(deps).filter((subscriber) => subscriber.wants?.(payload) !== false)
  const done = await deliveredTo(deps.db, deps.site.key, eventId)
  for (const subscriber of event.state === 'abandoned' ? [] : wanted) {
    if (done.has(subscriber.name)) continue
    let error: string | null = null
    let checked = false
    try {
      await subscriber.send(payload, event.payload, async () => {
        await ready()
        checked = true
      })
    } catch (cause) {
      const stop =
        cause instanceof Stopped || checked
          ? cause
          : await ready().then(
              () => cause,
              (now: unknown) => now,
            )
      if (stop instanceof Stopped) {
        if (stop.moved) return 'moved'
        break
      }
      error = cause instanceof Error ? cause.message : String(cause)
    }
    await recordAttempt(deps.db, {
      site: deps.site.key,
      eventId,
      generation,
      subscriber: subscriber.name,
      now: deps.clock.now().toISOString(),
      error,
      open: !checked,
      version: deps.version,
    })
    if (error === null) delivered.push(subscriber.name)
  }
  if (!(await holds(deps))) return (await current('abandoned')) === null ? null : 'moved'
  const last = await dispatchOf(deps.db, deps.site.key, eventId, deps.version)
  if (deps.listed?.() === false) return 'moved'
  const after = open(last.event, 'abandoned', true)
  if (after === null) return (await holds(deps)) ? null : 'moved'
  const failed = wanted.map(({ name }) => name).filter((name) => !last.reached.has(name))
  return failed.length > 0 && after.state === 'abandoned' ? null : { delivered, failed }
}
