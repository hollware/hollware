import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import {
  abandonEvent,
  completeEvent,
  markSent,
  sendAgain,
  type DispatchState,
} from '../../src/db/events.ts'
import { siteDb } from '../../src/site/content.ts'
import { seedSite } from '../support/sites.ts'
import { placeholders } from './support.ts'
import { routed } from '../support/store.ts'

const NOW = '2026-12-19T12:00:00.000Z'
const LATER = '2026-12-19T12:05:00.000Z'
const ID = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'

type Move = 'hand off' | 'complete' | 'abandon' | 'send again'

const MOVES: Record<
  Move,
  (db: ReturnType<typeof connect>, site: string, generation: number) => Promise<unknown>
> = {
  'hand off': (db, site, generation) => markSent(db, site, [{ id: ID, generation }], LATER),
  complete: (db, site, generation) => completeEvent(db, site, { id: ID, generation }, LATER),
  abandon: (db, site, generation) =>
    abandonEvent(db, site, { id: ID, generation }, LATER, {
      subscribers: ['webhook:hook'],
      agents: [],
    }),
  'send again': (db, site) => sendAgain(db, site, ID, LATER),
}

type Attempt = 'none' | 'failed' | 'delivered'

const ROWS: readonly (readonly [DispatchState, Move, number, unknown, object, Attempt?])[] = [
  [
    'pending',
    'hand off',
    0,
    1,
    { state: 'queued', generation: 0, sent_at: LATER, abandoned_at: null },
  ],
  [
    'queued',
    'hand off',
    0,
    0,
    { state: 'queued', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'delivered',
    'hand off',
    0,
    0,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'hand off',
    0,
    0,
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: NOW },
  ],
  [
    'pending',
    'hand off',
    1,
    0,
    { state: 'pending', generation: 0, sent_at: null, abandoned_at: null },
  ],
  [
    'pending',
    'complete',
    0,
    'delivered',
    { state: 'delivered', generation: 0, sent_at: LATER, abandoned_at: null },
  ],
  [
    'queued',
    'complete',
    0,
    'delivered',
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'delivered',
    'complete',
    0,
    null,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'complete',
    0,
    'recovered',
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'complete',
    1,
    null,
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: NOW },
  ],
  [
    'queued',
    'complete',
    1,
    null,
    { state: 'queued', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'pending',
    'abandon',
    0,
    'abandoned',
    { state: 'abandoned', generation: 0, sent_at: null, abandoned_at: LATER },
  ],
  [
    'queued',
    'abandon',
    0,
    'abandoned',
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: LATER },
  ],
  [
    'delivered',
    'abandon',
    0,
    null,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'abandon',
    0,
    null,
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: NOW },
  ],
  [
    'queued',
    'abandon',
    1,
    null,
    { state: 'queued', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'pending',
    'send again',
    0,
    { id: ID, generation: 1 },
    { state: 'pending', generation: 1, sent_at: null, abandoned_at: null },
    'failed',
  ],
  [
    'queued',
    'send again',
    0,
    { id: ID, generation: 1 },
    { state: 'pending', generation: 1, sent_at: null, abandoned_at: null },
    'failed',
  ],
  [
    'abandoned',
    'send again',
    0,
    { id: ID, generation: 1 },
    { state: 'pending', generation: 1, sent_at: null, abandoned_at: null },
  ],
  [
    'delivered',
    'send again',
    0,
    undefined,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'queued',
    'abandon',
    0,
    'delivered',
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
    'delivered',
  ],
  [
    'pending',
    'abandon',
    0,
    'delivered',
    { state: 'delivered', generation: 0, sent_at: LATER, abandoned_at: null },
    'delivered',
  ],
  [
    'queued',
    'abandon',
    0,
    'abandoned',
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: LATER },
    'failed',
  ],
  [
    'pending',
    'send again',
    0,
    undefined,
    { state: 'pending', generation: 0, sent_at: null, abandoned_at: null },
  ],
  [
    'queued',
    'send again',
    0,
    undefined,
    { state: 'queued', generation: 0, sent_at: NOW, abandoned_at: null },
    'delivered',
  ],
]

describe('the dispatch of an event', () => {
  it.for(ROWS)(
    'from %s, to %s at generation %i, answers %j and leaves %j, after an attempt %s',
    async ([from, move, generation, answer, left, attempt = 'none']) => {
      const site = `dispatch-${crypto.randomUUID().slice(0, 8)}`
      await seedSite(env.DB, site)
      const sql = routed(env.DB, site)
      await sql
        .prepare(
          "INSERT INTO outbox (id, site_id, kind, entry_id, payload, state, sent_at, abandoned_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, '{}', ?3, iif(?3 = 'pending', NULL, ?4), iif(?3 = 'abandoned', ?4, NULL), ?4, ?4)",
        )
        .bind(ID, site, from, NOW)
        .run()
      if (attempt !== 'none') {
        await sql
          .prepare(
            "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, last_error, created_at, updated_at) VALUES ('dlv_01JAB3XQ8ZK4M6N2P5R7S9T0V1', ?1, ?2, 'webhook:hook', 1, iif(?3 = 'delivered', ?4, NULL), iif(?3 = 'failed', 'HTTP 503', NULL), ?4, ?4)",
          )
          .bind(site, ID, attempt, NOW)
          .run()
      }

      const answered = await MOVES[move](connect(siteDb(env, site)), site, generation)
      const row = await sql
        .prepare('SELECT state, generation, sent_at, abandoned_at FROM outbox WHERE id = ?1')
        .bind(ID)
        .first()

      expect({ answered, row }).toEqual({ answered: answer, row: left })
    },
  )
})

describe('the plan of a change of dispatch', () => {
  it('finds each event it hands off, completes or abandons by its id, not among those of its state', async () => {
    const site = `dispatch-plan-${crypto.randomUUID().slice(0, 8)}`
    await seedSite(env.DB, site)
    const content = siteDb(env, site)
    const prepared: string[] = []
    const db = connect({
      prepare: (query) => {
        prepared.push(query)
        return content.prepare(query)
      },
      batch: (statements) => content.batch(statements),
    })
    const event = { id: ID, generation: 0 }

    await markSent(db, site, [event], LATER)
    await completeEvent(db, site, event, LATER)
    await abandonEvent(db, site, event, LATER, { subscribers: ['webhook:hook'], agents: ['a'] })
    const moves = prepared.filter((query) => query.startsWith('update "outbox"'))
    const plans = await Promise.all(
      moves.map(async (query) => {
        const { results } = await routed(env.DB, site)
          .prepare(`EXPLAIN QUERY PLAN ${query}`)
          .bind(...Array.from({ length: placeholders(query) }, () => null))
          .all<{ detail: string }>()
        return results.map(({ detail }) => detail).filter((detail) => /\boutbox\b/.test(detail))
      }),
    )

    const byId = ['SEARCH outbox USING INDEX outbox_id_site (id=? AND site_id=?)']
    expect(plans).toEqual([byId, byId, byId, byId, byId, byId])
  })
})
