import { env } from 'cloudflare:workers'
import { HollwareError } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

async function rows<Row>(site: string, query: string): Promise<Row[]> {
  const { results } = await routed(env.DB, site).prepare(query).bind(site).all<Row>()
  return results
}

const countOf = async (site: string, table: string) =>
  (await rows<{ n: number }>(site, `SELECT count(*) AS n FROM ${table} WHERE site_id = ?1`))[0]?.n

async function released(label: string) {
  const world = await newHelp(label)
  const pagos = await world.page('pagos')
  const envios = await world.page('envios')
  const cambios = await world.page('cambios')
  const avisos = await world.page('avisos')
  await world.publishAll('pagos', 'envios', 'cambios', 'avisos')
  await world.page('plazos', 'cambios')
  const write = async (slug: string, body: string, changeset?: string) => {
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug,
      ...(changeset === undefined ? {} : { changeset }),
    })
    const saved = await world.writer.updateDraft({
      id: inIt.entry?.id ?? '',
      version: inIt.entry?.version ?? 0,
      markdown: page(slug, body),
      ...(changeset === undefined ? {} : { changeset }),
    })
    if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
    return saved.entry
  }
  const goLive = async (body: string) => {
    const id = (await world.writer.createChangeset({ title: body })).changeset.id
    await write('pagos', body, id)
    const asked = await world.writer.requestReview({ changeset: id })
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(id),
    })
    const generation = (await world.writer.getChangeset({ id })).changeset?.generation ?? -1
    const activated = await world.approver.activateChangeset({ id, generation })
    if (activated.release === undefined) throw new Error(JSON.stringify(activated))
    return { changeset: id, release: activated.release.id }
  }
  const publishNow = async (slug: string, body: string) => {
    const saved = await write(slug, body)
    const published = await world.writer.publish({
      id: saved?.id ?? '',
      version: saved?.version ?? 0,
    })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
  }
  const live = async (slug: string) =>
    (await agent(world.reader).getEntry({ collection: 'help', locale: 'es', slug })).entry
  const first = await goLive('Con tarjeta.')
  return { world, pagos, envios, cambios, avisos, first, goLive, write, publishNow, live }
}

describe('the rollback of a release', () => {
  it('brings back what the release published: changed, unpublished, born later and moved entries, and redirects', async () => {
    const { world, pagos, envios, cambios, avisos, first, write, publishNow, live } =
      await released('rollback-whole')
    const site = world.tenant.key
    await world.writer.unpublish({ id: avisos.id })
    const hidden = await world.current('avisos')
    await world.writer.deleteEntry({ id: avisos.id, version: hidden.version })
    await publishNow('envios', 'Por avión.')
    await world.writer.unpublish({ id: pagos.id })
    await write('pagos', 'Un borrador que queda.')
    const nueva = await world.page('nueva')
    await world.publishAll('nueva')
    const moved = await world.current('cambios')
    await world.writer.moveEntry({ id: cambios.id, version: moved.version, slug: 'devoluciones' })
    const outbox = await countOf(site, 'outbox')
    const published = await countOf(site, 'publications')

    const answer = await world.approver.rollbackRelease({
      id: first.release,
      seen: await world.base(),
    })
    const tree = await rows<{ slug: string; slug_path: string; status: string }>(
      site,
      'SELECT slug, slug_path, status FROM entries WHERE site_id = ?1 AND deleted_at IS NULL ORDER BY slug_path',
    )
    const head = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })

    expect(answer.outcome).toBe('rolled_back')
    expect([answer.release?.kind, answer.release?.targetId, answer.release?.current]).toEqual([
      'rollback',
      first.release,
      true,
    ])
    expect(answer.restored?.toSorted()).toEqual(
      [pagos.id, envios.id, cambios.id, nueva.id, avisos.id].toSorted(),
    )
    expect((await live('pagos'))?.markdown).toContain('Con tarjeta.')
    expect((await live('envios'))?.markdown).toContain('Texto de envios.')
    expect(await live('nueva')).toBeUndefined()
    expect((await live('cambios'))?.slugPath).toBe('cambios')
    expect(tree).toEqual([
      { slug: 'avisos', slug_path: 'avisos', status: 'published' },
      { slug: 'cambios', slug_path: 'cambios', status: 'published' },
      { slug: 'plazos', slug_path: 'cambios/plazos', status: 'draft' },
      { slug: 'envios', slug_path: 'envios', status: 'published' },
      { slug: 'nueva', slug_path: 'nueva', status: 'draft' },
      { slug: 'pagos', slug_path: 'pagos', status: 'published' },
    ])
    expect(head.entry?.markdown).toContain('Un borrador que queda.')
    const lastOf = async (id: string) =>
      rows<{ action: string; live: number | null }>(
        site,
        `SELECT p.action, p.revision_id = e.published_rev AS live FROM publications AS p
          JOIN entries AS e ON e.id = p.entry_id
          WHERE p.site_id = ?1 AND p.entry_id = '${id}' ORDER BY p.rowid DESC LIMIT 1`,
      )
    expect([...(await lastOf(pagos.id)), ...(await lastOf(nueva.id))]).toEqual([
      { action: 'publish', live: 1 },
      { action: 'unpublish', live: null },
    ])
    expect(await countOf(site, 'redirects')).toBe(0)
    expect((await countOf(site, 'outbox')) ?? 0).toBe((outbox ?? 0) + 5)
    expect((await countOf(site, 'publications')) ?? 0).toBe((published ?? 0) + 4)
    expect(await world.writer.listRedirects({ collection: 'help', locale: 'es' })).toMatchObject({
      redirects: [],
    })
  })

  it('tells the address it takes off, not the one the page had in the release', async () => {
    const { world, goLive } = await released('rollback-told')
    const nueva = await world.page('nueva')
    const second = await goLive('Con efectivo.')
    await world.publishAll('nueva')
    const { version } = await world.current('nueva')
    await world.writer.moveEntry({ id: nueva.id, version, slug: 'novedad' })

    await world.approver.rollbackRelease({ id: second.release, seen: await world.base() })

    const [told] = await rows<{ payload: string }>(
      world.tenant.key,
      `SELECT payload FROM outbox WHERE site_id = ?1 AND entry_id = '${nueva.id}'
        AND kind = 'entry.unpublished'`,
    )
    expect(JSON.parse(told?.payload ?? '{}')).toMatchObject({
      entry: { slug: 'novedad' },
      path: '/ayuda/novedad/',
    })
  })

  it('goes forward again to a later release, and answers unchanged when nothing moved since', async () => {
    const { world, first, goLive, live } = await released('rollback-forward')
    const second = await goLive('Con efectivo.')

    const back = await world.approver.rollbackRelease({
      id: first.release,
      seen: await world.base(),
    })
    const forward = await world.approver.rollbackRelease({
      id: second.release,
      seen: await world.base(),
    })
    const again = await world.approver.rollbackRelease({
      id: second.release,
      seen: await world.base(),
    })
    const listed = await world.writer.listReleases({})
    const draft = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
    await world.writer.updateDraft({
      id: draft.entry?.id ?? '',
      version: draft.entry?.version ?? 0,
      markdown: page('Pagos, en borrador', 'Todavía no.'),
    })

    expect([back.outcome, forward.outcome, again.outcome]).toEqual([
      'rolled_back',
      'rolled_back',
      'unchanged',
    ])
    expect((await live('pagos'))?.markdown).toContain('Con efectivo.')
    expect(listed.releases.map(({ kind, targetId, current }) => [kind, targetId, current])).toEqual(
      [
        ['rollback', second.release, true],
        ['rollback', first.release, false],
        ['changeset', null, false],
        ['changeset', null, false],
        ['genesis', null, false],
      ],
    )
    expect((await world.writer.getRelease({ id: forward.release?.id ?? '' })).changes).toEqual([
      {
        subject: 'entry',
        id: expect.stringMatching(/^ent_/),
        entryId: expect.stringMatching(/^ent_/),
        path: 'pagos',
        entry: { collection: 'help', locale: 'es', slugPath: 'pagos', title: 'pagos' },
      },
    ])
  })

  it('undoes only what the person saw: a site that published since answers conflict and writes nothing', async () => {
    const { world, first, publishNow, live } = await released('rollback-seen')
    await publishNow('envios', 'Por avión.')
    const seen = await world.base()
    await publishNow('envios', 'Por barco.')
    const before = await live('pagos')

    const refused = await world.approver.rollbackRelease({ id: first.release, seen })
    const after = await live('pagos')
    const current = await world.approver.rollbackRelease({
      id: first.release,
      seen: await world.base(),
    })

    expect([refused.outcome, after]).toEqual(['conflict', before])
    expect(current.outcome).toBe('rolled_back')
  })

  it('lets one of twenty concurrent rollbacks win, and the others write nothing', async () => {
    const { world, first, publishNow } = await released('rollback-race')
    await publishNow('envios', 'Por avión.')
    const site = world.tenant.key

    const seen = await world.base()
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, at) =>
        world.approver.rollbackRelease({
          id: first.release,
          seen,
          idempotencyKey: `race-${String(at)}`,
        }),
      ),
    )

    expect(answers.filter(({ outcome }) => outcome === 'rolled_back')).toHaveLength(1)
    expect(answers.filter(({ outcome }) => outcome === 'conflict')).toHaveLength(19)
    expect(
      await rows(site, "SELECT id FROM releases WHERE site_id = ?1 AND kind = 'rollback'"),
    ).toHaveLength(1)
  })

  it('answers twenty rollbacks with one key as the one it made, and one key aimed at another release as a conflict', async () => {
    const { world, first, goLive, publishNow } = await released('rollback-one-key')
    const second = await goLive('Con efectivo.')
    await publishNow('envios', 'Por avión.')

    const seen = await world.base()
    const same = await Promise.all(
      Array.from({ length: 20 }, () =>
        world.operator.rollbackRelease({ id: first.release, seen, idempotencyKey: 'same' }),
      ),
    )
    await publishNow('envios', 'Por barco.')
    const mixedSeen = await world.base()
    const mixed = await Promise.allSettled([
      world.operator.rollbackRelease({
        id: first.release,
        seen: mixedSeen,
        idempotencyKey: 'mixed',
      }),
      world.operator.rollbackRelease({
        id: second.release,
        seen: mixedSeen,
        idempotencyKey: 'mixed',
      }),
    ])

    expect(same.filter(({ receipt }) => receipt?.replayed === false)).toHaveLength(1)
    expect(same.filter(({ receipt }) => receipt?.replayed === true)).toHaveLength(19)
    expect(new Set(same.map(({ release }) => release?.id)).size).toBe(1)
    expect(
      mixed
        .map((settled) =>
          settled.status === 'fulfilled'
            ? settled.value.outcome
            : settled.reason instanceof HollwareError &&
                settled.reason.message.includes('idempotencyKey mixed')
              ? `${settled.reason.code} of the key`
              : String(settled.reason),
        )
        .toSorted(),
    ).toEqual(['conflict of the key', 'rolled_back'])
  })

  it('answers a retry with the same key as the rollback it made, replayed, and refuses that key for another release', async () => {
    const { world, first, goLive, publishNow } = await released('rollback-replay')
    const second = await goLive('Con efectivo.')
    await publishNow('envios', 'Por avión.')

    const seen = await world.base()
    const made = await world.operator.rollbackRelease({
      id: first.release,
      seen,
      idempotencyKey: 'k',
    })
    const retried = await world.operator.rollbackRelease({
      id: first.release,
      seen,
      idempotencyKey: 'k',
    })
    const other = world.operator.rollbackRelease({
      id: second.release,
      seen: await world.base(),
      idempotencyKey: 'k',
    })

    expect([made.receipt?.replayed, retried.receipt?.replayed, retried.release?.id]).toEqual([
      false,
      true,
      made.release?.id,
    ])
    await expect(other).rejects.toMatchObject({ code: 'conflict' })
    expect(
      await rows(
        world.tenant.key,
        "SELECT operation_id FROM releases WHERE site_id = ?1 AND kind = 'rollback'",
      ),
    ).toEqual([{ operation_id: made.receipt?.id }])
  })

  it('is only for a person of the admin, and voids an approval made before it', async () => {
    const { world, first, goLive, write } = await released('rollback-gate')
    await goLive('Con efectivo.')
    const pending = (await world.writer.createChangeset({ title: 'Later' })).changeset.id
    await write('envios', 'Por barco.', pending)
    const asked = await world.writer.requestReview({ changeset: pending })
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(pending),
    })

    await expect(
      world.writer.rollbackRelease({ id: first.release, seen: await world.base() }),
    ).rejects.toMatchObject({
      code: 'insufficient_scope',
    })
    await world.approver.rollbackRelease({ id: first.release, seen: await world.base() })
    const read = await world.writer.getChangeset({ id: pending })

    expect(read.approval).toMatchObject({ status: 'void', reason: 'production_moved' })
  })

  it('gives two entries back the slugs they swapped, and the redirect a move took away', async () => {
    const { world, pagos, envios, cambios, goLive, live } = await released('rollback-swap')
    const at = async (id: string, slug: string) => {
      const found = await world.writer.listEntries({ collection: 'help', locale: 'es' })
      const entry = found.entries.find((one) => one.id === id)
      const moved = await world.writer.moveEntry({ id, version: entry?.version ?? 0, slug })
      if (moved.outcome !== 'moved') throw new Error(JSON.stringify(moved))
    }
    await at(cambios.id, 'devoluciones')
    const second = await goLive('Con efectivo.')
    await at(cambios.id, 'cambios')
    await at(pagos.id, 'cobros')
    await at(envios.id, 'pagos')
    await at(pagos.id, 'envios')

    const answer = await world.operator.rollbackRelease({
      id: second.release,
      seen: await world.base(),
    })
    const redirects = await world.writer.listRedirects({ collection: 'help', locale: 'es' })

    expect(answer.outcome).toBe('rolled_back')
    expect([(await live('pagos'))?.id, (await live('envios'))?.id]).toEqual([pagos.id, envios.id])
    expect((await live('devoluciones'))?.id).toBe(cambios.id)
    expect(redirects.redirects.map(({ fromPath }) => fromPath)).toEqual(['/ayuda/cambios/'])
    const named = await world.writer.getRelease({ id: answer.release?.id ?? '' })
    expect(
      named.changes?.map(({ subject, path, entry }) => [subject, path, entry?.slugPath]),
    ).toEqual([
      ['redirect', 'devoluciones', 'devoluciones'],
      ['redirect', 'cobros', 'pagos'],
      ['redirect', 'cambios', 'devoluciones'],
      ['entry', 'pagos', 'pagos'],
      ['entry', 'envios', 'envios'],
      ['entry', 'devoluciones', 'devoluciones'],
    ])
    expect(
      await rows(
        world.tenant.key,
        `SELECT subject, before IS NULL AS born, after IS NULL AS gone FROM production_changes
          WHERE site_id = ?1 AND operation_id = '${answer.receipt?.id ?? ''}' ORDER BY seq`,
      ),
    ).toEqual([
      { subject: 'redirect', born: 0, gone: 1 },
      { subject: 'redirect', born: 0, gone: 1 },
      { subject: 'redirect', born: 1, gone: 0 },
      { subject: 'entry', born: 0, gone: 0 },
      { subject: 'entry', born: 0, gone: 0 },
      { subject: 'entry', born: 0, gone: 0 },
    ])
    const pages = [
      await world.writer.getRelease({ id: answer.release?.id ?? '', limit: 4 }),
      await world.writer.getRelease({ id: answer.release?.id ?? '', limit: 4, cursor: '4' }),
    ]
    expect(
      pages.map(({ changes, total, nextCursor }) => [
        changes?.map(({ subject, path }) => `${subject} ${path}`),
        total,
        nextCursor,
      ]),
    ).toEqual([
      [['redirect devoluciones', 'redirect cobros', 'redirect cambios', 'entry pagos'], 6, '4'],
      [['entry envios', 'entry devoluciones'], 6, null],
    ])
  })

  it('writes nothing when a slug it gives back is held now by an entry it does not move', async () => {
    const { world, cambios, first } = await released('rollback-taken')
    const moved = await world.current('cambios')
    await world.writer.moveEntry({ id: cambios.id, version: moved.version, slug: 'devoluciones' })
    await world.page('cambios')
    const before = await world.writer.listReleases({})

    expect(
      await world.approver.rollbackRelease({ id: first.release, seen: await world.base() }),
    ).toEqual({
      outcome: 'taken',
    })
    expect(await world.writer.listReleases({})).toEqual(before)
  })

  it('writes nothing when a place among siblings it gives back is held now by a draft', async () => {
    const { world, avisos, first } = await released('rollback-place')
    const moved = await world.current('avisos')
    await world.writer.moveEntry({ id: avisos.id, version: moved.version, parent: 'cambios' })
    const nuevo = await world.page('nuevo')
    const site = world.tenant.key
    const tree = () =>
      rows<{ slug: string; position: number }>(
        site,
        'SELECT slug, position FROM entries WHERE site_id = ?1 AND parent_id IS NULL ORDER BY position',
      )
    const before = await tree()

    expect(
      await world.approver.rollbackRelease({ id: first.release, seen: await world.base() }),
    ).toEqual({
      outcome: 'taken',
    })
    expect(await tree()).toEqual(before)
    expect(nuevo.position).toBe(3)
  })

  it('pages the releases, newest first', async () => {
    const { world, first, goLive } = await released('rollback-pages')
    const second = await goLive('Con efectivo.')

    const one = await world.writer.listReleases({ limit: 2 })
    const two = await world.writer.listReleases({ limit: 2, cursor: one.nextCursor ?? '' })

    expect(one.releases.map(({ id }) => id)).toEqual([second.release, first.release])
    expect([two.releases.map(({ kind }) => kind), two.nextCursor]).toEqual([['genesis'], null])
  })

  it('answers not_found for a release the site does not have', async () => {
    const { world } = await released('rollback-missing')

    expect(
      await world.approver.rollbackRelease({
        id: 'rel_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
        seen: await world.base(),
      }),
    ).toEqual({
      outcome: 'not_found',
    })
    expect(await world.writer.getRelease({ id: 'rel_01JAB3XQ8ZK4M6N2P5R7S9T0VX' })).toEqual({
      outcome: 'not_found',
    })
  })
})
