import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { allHandlers } from '../../src/ops/index.ts'
import { seedToken } from '../auth/support.ts'
import { routed } from '../support/store.ts'
import { boot, type Booted, restoreLogs, SITE_KEY } from './support.ts'

const handlers = allHandlers()

const db = routed(env.DB, SITE_KEY)

vi.setConfig({ testTimeout: 60_000 })

const LATER = '2026-11-11T12:00:00.000Z'

const URL_PARTS_FILE = 10_485_760 + 4096

afterEach(() => {
  restoreLogs()
})

interface Ready {
  readonly upload: {
    readonly id: string
    readonly parts: readonly { part: number; bytes: number }[]
    readonly expiresAt: string
  }
  readonly urls: readonly string[]
}

interface Answer extends Partial<Ready> {
  readonly outcome?: string
  readonly asset?: { readonly id: string; readonly format: string; readonly bytes: number }
  readonly problem?: { readonly message: string }
  readonly operation?: { readonly answer: { readonly upload?: unknown } }
}

function readyOf(answer: Answer): Ready {
  if (answer.outcome !== 'ready' || answer.upload === undefined || answer.urls === undefined) {
    throw new Error(JSON.stringify(answer))
  }
  return { upload: answer.upload, urls: answer.urls }
}

function png(size: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed])
  for (let at = 16; at < size; at += 97) bytes[at] = (at + seed) % 251
  return bytes
}

function pdf(size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes.set(new TextEncoder().encode('%PDF-1.7\n'))
  for (let at = 16; at < size; at += 4093) bytes[at] = (at / 4093) % 251
  return bytes
}

async function sha256Of(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function ops(worker: Booted, token: string) {
  return async (name: string, input: Record<string, unknown>) => {
    const answer = await worker.send(`/v1/ops/${name}`, {
      method: 'POST',
      token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    return { status: answer.status, body: await answer.json<Answer>() }
  }
}

function put(worker: Booted, url: string, bytes: Uint8Array) {
  return worker.sendRequest(
    new Request(url, {
      method: 'PUT',
      body: bytes,
      headers: { 'content-length': String(bytes.length) },
    }),
  )
}

async function request(
  call: ReturnType<typeof ops>,
  file: Uint8Array,
  extra: Record<string, unknown> = {},
): Promise<Ready> {
  const { body } = await call('request_upload', {
    idempotencyKey: `request-${crypto.randomUUID()}`,
    filename: 'file.bin',
    alt: 'A file',
    bytes: file.length,
    ...extra,
  })
  return readyOf(body)
}

async function putAll(worker: Booted, ready: Ready, file: Uint8Array) {
  let offset = 0
  const statuses: number[] = []
  for (const [index, { bytes }] of ready.upload.parts.entries()) {
    const answer = await put(worker, ready.urls[index] ?? '', file.subarray(offset, offset + bytes))
    statuses.push(answer.status)
    offset += bytes
  }
  return statuses
}

async function uploads(): Promise<number> {
  const row = await db
    .prepare('SELECT count(*) AS n FROM uploads WHERE site_id = ?')
    .bind(SITE_KEY)
    .first<{ n: number }>()
  return row?.n ?? 0
}

describe('an upload in two steps', () => {
  it('takes a small image by its URL with no Authorization, and keeps its URL out of the receipt', async () => {
    const writer = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const call = ops(worker, writer.token)
    const file = png(1024, 1)
    const sha256 = await sha256Of(file)
    const key = `request-${crypto.randomUUID()}`

    const asked = await call('request_upload', {
      idempotencyKey: key,
      filename: 'pixel.png',
      alt: 'A pixel',
      bytes: file.length,
      sha256,
    })
    const ready = readyOf(asked.body)
    const url = new URL(ready.urls[0] ?? '')
    const statuses = await putAll(worker, ready, file)
    const done = await call('complete_upload', {
      idempotencyKey: `complete-${crypto.randomUUID()}`,
      id: ready.upload.id,
    })
    const asset = done.body.asset
    const served = await worker.send(`/assets/${SITE_KEY}/${asset?.id ?? ''}`)
    const receipt = await call('get_operation', { key })
    const again = await call('request_upload', {
      idempotencyKey: `request-${crypto.randomUUID()}`,
      filename: 'again.png',
      alt: 'A pixel',
      bytes: file.length,
      sha256,
    })

    expect(ready.upload.parts).toEqual([{ part: 1, bytes: 1024 }])
    expect(ready.upload.expiresAt).toBe('2026-10-13T13:00:00.000Z')
    expect(url.pathname).toBe(`/uploads/${SITE_KEY}/${ready.upload.id}/1`)
    expect(url.searchParams.get('token')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(statuses).toEqual([200])
    expect([done.body.outcome, asset?.format, asset?.bytes]).toEqual(['created', 'image/png', 1024])
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(file)
    expect(JSON.stringify(receipt.body)).not.toContain('/uploads/')
    expect(receipt.body.operation?.answer.upload).toEqual({
      id: ready.upload.id,
      parts: [{ part: 1, bytes: 1024 }],
      expiresAt: '2026-10-13T13:00:00.000Z',
    })
    expect([again.body.outcome, again.body.asset?.id]).toEqual(['exists', asset?.id])
    expect(await uploads()).toBe(0)
  })

  it('takes a file of twelve megabytes in two parts, and stores only the hash of its token', async () => {
    const writer = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const call = ops(worker, writer.token)
    const file = pdf(12_000_000)

    const ready = await request(call, file)
    const token = new URL(ready.urls[0] ?? '').searchParams.get('token') ?? ''
    const kept = await db
      .prepare('SELECT token_hash FROM uploads WHERE id = ?')
      .bind(ready.upload.id)
      .first<{ token_hash: string }>()
    const statuses = await putAll(worker, ready, file)
    const done = await call('complete_upload', {
      idempotencyKey: `complete-${crypto.randomUUID()}`,
      id: ready.upload.id,
    })
    const asset = done.body.asset
    const served = await worker.send(`/assets/${SITE_KEY}/${asset?.id ?? ''}`)

    expect(ready.upload.parts).toEqual([
      { part: 1, bytes: 10_485_760 },
      { part: 2, bytes: 1_514_240 },
    ])
    expect(kept?.token_hash).toBe(await sha256Of(new TextEncoder().encode(token)))
    expect(statuses).toEqual([200, 200])
    expect([done.body.outcome, asset?.format, asset?.bytes]).toEqual([
      'created',
      'application/pdf',
      12_000_000,
    ])
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(file)
  })

  it('answers 404 to a wrong token, and 400 to a part of the wrong length', async () => {
    const writer = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const file = png(1024, 2)
    const ready = await request(ops(worker, writer.token), file)
    const url = new URL(ready.urls[0] ?? '')
    const token = url.searchParams.get('token') ?? ''
    const wrong = new URL(url)
    wrong.searchParams.set('token', `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`)

    const byWrongToken = await put(worker, wrong.href, file)
    const short = await put(worker, url.href, file.subarray(0, 1000))
    const shortBody = await short.json<{ problem: { message: string } }>()

    expect([byWrongToken.status, (await byWrongToken.json<{ code: string }>()).code]).toEqual([
      404,
      'not_found',
    ])
    expect([short.status, shortBody.problem.message]).toEqual([
      400,
      'Part 1 is 1000 bytes, and this upload expects 1024.',
    ])
    expect(
      (
        await db
          .prepare('SELECT etags FROM uploads WHERE id = ?')
          .bind(ready.upload.id)
          .first<{ etags: string }>()
      )?.etags,
    ).toBe('{}')
  })

  it('takes a part up to expiresAt and refuses the part and the completion after it', async () => {
    const writer = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const call = ops(worker, writer.token)
    const file = pdf(URL_PARTS_FILE)
    const ready = await request(call, file)

    worker.clock.set(ready.upload.expiresAt)
    const atExpiry = await put(worker, ready.urls[0] ?? '', file.subarray(0, 10_485_760))
    worker.clock.set('2026-10-13T13:00:00.001Z')
    const late = await put(worker, ready.urls[1] ?? '', file.subarray(10_485_760))
    const completed = await call('complete_upload', {
      idempotencyKey: `complete-${crypto.randomUUID()}`,
      id: ready.upload.id,
    })

    expect(atExpiry.status).toBe(200)
    expect(late.status).toBe(410)
    expect(completed.body.problem?.message).toBe(
      'The upload expired: its URLs take parts for 60 minutes.',
    )
  })

  it('refuses to complete the upload of another person, or one with parts missing, which it names', async () => {
    const writer = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const other = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const call = ops(worker, writer.token)
    const file = pdf(URL_PARTS_FILE)
    const ready = await request(call, file)
    await put(worker, ready.urls[1] ?? '', file.subarray(10_485_760))

    const byOther = await ops(worker, other.token)('complete_upload', {
      idempotencyKey: `complete-${crypto.randomUUID()}`,
      id: ready.upload.id,
    })
    const missing = await call('complete_upload', {
      idempotencyKey: `complete-${crypto.randomUUID()}`,
      id: ready.upload.id,
    })

    expect(byOther.body.problem?.message).toBe(
      'There is no upload of that id in this site: it was finished, aborted, or it expired.',
    )
    expect(missing.body.problem?.message).toBe('The upload is missing part 1 of 2.')
    expect(await uploads()).toBeGreaterThan(0)
    await db.prepare('DELETE FROM uploads WHERE site_id = ?').bind(SITE_KEY).run()
  })

  it('refuses a file that is not the sha256 it was asked with, and keeps nothing of it', async () => {
    const writer = await seedToken(db, SITE_KEY, { expiresAt: LATER })
    const worker = boot({ handlers, bindings: { MEDIA: env.MEDIA } })
    const call = ops(worker, writer.token)
    const file = png(1024, 3)
    const ready = await request(call, file, { sha256: await sha256Of(png(1024, 4)) })
    await putAll(worker, ready, file)

    const done = await call('complete_upload', {
      idempotencyKey: `complete-${crypto.randomUUID()}`,
      id: ready.upload.id,
    })
    const assets = await db
      .prepare('SELECT count(*) AS n FROM assets WHERE site_id = ? AND sha256 = ?')
      .bind(SITE_KEY, await sha256Of(file))
      .first<{ n: number }>()

    expect(done.body.outcome).toBe('refused')
    expect(done.body.problem?.message).toContain('Nothing was kept.')
    expect(assets?.n).toBe(0)
    expect(await uploads()).toBe(0)
    expect((await env.MEDIA.list({ prefix: `uploads/${SITE_KEY}/` })).objects).toEqual([])
  })
})
