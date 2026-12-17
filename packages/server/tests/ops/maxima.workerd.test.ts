import { OPERATIONS } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { handlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { setUp } from './definition-world.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const GROUP = 100
const SOON = '2026-12-20T00:00:00.000Z'

async function run(context: OperationContext, name: string, input: object): Promise<unknown> {
  const spec = OPERATIONS.find((operation) => operation.name === name)
  if (spec === undefined) throw new Error(`no operation ${name}`)
  return invoke(handlers, spec, spec.input.parse(input), context)
}

async function drafts(world: Awaited<ReturnType<typeof setUp>>) {
  const made: { id: string; version: number }[] = []
  for (let at = 0; at < GROUP; at += 1) {
    const { id, version } = await world.draft(`page-${at}`)
    made.push({ id, version })
  }
  const [first, ...group] = made
  if (first === undefined) throw new Error('no draft')
  return { first, group, made }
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
    const { first, group } = await drafts(world)

    expect(await run(world.context(), 'publish', { ...first, group })).toMatchObject({
      outcome: 'published',
    })
  })

  it('schedules a group of a hundred, every one of it', async () => {
    const world = await setUp()
    const { first, group } = await drafts(world)

    expect(
      await run(world.context(), 'publish', { ...first, group, publishAt: SOON }),
    ).toMatchObject({ outcome: 'scheduled' })
    expect(await world.store.dueSchedules(world.key, SOON)).toHaveLength(50)
  })

  it('asks for the review of a group of a hundred', async () => {
    const world = await setUp()
    const { first, group } = await drafts(world)

    expect(await run(world.context(), 'request_review', { ...first, group })).toMatchObject({
      outcome: 'pending_review',
    })
  })

  it('names the review that holds one of a group of a hundred', async () => {
    const world = await setUp()
    const { first, group } = await drafts(world)
    const held = group[7]
    if (held === undefined) throw new Error('no eighth draft')
    await run(world.context(), 'request_review', held)

    expect(await run(world.context(), 'request_review', { ...first, group })).toMatchObject({
      outcome: 'conflict',
      failedEntry: held.id,
    })
  })

  it('lists a hundred reviews, and every other listing at its limit', async () => {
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
        return limit === null || name === 'list_asset_usages' ? [] : [{ name, limit }]
      },
    )

    const sizes: Record<string, unknown> = {}
    for (const { name, limit } of listings) {
      const answer = await run(world.context(), name, { ...needs[name], limit })
      const rows = Object.values(Object(answer)).find((value) => Array.isArray(value))
      sizes[name] = Array.isArray(rows) ? rows.length : answer
    }
    expect(sizes).toEqual({
      list_assets: 0,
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
