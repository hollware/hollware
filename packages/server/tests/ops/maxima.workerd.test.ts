import { OPERATIONS } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteSql } from '../support/store.ts'
import { setUp } from './definition-world.ts'
import { warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const GROUP = 100
const SOON = '2026-12-20T00:00:00.000Z'

async function run(context: OperationContext, name: string, input: object): Promise<unknown> {
  const spec = OPERATIONS.find((operation) => operation.name === name)
  if (spec === undefined) throw new Error(`no operation ${name}`)
  return invoke(handlers, spec, spec.input.parse(input), context)
}

async function drafts(world: Awaited<ReturnType<typeof setUp>>, prefix = 'page') {
  const made: { id: string; version: number }[] = []
  for (let at = 0; at < GROUP; at += 1) {
    const { id, version } = await world.draft(`${prefix}-${at}`)
    made.push({ id, version })
  }
  const [first, ...group] = made
  if (first === undefined) throw new Error('no draft')
  return { first, group, made }
}

const idsOf = (made: readonly { readonly id: string }[]) => made.map(({ id }) => id).sort()

async function entriesWhere(world: Awaited<ReturnType<typeof setUp>>, condition: string) {
  const { results } = await siteSql(world.key)
    .prepare(`SELECT id FROM entries WHERE ${condition} ORDER BY id`)
    .all<{ id: string }>()
  return results.map((row) => row.id)
}

function limitOf(name: string): number | null {
  const spec = OPERATIONS.find((operation) => operation.name === name)
  if (spec === undefined) return null
  const schema: unknown = z.toJSONSchema(spec.input, { io: 'input', unrepresentable: 'any' })
  const properties: unknown = Reflect.get(Object(schema), 'properties')
  const maximum: unknown = Reflect.get(Object(Reflect.get(Object(properties), 'limit')), 'maximum')
  return typeof maximum === 'number' ? maximum : null
}

describe('operations at the most their input takes', () => {
  it('publishes a group of a hundred at once', async () => {
    const world = await setUp()
    const { first, group, made } = await drafts(world)

    expect(await run(world.context(), 'publish', { ...first, group })).toMatchObject({
      outcome: 'published',
    })
    expect(await entriesWhere(world, "status = 'published'")).toEqual(
      expect.arrayContaining(idsOf(made)),
    )
  })

  it('schedules a group of a hundred, every one of it', async () => {
    const world = await setUp()
    const { first, group, made } = await drafts(world)

    expect(
      await run(world.context(), 'publish', { ...first, group, publishAt: SOON }),
    ).toMatchObject({ outcome: 'scheduled' })
    const [due] = await world.store.dueSchedules(world.key, SOON)
    const members = await world.store.groupSchedules(world.key, due?.group ?? '')
    expect(members.map((member) => member.entryId).sort()).toEqual(idsOf(made))
  })

  it('asks for the review of a group of a hundred', async () => {
    const world = await setUp()
    const { first, group, made } = await drafts(world)

    expect(await run(world.context(), 'request_review', { ...first, group })).toMatchObject({
      outcome: 'pending_review',
    })
    expect(await entriesWhere(world, 'id IN (SELECT entry_id FROM review_items)')).toEqual(
      idsOf(made),
    )
  })

  it('names the review that holds the last of a hundred to publish and ninety-nine to unpublish', async () => {
    const world = await setUp()
    const live = await drafts(world, 'live')
    await run(world.context(), 'publish', { ...live.first, group: live.group })
    const { first, group } = await drafts(world)
    const published = live.group.map(({ id, version }) => ({ id, version: version + 1 }))
    const held = published.at(-1)
    if (held === undefined) throw new Error('no last entry')
    const holder = await world.draft('holder')
    const asked = await run(world.context(), 'request_review', {
      id: holder.id,
      version: holder.version,
      unpublish: [held],
    })

    expect(
      await run(world.context(), 'request_review', { ...first, group, unpublish: published }),
    ).toMatchObject({
      outcome: 'conflict',
      failedEntry: held.id,
      review: { id: Reflect.get(Object(Reflect.get(Object(asked), 'review')), 'id') },
    })
  })

  it('lists a hundred reviews, and takes the limit of every other listing of content', async () => {
    const world = await setUp()
    const { made } = await drafts(world)
    for (const draft of made) await run(world.context(), 'request_review', draft)
    const needs: Record<string, object> = {
      list_entries: { collection: 'docs' },
      list_revisions: { id: made[0]?.id },
      list_evidence: { changeset: await world.opened() },
    }
    const listings = OPERATIONS.filter(({ name }) => name.startsWith('list_')).flatMap(
      ({ name }) => {
        const limit = limitOf(name)
        return limit === null || name.startsWith('list_asset') ? [] : [{ name, limit }]
      },
    )

    const sizes: Record<string, unknown> = {}
    for (const { name, limit } of listings) {
      const answer = await run(world.context(), name, { ...needs[name], limit })
      const rows = Object.values(Object(answer)).find((value) => Array.isArray(value))
      sizes[name] = Array.isArray(rows) ? rows.length : answer
    }
    const pending = { status: 'pending', limit: 100 } as const
    for (const review of await world.store.listReviews(world.key, pending)) {
      await run(world.context(), 'comment_review', { id: review.id, body: `On ${review.id}` })
    }
    const answer = z
      .object({
        reviews: z.array(
          z.object({
            id: z.string(),
            items: z.number(),
            comments: z.array(z.object({ body: z.string() })),
          }),
        ),
      })
      .parse(await run(world.context(), 'list_reviews', { limit: 100 }))
    expect(
      answer.reviews.filter(
        ({ id, items, comments }) => items === 1 && comments.at(0)?.body === `On ${id}`,
      ),
    ).toHaveLength(100)
    expect(sizes).toEqual({
      list_changesets: 1,
      list_entries: 100,
      list_evidence: 0,
      list_operations: 0,
      list_redirects: 0,
      list_releases: 0,
      list_reviews: 100,
      list_revisions: 1,
    })
  })
})
