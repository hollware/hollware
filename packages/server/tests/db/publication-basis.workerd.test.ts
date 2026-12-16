import { describe, expect, it } from 'vitest'

import type { PublishWrite } from '../../src/ports.ts'
import {
  fixedClock,
  idFactory,
  insertEntries,
  placeholders,
  recordStatements,
  seedOwner,
  siteKey,
  VERDICT,
  type Owner,
} from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const NOW = '2026-12-16T10:00:00.000Z'

async function drafts(label: string, count: number) {
  const owner = await seedOwner(content, siteKey(label))
  const id = idFactory()
  const ids = Array.from({ length: count }, (_, n) => id(`ent_${String(n).padStart(3, '0')}`))
  await insertEntries(
    content,
    owner,
    ids.map((entry) => ({
      id: entry,
      slug: entry.toLowerCase().replaceAll('_', '-'),
      updatedAt: NOW,
    })),
  )
  return { owner, ids }
}

function write(owner: Owner, entryId: string, version: number): PublishWrite {
  return {
    entryId,
    expectedVersion: 1,
    verdict: { ...VERDICT, phase: 'publish' },
    acknowledged: [],
    actor: owner.actor,
    sortKey: NOW,
    basis: { version },
  }
}

async function published(site: string) {
  return content
    .prepare(
      `SELECT (SELECT count(*) FROM publications WHERE site_id = ?1) AS publications,
        (SELECT count(*) FROM entries WHERE site_id = ?1 AND status = 'published') AS entries`,
    )
    .bind(site)
    .first()
}

async function moveDefinition(site: string) {
  await content.prepare('UPDATE sites SET version = version + 1 WHERE id = ?1').bind(site).run()
}

describe('a publication of a group', () => {
  it('publishes 100 entries with no statement over 15 bound values', async () => {
    const { owner, ids } = await drafts('group-100', 100)
    const { db, prepared } = recordStatements(content)
    const store = sqlStore(db, { clock: fixedClock(NOW).clock })

    const answer = await store.publishGroup(
      owner.site,
      ids.map((entry) => write(owner, entry, 0)),
    )

    expect([
      answer.outcome,
      Math.max(...prepared.map(placeholders)),
      await published(owner.site),
    ]).toEqual(['published', 15, { publications: 100, entries: 100 }])
  })

  it('publishes none once the site holds another definition than the one it was judged against', async () => {
    const { owner, ids } = await drafts('group-basis', 2)
    const store = sqlStore(content, { clock: fixedClock(NOW).clock })
    await moveDefinition(owner.site)

    const answer = await store.publishGroup(
      owner.site,
      ids.map((entry) => write(owner, entry, 0)),
    )

    expect([answer.outcome, await published(owner.site)]).toEqual([
      'definition_changed',
      { publications: 0, entries: 0 },
    ])
  })
})

describe('the approval of a review of several entries', () => {
  it('publishes nothing and leaves the review pending once the site holds another definition than its checks read', async () => {
    const { owner, ids } = await drafts('review-basis', 3)
    const store = sqlStore(content, { clock: fixedClock(NOW).clock })
    const asked = await store.requestReview(owner.site, {
      items: ids.map((entryId) => ({ entryId, expectedVersion: 1, action: 'publish' as const })),
      acknowledged: [],
      actor: owner.actor,
    })
    if (asked.outcome !== 'pending_review') throw new Error(JSON.stringify(asked))
    await moveDefinition(owner.site)

    const approved = await store.approveReview(owner.site, {
      reviewId: asked.review.id,
      userId: owner.actor.userId,
      publishes: ids.map((entry) => write(owner, entry, 0)),
      unpublishes: [],
      excluded: [],
    })

    expect([
      approved.outcome,
      (await store.findReview(owner.site, asked.review.id))?.status,
      await published(owner.site),
    ]).toEqual(['definition_changed', 'pending', { publications: 0, entries: 0 }])
  })

  it('excludes 99 entries in a statement of a fixed count of bound values', async () => {
    const { owner, ids } = await drafts('review-exclude', 100)
    const store = sqlStore(content, { clock: fixedClock(NOW).clock })
    const asked = await store.requestReview(owner.site, {
      items: ids.map((entryId) => ({ entryId, expectedVersion: 1, action: 'publish' as const })),
      acknowledged: [],
      actor: owner.actor,
    })
    if (asked.outcome !== 'pending_review') throw new Error(JSON.stringify(asked))
    const [kept, ...excluded] = ids
    const { db, prepared } = recordStatements(content)

    const approved = await sqlStore(db, { clock: fixedClock(NOW).clock }).approveReview(
      owner.site,
      {
        reviewId: asked.review.id,
        userId: owner.actor.userId,
        publishes: kept === undefined ? [] : [write(owner, kept, 0)],
        unpublishes: [],
        excluded,
      },
    )

    expect([approved.outcome, Math.max(...prepared.map(placeholders))]).toEqual(['approved', 15])
  })
})
