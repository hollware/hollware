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
  abandon: (db, site, generation) => abandonEvent(db, site, { id: ID, generation }, LATER),
  'send again': (db, site) => sendAgain(db, site, ID, LATER),
}

const ROWS: readonly (readonly [DispatchState, Move, number, unknown, object])[] = [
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
    1,
    { state: 'delivered', generation: 0, sent_at: LATER, abandoned_at: null },
  ],
  [
    'queued',
    'complete',
    0,
    1,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'delivered',
    'complete',
    0,
    0,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'complete',
    0,
    1,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'complete',
    1,
    0,
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: NOW },
  ],
  [
    'queued',
    'complete',
    1,
    0,
    { state: 'queued', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'pending',
    'abandon',
    0,
    true,
    { state: 'abandoned', generation: 0, sent_at: null, abandoned_at: LATER },
  ],
  [
    'queued',
    'abandon',
    0,
    true,
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: LATER },
  ],
  [
    'delivered',
    'abandon',
    0,
    false,
    { state: 'delivered', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'abandoned',
    'abandon',
    0,
    false,
    { state: 'abandoned', generation: 0, sent_at: NOW, abandoned_at: NOW },
  ],
  [
    'queued',
    'abandon',
    1,
    false,
    { state: 'queued', generation: 0, sent_at: NOW, abandoned_at: null },
  ],
  [
    'pending',
    'send again',
    0,
    { id: ID, generation: 1 },
    { state: 'pending', generation: 1, sent_at: null, abandoned_at: null },
  ],
  [
    'queued',
    'send again',
    0,
    { id: ID, generation: 1 },
    { state: 'pending', generation: 1, sent_at: null, abandoned_at: null },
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
]

describe('the dispatch of an event', () => {
  it.for(ROWS)(
    'from %s, to %s at generation %i, answers %j and leaves %j',
    async ([from, move, generation, answer, left]) => {
      const site = `dispatch-${crypto.randomUUID().slice(0, 8)}`
      await seedSite(env.DB, site)
      const sql = routed(env.DB, site)
      await sql
        .prepare(
          "INSERT INTO outbox (id, site_id, kind, entry_id, payload, state, sent_at, abandoned_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, '{}', ?3, iif(?3 = 'pending', NULL, ?4), iif(?3 = 'abandoned', ?4, NULL), ?4, ?4)",
        )
        .bind(ID, site, from, NOW)
        .run()

      const answered = await MOVES[move](connect(siteDb(env, site)), site, generation)
      const row = await sql
        .prepare('SELECT state, generation, sent_at, abandoned_at FROM outbox WHERE id = ?1')
        .bind(ID)
        .first()

      expect({ answered, row }).toEqual({ answered: answer, row: left })
    },
  )
})
