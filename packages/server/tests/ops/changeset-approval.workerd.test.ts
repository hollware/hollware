import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { routed } from '../support/store.ts'

import { newHelp } from './help.ts'
import { agent, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

async function withChangeset(label: string) {
  const world = await newHelp(label)
  const pagos = await world.page('pagos')
  await world.page('envios')
  await world.publishAll('pagos', 'envios')
  const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
  const edit = async (body: string) => {
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    const saved = await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: page('Pagos', body),
      changeset: id,
    })
    if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
  }
  const ask = async () => {
    const asked = await world.writer.requestReview({ changeset: id })
    if (asked.changesetReview === undefined) throw new Error(`not asked: ${JSON.stringify(asked)}`)
    return asked.changesetReview
  }
  const read = async () => world.writer.getChangeset({ id })
  return { world, pagos, id, edit, ask, read }
}

describe('the approval of a ChangeSet', () => {
  it('records the generation, its hash and what the site publishes, publishes nothing, and is valid until the ChangeSet changes', async () => {
    const { world, id, edit, ask, read } = await withChangeset('approval-valid')
    await edit('Con tarjeta.')
    const asked = await ask()
    const pending = await read()

    const approved = await world.approver.approveReview({
      id: asked.id,
      seen: await world.seen(id),
    })
    const after = await read()
    const live = await agent(world.reader).getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
    })
    await edit('Con transferencia.')
    const changed = await read()

    expect([asked.status, asked.generation, pending.review?.id]).toEqual(['pending', 1, asked.id])
    expect(approved.outcome).toBe('approved')
    expect(approved.changesetReview).toMatchObject({
      status: 'approved',
      generation: 1,
      hash: pending.hash,
      decision: 1,
      base: { releaseId: null, activationSeq: 2 },
    })
    expect([after.review, after.approval?.status, after.approval?.reason]).toEqual([
      null,
      'valid',
      null,
    ])
    expect(live.entry?.markdown).toContain('Texto de pagos.')
    expect([
      changed.changeset?.generation,
      changed.approval?.status,
      changed.approval?.reason,
    ]).toEqual([2, 'void', 'changed'])
  })

  it('is void once what the site publishes moves, even when it comes back as it was', async () => {
    const { world, id, edit, ask, read } = await withChangeset('approval-production')
    await edit('Con tarjeta.')
    const asked = await ask()
    await world.approver.approveReview({ id: asked.id, seen: await world.seen(id) })
    const envios = await world.current('envios')

    await world.writer.updateDraft({
      id: envios.id,
      version: envios.version,
      markdown: page('Envíos', 'Otro texto.'),
    })
    await world.publishAll('envios')
    const back = await world.current('envios')
    await world.writer.updateDraft({
      id: back.id,
      version: back.version,
      markdown: `---\ntitle: Página envios\n---\n\nTexto de envios.\n`,
    })
    await world.publishAll('envios')
    const now = await read()

    expect(now.base).toEqual({ releaseId: null, activationSeq: 4 })
    expect(now.approval).toMatchObject({
      status: 'void',
      reason: 'production_moved',
      generation: 1,
      base: { releaseId: null, activationSeq: 2 },
    })
  })

  it('answers conflict for a ChangeSet that changed since it was asked, and a new request takes its place, once', async () => {
    const { world, id, edit, ask, read } = await withChangeset('approval-conflict')
    await edit('Con tarjeta.')
    const first = await ask()
    await edit('Con efectivo.')

    const refused = await world.approver.approveReview({ id: first.id, seen: await world.seen(id) })
    const second = await ask()
    const again = await world.writer.requestReview({ changeset: id })
    const firstNow = await world.approver.approveReview({
      id: first.id,
      seen: await world.seen(id),
    })

    expect([refused.outcome, refused.changesetReview?.status]).toEqual(['conflict', 'pending'])
    expect([second.generation, (await read()).review?.id]).toEqual([2, second.id])
    expect([again.outcome, again.changesetReview?.id]).toEqual(['conflict', second.id])
    expect([firstNow.outcome, firstNow.changesetReview?.status]).toEqual([
      'not_pending',
      'cancelled',
    ])
  })

  it('approves only what the person saw: a ChangeSet or a site that moved since answers conflict', async () => {
    const { world, id, edit, ask, read } = await withChangeset('approval-seen')
    await edit('Con tarjeta.')
    const asked = await ask()
    const shown = await world.seen(id)
    const envios = await world.current('envios')
    await world.writer.updateDraft({
      id: envios.id,
      version: envios.version,
      markdown: page('Envíos', 'Gratis.'),
    })
    await world.publishAll('envios')

    const unseen = await world.approver.approveReview({ id: asked.id }).catch((error) => error)
    const moved = await world.approver.approveReview({ id: asked.id, seen: shown })
    const otherHash = await world.approver.approveReview({
      id: asked.id,
      seen: { ...(await world.seen(id)), hash: 'f'.repeat(64) },
    })
    const otherGeneration = await world.approver.approveReview({
      id: asked.id,
      seen: { ...(await world.seen(id)), generation: 0 },
    })
    const current = await world.approver.approveReview({ id: asked.id, seen: await world.seen(id) })

    expect(unseen).toMatchObject({ code: 'invalid_input' })
    expect(
      [moved, otherHash, otherGeneration].map((answer) => [
        answer.outcome,
        answer.changesetReview?.status,
      ]),
    ).toEqual([
      ['conflict', 'pending'],
      ['conflict', 'pending'],
      ['conflict', 'pending'],
    ])
    expect([current.outcome, current.changesetReview?.base]).toEqual([
      'approved',
      { releaseId: null, activationSeq: shown.base.activationSeq + 1 },
    ])
    expect((await read()).approval?.status).toBe('valid')
  })

  it('approves in the store only while the ChangeSet and what the site publishes are where the approval read them', async () => {
    const { world, pagos, edit, ask } = await withChangeset('approval-store')
    await edit('Con tarjeta.')
    const asked = await ask()
    const decide = (generation: number, activationSeq: number) =>
      world.plain.decideChangesetReview(world.tenant.key, {
        id: asked.id,
        status: 'approved',
        userId: asked.requestedBy,
        note: null,
        base: { generation, releaseId: null, activationSeq },
      })

    const excluded = world.approver.approveReview({ id: asked.id, exclude: [pagos.id] })
    await expect(excluded).rejects.toMatchObject({ code: 'invalid_input' })
    const staleSite = await decide(1, 1)
    const staleChangeset = await decide(0, 2)
    const current = await decide(1, 2)

    expect(
      [staleSite, staleChangeset, current].map((answer) => [
        answer.outcome,
        'review' in answer ? answer.review.status : null,
      ]),
    ).toEqual([
      ['changed', 'pending'],
      ['changed', 'pending'],
      ['decided', 'approved'],
    ])
  })

  it('holds only for the hash it names: approving another answers conflict, and one approved for another is void', async () => {
    const other = 'f'.repeat(64)
    const named = async (site: string, review: string) =>
      routed(env.DB, site)
        .prepare('UPDATE changeset_reviews SET hash = ?2 WHERE site_id = ?1 AND id = ?3')
        .bind(site, other, review)
        .run()
    const asking = await withChangeset('approval-hash-ask')
    await asking.edit('Con tarjeta.')
    const pending = await asking.ask()
    await named(asking.world.tenant.key, pending.id)
    const refused = await asking.world.approver.approveReview({
      id: pending.id,
      seen: await asking.world.seen(asking.id),
    })
    const approving = await withChangeset('approval-hash-read')
    await approving.edit('Con tarjeta.')
    const asked = await approving.ask()
    await approving.world.approver.approveReview({
      id: asked.id,
      seen: await approving.world.seen(approving.id),
    })
    await named(approving.world.tenant.key, asked.id)
    const read = await approving.read()

    expect([refused.outcome, refused.changesetReview?.status]).toEqual(['conflict', 'pending'])
    expect([read.approval?.status, read.approval?.reason, read.approval?.hash]).toEqual([
      'void',
      'changed',
      other,
    ])
  })

  it('numbers each decision on the ChangeSet, a rejection and changes asked for included', async () => {
    const { world, id, edit, ask, read } = await withChangeset('approval-decisions')
    await edit('Con tarjeta.')
    const rejected = await world.writer.rejectReview({ id: (await ask()).id, reason: 'Not now.' })
    const changes = await world.writer.requestChanges({ id: (await ask()).id, note: 'Shorter.' })
    const approved = await world.approver.approveReview({
      id: (await ask()).id,
      seen: await world.seen(id),
    })

    expect(
      [rejected, changes, approved].map((answer) => [
        answer.outcome,
        answer.changesetReview?.decision,
        answer.changesetReview?.note,
      ]),
    ).toEqual([
      ['rejected', 1, 'Not now.'],
      ['changes_requested', 2, 'Shorter.'],
      ['approved', 3, null],
    ])
    expect((await read()).approval?.decision).toBe(3)
  })

  it('cancels the pending review of a ChangeSet that is abandoned', async () => {
    const { world, id, edit, ask, read } = await withChangeset('approval-abandon')
    await edit('Con tarjeta.')
    const asked = await ask()

    await world.writer.abandonChangeset({ id })
    const approved = await world.approver.approveReview({
      id: asked.id,
      seen: await world.seen(id),
    })

    expect([approved.outcome, approved.changesetReview?.status]).toEqual([
      'not_pending',
      'cancelled',
    ])
    expect((await read()).review).toBeNull()
  })

  it('is blocked by the errors of the contracts, when asked and when approved', async () => {
    const { world, pagos, id, edit, ask } = await withChangeset('approval-blocked')
    await edit('Ver [envíos](/ayuda/envios/) y [nada](/ayuda/nada/).')
    const blocked = await world.writer.requestReview({ changeset: id })
    await edit('Ver [envíos](/ayuda/envios/).')
    const asked = await ask()
    await world.writer.unpublish({ id: (await world.current('envios')).id })

    const refused = await world.approver.approveReview({ id: asked.id, seen: await world.seen(id) })

    expect([blocked.outcome, blocked.failedEntry]).toEqual(['blocked', pagos.id])
    expect([refused.outcome, refused.failedEntry, refused.changesetReview?.status]).toEqual([
      'blocked',
      pagos.id,
      'pending',
    ])
  })

  it('is of a ChangeSet or of entries, never both, and never of a ChangeSet that changes nothing', async () => {
    const { world, pagos, id } = await withChangeset('approval-mix')

    for (const mixed of [
      { id: pagos.id },
      { version: pagos.version },
      { group: [{ id: pagos.id, version: pagos.version }] },
    ]) {
      await expect(world.writer.requestReview({ changeset: id, ...mixed })).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'A review is of a ChangeSet or of entries, and both were given.',
      })
    }
    await expect(world.writer.requestReview({ changeset: id })).rejects.toMatchObject({
      code: 'invalid_input',
      message: `The ChangeSet ${id} changes nothing yet, so there is nothing to review.`,
    })
  })
})
