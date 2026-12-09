import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { BACKENDS, migrate, storeFor } from '../src/index.ts'

beforeAll(async () => {
  await migrate(env)
})

let counter = 0
function fresh(prefix: string): string {
  counter += 1
  return `${prefix}-${counter}`
}

describe.each(BACKENDS)('%s', (backend) => {
  const store = storeFor(env, backend)

  it('publishes a sealed changeset and reads it by path', async () => {
    const site = fresh('site')
    await store.ensureSite(site)
    await store.writeDraft(site, 'cs-1', '/about', 'About us')
    const generation = await store.writeDraft(site, 'cs-1', '/blog/hello', 'Hello')
    expect(generation).toBe(2)
    const sealed = await store.seal(site, 'cs-1')
    const activation = await store.activate(site, 'cs-1', sealed.generation, {
      releaseId: null,
      seq: 0,
    })
    expect(activation).toMatchObject({ ok: true, seq: 1 })
    expect(await store.readPublished(site, '/about')).toBe('About us')
    expect(await store.readPublished(site, '/blog/hello')).toBe('Hello')
    expect(await store.events(site)).toBe(1)
  })

  it('seals the same root for the same items', async () => {
    const site = fresh('site')
    await store.ensureSite(site)
    await store.writeDraft(site, 'cs-1', '/blog/hello', 'Hello')
    await store.writeDraft(site, 'cs-1', '/old', null)
    await store.writeDraft(site, 'cs-1', '/about', 'About us')
    const sealed = await store.seal(site, 'cs-1')
    expect(sealed).toEqual({
      generation: 3,
      root: 'd501c8d0cada7aee1121238c1bb9756d0d3c3f851ca58e188b7ae9e1f8c5fdd6',
    })
  })

  it('refuses an activation from a stale pointer and writes nothing', async () => {
    const site = fresh('site')
    await store.ensureSite(site)
    await store.writeDraft(site, 'a', '/home', 'A')
    const a = await store.seal(site, 'a')
    const first = await store.activate(site, 'a', a.generation, { releaseId: null, seq: 0 })
    if (!first.ok) throw new Error('the first activation must win')

    await store.writeDraft(site, 'b', '/home', 'B')
    const b = await store.seal(site, 'b')
    expect(await store.activate(site, 'b', b.generation, { releaseId: null, seq: 0 })).toEqual({
      ok: false,
    })
    expect(await store.readPublished(site, '/home')).toBe('A')
    expect(await store.pointer(site)).toEqual({ releaseId: first.releaseId, seq: 1 })
    expect(await store.events(site)).toBe(1)

    const second = await store.activate(site, 'b', b.generation, {
      releaseId: first.releaseId,
      seq: 1,
    })
    expect(second).toMatchObject({ ok: true, seq: 2 })
    expect(await store.readPublished(site, '/home')).toBe('B')
  })

  it('refuses a generation that a later write replaced', async () => {
    const site = fresh('site')
    await store.ensureSite(site)
    await store.writeDraft(site, 'cs', '/pricing', '10 USD')
    const approved = await store.seal(site, 'cs')
    await store.writeDraft(site, 'cs', '/pricing', '1000 USD')
    await store.seal(site, 'cs')
    expect(
      await store.activate(site, 'cs', approved.generation, { releaseId: null, seq: 0 }),
    ).toEqual({ ok: false })
    expect(await store.readPublished(site, '/pricing')).toBeNull()
  })

  it('takes a page off the site when the changeset deletes it', async () => {
    const site = fresh('site')
    await store.ensureSite(site)
    await store.writeDraft(site, 'one', '/promo', 'Sale')
    const one = await store.seal(site, 'one')
    const first = await store.activate(site, 'one', one.generation, { releaseId: null, seq: 0 })
    if (!first.ok) throw new Error('the first activation must win')
    await store.writeDraft(site, 'two', '/promo', null)
    const two = await store.seal(site, 'two')
    await store.activate(site, 'two', two.generation, { releaseId: first.releaseId, seq: 1 })
    expect(await store.readPublished(site, '/promo')).toBeNull()
  })

  it('lets exactly one of 20 concurrent activations win', async () => {
    const site = fresh('site')
    await store.ensureSite(site)
    const sealed = await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        await store.writeDraft(site, `cs-${index}`, '/home', `version ${index}`)
        return store.seal(site, `cs-${index}`)
      }),
    )
    const outcomes = await Promise.all(
      sealed.map((seal, index) =>
        store.activate(site, `cs-${index}`, seal.generation, { releaseId: null, seq: 0 }),
      ),
    )
    const winners = outcomes.filter((outcome) => outcome.ok)
    expect(winners).toHaveLength(1)
    expect(await store.events(site)).toBe(1)
    expect((await store.pointer(site)).seq).toBe(1)
  })
})
