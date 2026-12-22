import { HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'

import { seedToken } from '../auth/support.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { CANNED, INPUTS } from '../mcp/support.ts'
import { routed, siteSql } from '../support/store.ts'
import { boot, onlyCall, restoreLogs, SITE_KEY, wire } from './support.ts'

const handlers = allHandlers()

afterEach(() => {
  restoreLogs()
})

const LATER = '2026-11-11T12:00:00.000Z'

const PARENT = 'opn_01M9PRVZEPNMS2XMNAQMBC5N60'

function post(
  worker: ReturnType<typeof boot>,
  name: string,
  body: unknown,
  token?: string,
  headers: Record<string, string> = {},
) {
  return worker.send(`/v1/ops/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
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

  it('hands the operation a notify that queues each event as its first dispatch', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const sent: unknown[] = []
    const worker = boot({
      bindings: {
        EVENTS: {
          sendBatch: async (messages: Iterable<{ readonly body: unknown }>) => {
            for (const message of messages) sent.push(message.body)
          },
        },
      },
    })

    await post(worker, 'publish', INPUTS.publish, seeded.token)
    onlyCall(worker.seen).context.notify?.([
      'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
    ])
    await worker.settle()

    expect(sent).toEqual([
      { site: SITE_KEY, id: 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW', generation: 0 },
      { site: SITE_KEY, id: 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VX', generation: 0 },
    ])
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

  it('answers 404 unknown_section to a read of a section the entry has not', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot({
      overrides: {
        get_entry: async () => {
          throw new HollwareError(
            'unknown_section',
            'The revision read has no section sec_00000000000000ff: its sections are none.',
            'Name the sections by the ids that get_entry with outline gives.',
          )
        },
      },
    })

    const response = await post(
      worker,
      'get_entry',
      { ...INPUTS.get_entry, sections: ['sec_00000000000000ff'] },
      seeded.token,
    )

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'unknown_section' })
  })

  it.each([
    ['invalid_preview', 400],
    ['unauthorized', 401],
    ['insufficient_scope', 403],
    ['unknown_locale', 404],
    ['conflict', 409],
    ['output_too_large', 422],
    ['unavailable', 503],
    ['timeout', 504],
  ] as const)('answers the error %s of an operation with %i', async (code, status) => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot({
      overrides: {
        get_entry: async () => {
          throw new HollwareError(code, 'The operation refused.', 'Do what the fix says.')
        },
      },
    })

    const response = await post(worker, 'get_entry', INPUTS.get_entry, seeded.token)

    expect([response.status, Reflect.get(Object(await response.json()), 'code')]).toEqual([
      status,
      code,
    ])
  })

  it('answers 503 without a retry, which only restoring both fixes, and records the refusal while the site and its store do not match', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()
    await worker.ready()
    const store = siteSql(SITE_KEY)
    const held = await store
      .prepare('SELECT created_at FROM sites WHERE id = ?1')
      .bind(SITE_KEY)
      .first<{ created_at: string }>()
    const restore = store
      .prepare('UPDATE sites SET created_at = ?1 WHERE id = ?2')
      .bind(held?.created_at, SITE_KEY)
    await store
      .prepare('UPDATE sites SET created_at = ?1 WHERE id = ?2')
      .bind('2000-01-01T00:00:00.000Z', SITE_KEY)
      .run()
    try {
      const response = await post(worker, 'publish', INPUTS.publish, seeded.token)
      const recorded = await env.DB.prepare(
        "SELECT action, outcome, error_code FROM audit_log WHERE site_id = ?1 AND error_code = 'unavailable'",
      )
        .bind(SITE_KEY)
        .all()

      expect([response.status, response.headers.get('retry-after'), await response.json()]).toEqual(
        [
          503,
          null,
          {
            code: 'unavailable',
            message: 'The site and its content do not match.',
            fix: 'Restore the matching site and content together.',
          },
        ],
      )
      expect([recorded.results, worker.seen]).toEqual([
        [{ action: 'publish', outcome: 'failed', error_code: 'unavailable' }],
        [],
      ])
    } finally {
      await restore.run()
    }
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

  it('carries the run, parent and person of its headers to the operation', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const response = await post(worker, 'get_entry', INPUTS.get_entry, seeded.token, {
      'hollware-run': 'nightly',
      'hollware-parent-operation': PARENT,
      'hollware-on-behalf-of': seeded.userId,
    })

    expect(response.status).toBe(200)
    expect(onlyCall(worker.seen).context.run).toEqual({
      run: 'nightly',
      parent: PARENT,
      onBehalfOf: seeded.userId,
    })
  })

  it('refuses a run of its headers that is not valid with 400 invalid_input, and runs nothing', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const response = await post(worker, 'get_entry', INPUTS.get_entry, seeded.token, {
      'hollware-parent-operation': 'rev_01M9PRVZEPNMS2XMNAQMBC5N60',
    })

    expect(await wire(response)).toMatchObject({
      status: 400,
      body: {
        code: 'invalid_input',
        message: expect.stringMatching(/^The run declared in the headers is not valid: parent: /),
      },
    })
    expect(worker.seen).toEqual([])
  })

  it('keeps on the receipt of a change the run of its headers, and refuses one on behalf of no person of the site', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers })
    await worker.ready()
    const draft = (slug: string) => ({ ...INPUTS.create_draft, slug })

    const saved = await wire(
      await post(worker, 'create_draft', draft('run-of-headers'), seeded.token, {
        'hollware-run': 'run-of-headers',
        'hollware-on-behalf-of': seeded.userId,
      }),
    )
    const refused = await wire(
      await post(worker, 'create_draft', draft('on-behalf-of-nobody'), seeded.token, {
        'hollware-run': 'run-of-headers',
        'hollware-on-behalf-of': 'usr_01M9PRVZEPNMS2XMNAQMBC5N60',
      }),
    )
    const listed = await wire(
      await post(worker, 'list_operations', { run: 'run-of-headers' }, seeded.token),
    )

    expect(saved.status).toBe(200)
    expect(refused).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
    expect(Reflect.get(Object(listed.body), 'operations')).toEqual([
      expect.objectContaining({
        name: 'create_draft',
        run: 'run-of-headers',
        onBehalfOf: seeded.userId,
        agent: seeded.tokenId,
      }),
    ])
  })
})
