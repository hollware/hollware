import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

async function journalOf(site: string) {
  const { results } = await routed(env.DB, site)
    .prepare(
      'SELECT seq, subject, entry_id, before, after FROM production_changes WHERE site_id = ?1 ORDER BY seq',
    )
    .bind(site)
    .all<{
      seq: number
      subject: string
      entry_id: string
      before: string | null
      after: string | null
    }>()
  return results
}

function side(json: string | null, names: ReadonlyMap<string, string>): string {
  if (json === null) return '-'
  const value: Record<string, unknown> = JSON.parse(json)
  if ('fromPath' in value) {
    return `${String(value['fromPath'])} to ${names.get(String(value['entryId'])) ?? '?'}`
  }
  const published = value['publishedRev'] === null ? '' : ' at its revision'
  return `${String(value['slugPath'])} #${String(value['position'])} ${String(value['status'])}${published}`
}

async function linesOf(site: string, names: ReadonlyMap<string, string>) {
  return (await journalOf(site)).map(
    (row) =>
      `${String(row.seq)} ${row.subject} of ${names.get(row.entry_id) ?? '?'}: ${side(row.before, names)} => ${side(row.after, names)}`,
  )
}

describe('the journal of what a site publishes', () => {
  it('writes the before and after of each change at the activation it raises, and nothing for a draft or a ChangeSet', async () => {
    const world = await newHelp('journal')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    const facturacion = await world.page('facturacion')
    const names = new Map([
      [pagos.id, 'pagos'],
      [envios.id, 'envios'],
      [facturacion.id, 'facturacion'],
    ])
    const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
    await world.publishAll('pagos', 'envios', 'facturacion')
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      markdown: page('Pagos', 'Un borrador.'),
    })
    await world.writer.updateDraft({
      id: envios.id,
      version: (await world.current('envios')).version,
      markdown: page('Envíos', 'En el ChangeSet.'),
      changeset: id,
    })
    await world.writer.moveEntry({
      id: envios.id,
      version: (await world.current('envios')).version + 1,
      slug: 'despachos',
      parent: 'facturacion',
      changeset: id,
    })
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      slug: 'cobros',
      parent: 'facturacion',
    })
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('cobros')).version,
      slug: 'abonos',
    })
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('abonos')).version,
      slug: 'cobros',
    })
    await world.writer.unpublish({ id: envios.id })

    expect(await linesOf(world.tenant.key, names)).toEqual([
      '1 entry of pagos: pagos #0 draft => pagos #0 published at its revision',
      '2 entry of envios: envios #1 draft => envios #1 published at its revision',
      '3 entry of facturacion: facturacion #2 draft => facturacion #2 published at its revision',
      '4 redirect of pagos: - => pagos to pagos',
      '5 entry of envios: envios #1 published at its revision => envios #0 published at its revision',
      '6 entry of facturacion: facturacion #2 published at its revision => facturacion #1 published at its revision',
      '7 entry of pagos: pagos #0 published at its revision => facturacion/cobros #0 published at its revision',
      '8 redirect of pagos: - => facturacion/cobros to pagos',
      '9 entry of pagos: facturacion/cobros #0 published at its revision => facturacion/abonos #0 published at its revision',
      '10 redirect of pagos: facturacion/cobros to pagos => -',
      '11 redirect of pagos: - => facturacion/abonos to pagos',
      '12 entry of pagos: facturacion/abonos #0 published at its revision => facturacion/cobros #0 published at its revision',
      '13 entry of envios: envios #0 published at its revision => envios #0 draft',
    ])
    expect((await world.writer.getChangeset({ id })).base).toEqual({
      releaseId: null,
      activationSeq: 13,
    })
  })

  it('writes a redirect pointed at another entry, and not one that is only touched', async () => {
    const world = await newHelp('journal-redirects')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    const names = new Map([
      [pagos.id, 'pagos'],
      [envios.id, 'envios'],
    ])
    await world.publishAll('pagos', 'envios')
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      slug: 'cobros',
    })
    const site = world.tenant.key
    const db = routed(env.DB, site)
    const touch = "UPDATE redirects SET updated_at = '2026-12-12T00:00:00.000Z' WHERE site_id = ?1"
    await db.prepare(touch).bind(site).run()
    await db
      .prepare('UPDATE redirects SET entry_id = ?2 WHERE site_id = ?1')
      .bind(site, envios.id)
      .run()

    expect((await linesOf(site, names)).slice(3)).toEqual([
      '4 entry of pagos: pagos #0 published at its revision => cobros #0 published at its revision',
      '5 redirect of envios: pagos to pagos => pagos to envios',
    ])
  })

  it('writes nothing when the draft of a published entry names another translation group, nor for a draft that moves', async () => {
    const world = await newHelp('journal-translations')
    const pagos = await world.page('pagos')
    const borrador = await world.page('borrador')
    await world.publishAll('pagos')
    await world.writer.moveEntry({
      id: borrador.id,
      version: (await world.current('borrador')).version,
      slug: 'boceto',
    })
    const site = world.tenant.key
    await routed(env.DB, site)
      .prepare("UPDATE entries SET translation_group = 'payments' WHERE id = ?1")
      .bind(pagos.id)
      .run()

    const journal = await journalOf(site)
    expect(journal.map((row) => [row.seq, row.entry_id])).toEqual([[1, pagos.id]])
  })

  it('is never changed nor deleted, and nor is a release', async () => {
    const world = await newHelp('journal-append-only')
    await world.page('pagos')
    await world.publishAll('pagos')
    const site = world.tenant.key
    const db = routed(env.DB, site)
    const release = (id: string) =>
      db
        .prepare(
          "INSERT INTO releases (id, site_id, seq, kind, created_at, updated_at) VALUES (?1, ?2, 1, 'genesis', ?3, ?3)",
        )
        .bind(id, site, '2026-12-12T00:00:00.000Z')
    await release('rel_genesis').run()
    const change = await db
      .prepare('SELECT id FROM production_changes WHERE site_id = ?1')
      .bind(site)
      .first<string>('id')

    await expect(
      db.prepare('UPDATE production_changes SET seq = 9 WHERE site_id = ?1').bind(site).run(),
    ).rejects.toThrow('append-only: a change of production is never changed')
    await expect(
      db.prepare('DELETE FROM production_changes WHERE site_id = ?1').bind(site).run(),
    ).rejects.toThrow('append-only: a change of production is never deleted')
    await expect(
      db
        .prepare(
          "INSERT INTO production_changes (id, site_id, seq, subject, subject_id, entry_id, after, created_at, updated_at) VALUES (?1, ?2, 2, 'entry', 'x', 'x', '{}', 'now', 'now')",
        )
        .bind(change, site)
        .run(),
    ).rejects.toThrow('append-only: a change of production with this id already exists')
    await expect(
      db.prepare('UPDATE releases SET seq = 9 WHERE site_id = ?1').bind(site).run(),
    ).rejects.toThrow('append-only: a release is never changed')
    await expect(
      db.prepare('DELETE FROM releases WHERE site_id = ?1').bind(site).run(),
    ).rejects.toThrow('append-only: a release is never deleted')
    await expect(release('rel_genesis').run()).rejects.toThrow(
      'append-only: a release with this id already exists',
    )
  })

  it('lets a release name the former person once its author is anonymized, and changes nothing else of it', async () => {
    const world = await newHelp('journal-release-author')
    const site = world.tenant.key
    const author = world.tenant.userId
    const db = routed(env.DB, site)
    const at = '2026-12-12T00:00:00.000Z'
    await db.batch([
      db
        .prepare(
          "INSERT INTO releases (id, site_id, seq, kind, created_at, updated_at) VALUES ('rel_genesis_author', ?1, 1, 'genesis', ?2, ?2)",
        )
        .bind(site, at),
      db
        .prepare(
          "INSERT INTO releases (id, site_id, seq, previous_id, kind, created_by, created_at, updated_at) VALUES ('rel_back_author', ?1, 2, 'rel_genesis_author', 'rollback', ?2, ?3, ?3)",
        )
        .bind(site, author, at),
    ])
    const former = "UPDATE releases SET created_by = 'usr_00000000000000000000000000'"
    await expect(db.prepare(`${former} WHERE id = 'rel_back_author'`).run()).rejects.toThrow(
      'append-only: a release is never changed',
    )
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (id, name, role, created_at, updated_at) VALUES ('usr_00000000000000000000000000', 'Former member', 'reviewer', ?1, ?1)",
    )
      .bind(at)
      .run()
    await db
      .prepare(
        'INSERT INTO anonymizations (id, site_id, user_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)',
      )
      .bind(`anm_${site}`, site, author, at)
      .run()

    await expect(
      db.prepare(`${former}, seq = 9 WHERE id = 'rel_back_author'`).run(),
    ).rejects.toThrow('append-only: a release is never changed')
    await expect(
      db
        .prepare(
          `${former}, operation_id = 'opn_01M9PRVZEPNMS2XMNAQMBC5N60' WHERE id = 'rel_back_author'`,
        )
        .run(),
    ).rejects.toThrow('append-only: a release is never changed')
    await expect(
      db
        .prepare("UPDATE releases SET created_by = ?1 WHERE id = 'rel_back_author'")
        .bind(author)
        .run(),
    ).rejects.toThrow('append-only: a release is never changed')
    await db.prepare(`${former} WHERE id = 'rel_back_author'`).run()
    expect(
      await db.prepare("SELECT seq, created_by FROM releases WHERE id = 'rel_back_author'").first(),
    ).toEqual({ seq: 2, created_by: 'usr_00000000000000000000000000' })
  })

  it('names the release the site publishes in the base of a ChangeSet, and its approval keeps it', async () => {
    const world = await newHelp('journal-release')
    const pagos = await world.page('pagos')
    await world.publishAll('pagos')
    const site = world.tenant.key
    const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      markdown: page('Pagos', 'Con tarjeta.'),
      changeset: id,
    })
    await routed(env.DB, site)
      .prepare("UPDATE sites SET release_id = 'rel_published' WHERE id = ?1")
      .bind(site)
      .run()
    const asked = await world.writer.requestReview({ changeset: id })
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(id),
    })
    const read = await world.writer.getChangeset({ id })

    expect([read.base, read.approval?.base]).toEqual([
      { releaseId: 'rel_published', activationSeq: 1 },
      { releaseId: 'rel_published', activationSeq: 1 },
    ])
  })
})
