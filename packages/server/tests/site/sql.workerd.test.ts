import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import type { SiteStore } from '../../src/site/object.ts'
import { sqlStorageD1 } from '../../src/site/sql.ts'

it('answers each statement of a site as D1 answers it', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('sql-answers'))
  const answers = await runInDurableObject(stub, async (_: SiteStore, state) => {
    const db = sqlStorageD1(state.storage)
    await db.prepare('CREATE TABLE notes (id integer PRIMARY KEY, body text NOT NULL)').run()
    const inserted = await db
      .prepare('INSERT INTO notes (body) VALUES (?1), (?2)')
      .bind('a', 'b')
      .run()
    return {
      changes: inserted.meta.changes,
      lastRowId: inserted.meta.last_row_id,
      all: (await db.prepare('SELECT id, body FROM notes ORDER BY id').all()).results,
      first: await db.prepare('SELECT body FROM notes WHERE id = ?1').bind(2).first('body'),
      none: await db.prepare('SELECT body FROM notes WHERE id = 9').first(),
      raw: await db.prepare('SELECT id, body FROM notes ORDER BY id').raw({ columnNames: true }),
    }
  })
  expect(answers).toEqual({
    changes: 2,
    lastRowId: 2,
    all: [
      { id: 1, body: 'a' },
      { id: 2, body: 'b' },
    ],
    first: 'b',
    none: null,
    raw: [
      ['id', 'body'],
      [1, 'a'],
      [2, 'b'],
    ],
  })
})

it('writes a batch whole or not at all', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('sql-batch'))
  const kept = await runInDurableObject(stub, async (_: SiteStore, state) => {
    const db = sqlStorageD1(state.storage)
    await db.prepare('CREATE TABLE notes (id integer PRIMARY KEY, body text NOT NULL)').run()
    const failed = await db
      .batch([
        db.prepare("INSERT INTO notes (body) VALUES ('kept?')"),
        db.prepare('SELECT json(?1)').bind('not json'),
      ])
      .then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      )
    const { results } = await db.prepare('SELECT body FROM notes').all()
    return { failed, results }
  })
  expect(kept).toEqual({ failed: expect.stringMatching(/malformed JSON/), results: [] })
})
