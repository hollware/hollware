import { describe, expect, it, vi } from 'vitest'

import { allHandlers } from '../../src/ops/index.ts'
import { adminPerson, call } from './admin-session.ts'
import { boot, CONFIG, type Booted } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })

async function pendingReview(
  worker: Booted,
  token: string,
): Promise<{ readonly review: string; readonly seen: unknown }> {
  const made = await (
    await call(worker, token, '/v1/ops/create_changeset', { title: 'Launch' })
  ).json<{ changeset: { id: string } }>()
  await call(worker, token, '/v1/ops/create_draft', {
    collection: 'blog',
    locale: 'en',
    slug: `launch-${crypto.randomUUID().slice(0, 8)}`,
    markdown: '---\ntitle: Launch\n---\n\nIt ships.\n',
    changeset: made.changeset.id,
  })
  const asked = await (
    await call(worker, token, '/v1/ops/request_review', { changeset: made.changeset.id })
  ).json<{ changesetReview?: { id: string } }>()
  if (asked.changesetReview === undefined) throw new Error(JSON.stringify([made, asked]))
  const read = await (
    await call(worker, token, '/v1/ops/get_changeset', { id: made.changeset.id })
  ).json<{ changeset: { generation: number }; hash: string; base: unknown }>()
  return {
    review: asked.changesetReview.id,
    seen: { generation: read.changeset.generation, hash: read.hash, base: read.base },
  }
}

async function approving(
  worker: Booted,
  token: string,
  pending: { readonly review: string; readonly seen: unknown },
) {
  const answer = await call(worker, token, '/v1/ops/approve_review', {
    id: pending.review,
    seen: pending.seen,
  })
  const body = await answer.json<{ outcome?: string; code?: string; message?: string }>()
  return [answer.status, body.outcome ?? body.code]
}

const PASSKEY_ONLY = { ...CONFIG, auth: { decideWith: ['passkey'] } }

describe('who approves a ChangeSet', () => {
  it('is a person of the admin, however they signed in, and no token of the same person', async () => {
    const worker = boot({ handlers })
    const owner = await adminPerson(worker, 'owner', [], 'google')
    const review = await pendingReview(worker, owner.token)

    const byToken = await approving(worker, owner.token, review)
    const byAdmin = await approving(worker, owner.access, review)

    expect(byToken).toEqual([403, 'insufficient_scope'])
    expect(byAdmin).toEqual([200, 'approved'])
  })

  it('is signed in the way the installation asks for, when it asks for one', async () => {
    const worker = boot({ handlers, config: PASSKEY_ONLY })
    const owner = await adminPerson(worker, 'owner')
    const federated = await adminPerson(worker, 'owner', [], 'google')
    const pending = await pendingReview(worker, owner.token)

    const byProvider = await call(worker, federated.access, '/v1/ops/approve_review', {
      id: pending.review,
      seen: pending.seen,
    })
    const refusal = await byProvider.json<{ code: string; message: string }>()

    expect([byProvider.status, refusal.code]).toEqual([403, 'insufficient_scope'])
    expect(refusal.message).toContain('signed in with passkey')
    expect(await approving(worker, owner.access, pending)).toEqual([200, 'approved'])
  })
})
