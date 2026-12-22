import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import { newWorld, START } from './world.ts'

const LATER = '2026-10-13T11:00:00.000Z'
const LAST = '2026-10-13T12:00:00.000Z'
const NO_CHANGESET = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VW'
const EMPTY = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'

it('opens a ChangeSet, reads it, and abandons it once', async () => {
  const world = await newWorld(env.DB, 'changesets-life')

  const created = await world.agent.createChangeset({ title: '  Summer campaign ' })
  const id = created.changeset.id
  const open = {
    id,
    title: 'Summer campaign',
    status: 'open',
    createdBy: world.tenant.userId,
    createdByToken: world.tenant.tokenId,
    createdAt: START,
    updatedAt: START,
    abandonedAt: null,
    activatedAt: null,
    releaseId: null,
    generation: 0,
  }
  world.time.set(LATER)
  const read = await world.agent.getChangeset({ id })
  const abandoned = await world.agent.abandonChangeset({ id })
  world.time.set(LAST)
  const again = await world.agent.abandonChangeset({ id })

  const gone = { ...open, status: 'abandoned', updatedAt: LATER, abandonedAt: LATER }
  expect(id).toMatch(/^chs_[0-9A-HJKMNP-TV-Z]{26}$/)
  expect(created).toEqual({ outcome: 'created', changeset: open })
  expect(read).toEqual({
    outcome: 'ok',
    changeset: open,
    hash: EMPTY,
    digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    base: { releaseId: null, activationSeq: 0 },
    review: null,
    approval: null,
    scheduled: null,
    items: [],
    menus: [],
    recipes: [],
    layouts: [],
    blocks: [],
    versions: [],
    evidence: {
      snapshot: expect.stringMatching(new RegExp(`^v1\\.0\\.${EMPTY}\\.0\\.0\\.[0-9a-f]{64}$`)),
      current: 0,
      stale: 0,
    },
    total: 0,
    nextCursor: null,
    referrers: [],
  })
  expect(abandoned).toEqual({ outcome: 'abandoned', changeset: gone })
  expect(again).toEqual({ outcome: 'not_open', changeset: gone })
  const closed = await world.agent.getChangeset({ id })
  expect(closed.outcome === 'ok' && read.outcome === 'ok' && closed.digest !== read.digest).toBe(
    true,
  )
  expect(closed).toEqual({
    outcome: 'ok',
    changeset: gone,
    digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    hash: EMPTY,
    base: { releaseId: null, activationSeq: 0 },
    review: null,
    approval: null,
    scheduled: null,
    items: [],
    menus: [],
    recipes: [],
    layouts: [],
    blocks: [],
    versions: [],
    evidence: {
      snapshot: expect.stringMatching(new RegExp(`^v1\\.0\\.${EMPTY}\\.0\\.0\\.[0-9a-f]{64}$`)),
      current: 0,
      stale: 0,
    },
    total: 0,
    nextCursor: null,
    referrers: [],
  })
  expect(await world.agent.getChangeset({ id: NO_CHANGESET })).toEqual({ outcome: 'not_found' })
  expect(await world.agent.abandonChangeset({ id: NO_CHANGESET })).toEqual({
    outcome: 'not_found',
  })
})

it('lists the ChangeSets of a status, newest first, a page at a time', async () => {
  const world = await newWorld(env.DB, 'changesets-list')
  world.time.set(LATER)
  await world.agent.createChangeset({ title: 'Third' })
  world.time.set(START)
  await world.agent.createChangeset({ title: 'First' })
  await world.agent.createChangeset({ title: 'Second' })
  const dropped = (await world.agent.createChangeset({ title: 'Dropped' })).changeset.id
  await world.agent.abandonChangeset({ id: dropped })

  const pages: string[][] = []
  let cursor: string | undefined
  do {
    const page = await world.agent.listChangesets({
      limit: 1,
      ...(cursor === undefined ? {} : { cursor }),
    })
    pages.push(page.changesets.map((changeset) => changeset.title))
    cursor = page.nextCursor ?? undefined
  } while (cursor !== undefined && pages.length < 5)
  const abandoned = await world.agent.listChangesets({ status: 'abandoned' })

  expect(pages[0]).toEqual(['Third'])
  expect(pages.slice(1).flat().toSorted()).toEqual(['First', 'Second'])
  expect(pages).toHaveLength(3)
  expect(abandoned.changesets.map((changeset) => changeset.id)).toEqual([dropped])
  expect(abandoned.nextCursor).toBeNull()
})
