import { env } from 'cloudflare:workers'
import { beforeAll, expect, it, vi } from 'vitest'

import { agent as agentFor, warmUpComark } from './support.ts'
import { createPost, newWorld } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

it('names the people of a site from where they live, apart from its content', async () => {
  const world = await newWorld(env.DB, 'people-names')
  await env.DB.prepare("UPDATE users SET name = 'Ada', kind = 'agent' WHERE id = ?1")
    .bind(world.tenant.userId)
    .run()
  const post = await createPost(world, { slug: 'named' })
  await createPost(world, { slug: 'nombrado', locale: 'es', group: 'named' })
  const writer = agentFor(
    world.context({
      principal: {
        kind: 'token',
        userId: world.tenant.userId,
        tokenId: world.tenant.tokenId,
        site: world.tenant.key,
        scopes: ['content:read', 'content:write'],
      },
    }),
  )
  const asked = await writer.publish({ id: post.id, version: post.version })
  const review = asked.outcome === 'pending_review' ? asked.review : undefined
  if (review === undefined) throw new Error(JSON.stringify(asked))
  const commented = await writer.commentReview({ id: review.id, body: 'Ready.' })
  await env.DB.prepare("UPDATE users SET name = 'Ada L.' WHERE id = ?1")
    .bind(world.tenant.userId)
    .run()

  const event = await world.db
    .prepare(
      "SELECT json_extract(payload, '$.review.requestedBy') AS name FROM outbox WHERE site_id = ?1 AND kind = 'review.requested'",
    )
    .bind(world.tenant.key)
    .first<{ name: string }>()
  const found = await world.store.findReview(world.tenant.key, review.id)
  const history = await world.store.listRevisions(world.tenant.key, post.id, 10, null)

  expect(review.requestedByName).toBe('Ada')
  expect(commented.comment).toMatchObject({ authorName: 'Ada', authorKind: 'agent' })
  expect(event).toEqual({ name: 'Ada' })
  expect(found?.requestedByName).toBe('Ada L.')
  expect(history.map((revision) => revision.authorName)).toEqual(['Ada L.'])
})
