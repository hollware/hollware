import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'

import { seedToken } from '../auth/support.ts'
import { handlers } from '../../src/ops/index.ts'
import { CANNED, INPUTS } from '../mcp/support.ts'
import { routed } from '../support/store.ts'
import { boot, onlyCall, restoreLogs, SITE_KEY, wire } from './support.ts'

afterEach(() => {
  restoreLogs()
})

const LATER = '2026-11-11T12:00:00.000Z'

function post(worker: ReturnType<typeof boot>, name: string, body: unknown, token?: string) {
  return worker.send(`/v1/ops/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(token === undefined ? {} : { token }),
  })
}

describe('POST /v1/ops/{name}', () => {
  it('answers the output of the operation, run as the token on the head view', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const response = await post(worker, 'publish', INPUTS.publish, seeded.token)

    expect(await wire(response)).toMatchObject({ status: 200, body: CANNED.publish.published })
    const { context } = onlyCall(worker.seen)
    expect(context.principal).toMatchObject({ kind: 'token', userId: seeded.userId })
    expect([context.site.key, context.view]).toEqual([SITE_KEY, 'head'])
  })

  it('refuses a token without the scopes of the operation, naming all of them', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, {
      expiresAt: LATER,
      scopes: ['content:read'],
    })
    const worker = boot()

    const response = await post(worker, 'request_changes', INPUTS.request_changes, seeded.token)

    expect(response.status).toBe(403)
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="hollware", resource_metadata="https://hollware.test/.well-known/oauth-protected-resource/v1", error="insufficient_scope", scope="content:publish"',
    )
    expect(worker.seen).toEqual([])
  })

  it('refuses an input its schema refuses, and a name that is no operation', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const invalid = await post(worker, 'publish', { id: 'not-an-id', version: 1 }, seeded.token)
    const unknown = await post(worker, 'delete_everything', {}, seeded.token)

    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ code: 'invalid_input' })
    expect(unknown.status).toBe(404)
    expect(worker.seen).toEqual([])
  })

  it('answers a retry with the key of a change from its receipt, and 409 conflict when the input is another', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()
    const keyed = { ...INPUTS.publish, idempotencyKey: 'publicar-una-vez' }

    const first = await wire(await post(worker, 'publish', keyed, seeded.token))
    const again = await wire(await post(worker, 'publish', keyed, seeded.token))
    const other = await post(
      worker,
      'publish',
      { ...keyed, acknowledgeWarnings: [{ contract: 'c', path: 'p' }] },
      seeded.token,
    )

    expect(first).toMatchObject({
      status: 200,
      body: { receipt: { key: 'publicar-una-vez', replayed: false } },
    })
    expect(again).toMatchObject({
      status: 200,
      body: { ...CANNED.publish.published, receipt: { key: 'publicar-una-vez', replayed: true } },
    })
    expect(other.status).toBe(409)
    expect(await other.json()).toMatchObject({ code: 'conflict' })
    expect(worker.seen).toHaveLength(1)
  })

  it('runs again a retry of a change that answered an error or asked for acknowledgement', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const asked = boot({ outcomes: { publish: 'needs_acknowledgement' } })
    const blocked = boot({ outcomes: { publish: 'blocked' } })
    const keyed = (key: string) => ({ ...INPUTS.publish, idempotencyKey: key })

    const answers = [
      await wire(await post(asked, 'publish', keyed('con-avisos'), seeded.token)),
      await wire(await post(asked, 'publish', keyed('con-avisos'), seeded.token)),
      await wire(await post(blocked, 'publish', keyed('bloqueada'), seeded.token)),
      await wire(await post(blocked, 'publish', keyed('bloqueada'), seeded.token)),
    ]

    expect(answers.map(({ body }) => Reflect.get(Object(body), 'receipt'))).toEqual([
      expect.objectContaining({ key: 'con-avisos', replayed: false }),
      expect.objectContaining({ key: 'con-avisos', replayed: false }),
      expect.objectContaining({ key: 'bloqueada', replayed: false }),
      expect.objectContaining({ key: 'bloqueada', replayed: false }),
    ])
    expect([asked.seen.length, blocked.seen.length]).toEqual([2, 2])
  })

  it('points what a change publishes at the receipt of its operation, in the store of its site', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers })
    await worker.ready()
    const draft = { ...INPUTS.create_draft, slug: 'receipt-of-a-publish' }

    const saved = await wire(await post(worker, 'create_draft', draft, seeded.token))
    const entry = Object(Reflect.get(Object(saved.body), 'entry'))
    const published = await wire(
      await post(
        worker,
        'publish',
        { id: Reflect.get(entry, 'id'), version: Reflect.get(entry, 'version') },
        seeded.token,
      ),
    )
    const receipt = Object(Reflect.get(Object(published.body), 'receipt'))

    expect(Reflect.get(Object(published.body), 'outcome')).toBe('published')
    expect(
      await routed(worker.env.DB, SITE_KEY)
        .prepare('SELECT operation_id FROM publications WHERE site_id = ?1 AND entry_id = ?2')
        .bind(SITE_KEY, Reflect.get(entry, 'id'))
        .all(),
    ).toMatchObject({ results: [{ operation_id: Reflect.get(receipt, 'id') }] })
  })

  it('runs nothing without a token', async () => {
    const worker = boot()

    const response = await post(worker, 'list_reviews', {})

    expect(response.status).toBe(401)
    expect(worker.seen).toEqual([])
  })
})
