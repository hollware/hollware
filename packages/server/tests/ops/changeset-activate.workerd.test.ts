import { defineCollection, defineConfig, resolveConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { ContentStore } from '../../src/ports.ts'
import { routed } from '../support/store.ts'
import { newHelp, rowsOf } from './help.ts'
import { agent, ALL_SCOPES, contextFor, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

async function rows<Row>(site: string, query: string): Promise<Row[]> {
  const { results } = await routed(env.DB, site).prepare(query).bind(site).all<Row>()
  return results
}

const releasesOf = (site: string) =>
  rows<{ id: string; kind: string; seq: number; previous_id: string | null }>(
    site,
    'SELECT id, kind, seq, previous_id FROM releases WHERE site_id = ?1 ORDER BY seq, kind DESC',
  )

const countOf = async (site: string, table: string) =>
  (await rows<{ n: number }>(site, `SELECT count(*) AS n FROM ${table} WHERE site_id = ?1`))[0]?.n

async function approved(label: string, wrap?: (store: ContentStore) => ContentStore) {
  const world = await newHelp(label, wrap)
  const pagos = await world.page('pagos')
  await world.page('envios')
  await world.publishAll('pagos', 'envios')
  const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
  const edit = async (slug: string, body: string) => {
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug,
      changeset: id,
    })
    const saved = await world.writer.updateDraft({
      id: inIt.entry?.id ?? '',
      version: inIt.entry?.version ?? 0,
      markdown: page(slug, body),
      changeset: id,
    })
    if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
  }
  const create = async (slug: string) => {
    const created = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug,
      markdown: page(slug, `Nueva ${slug}.`),
      changeset: id,
    })
    if (created.entry === undefined) throw new Error(`not created: ${JSON.stringify(created)}`)
    return created.entry
  }
  const approve = async () => {
    const asked = await world.writer.requestReview({ changeset: id })
    const review = asked.changesetReview?.id ?? ''
    const decided = await world.approver.approveReview({ id: review, seen: await world.seen(id) })
    if (decided.outcome !== 'approved') throw new Error(`not approved: ${JSON.stringify(decided)}`)
    return (await world.writer.getChangeset({ id })).changeset?.generation ?? -1
  }
  return { world, pagos, id, edit, create, approve }
}

type Interference = Awaited<ReturnType<typeof approved>>

describe('the activation of a ChangeSet', () => {
  it('puts it live whole as a release after the genesis of what the site published, and marks it activated', async () => {
    const { world, pagos, id, edit, create, approve } = await approved('activate-whole')
    await edit('pagos', 'Con tarjeta.')
    const nueva = await create('nueva')
    const generation = await approve()

    const activated = await world.operator.activateChangeset({ id, generation })
    const site = world.tenant.key
    const read = agent(world.reader)
    const live = await read.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
    const born = await read.getEntry({ collection: 'help', locale: 'es', slug: 'nueva' })
    const after = await world.writer.getChangeset({ id })
    const [genesis, release] = await releasesOf(site)
    const journal = await rows<{ seq: number; entry_id: string; operation_id: string | null }>(
      site,
      'SELECT seq, entry_id, operation_id FROM production_changes WHERE site_id = ?1 AND seq > 2 ORDER BY seq',
    )
    const pointed = await rows<{ kind: string; n: number }>(
      site,
      `SELECT 'release' AS kind, count(*) AS n FROM releases WHERE site_id = ?1 AND operation_id = (SELECT id FROM operations WHERE site_id = ?1)
        UNION ALL SELECT 'publication', count(*) FROM publications WHERE site_id = ?1 AND operation_id = (SELECT id FROM operations WHERE site_id = ?1)`,
    )

    expect([activated.outcome, activated.receipt?.replayed, activated.replacedDrafts]).toEqual([
      'activated',
      false,
      [],
    ])
    expect(pointed).toEqual([
      { kind: 'release', n: 2 },
      { kind: 'publication', n: 2 },
    ])
    expect([genesis?.kind, genesis?.seq, genesis?.previous_id]).toEqual(['genesis', 2, null])
    expect([release?.kind, release?.seq, release?.previous_id]).toEqual([
      'changeset',
      4,
      genesis?.id,
    ])
    expect(activated.release).toEqual({ id: release?.id, seq: 4, previousId: genesis?.id })
    expect(live.entry?.markdown).toContain('Con tarjeta.')
    expect(
      await rows<{ live: number }>(
        site,
        `SELECT count(*) AS live FROM entries AS e JOIN revisions AS r ON r.id = e.published_rev
          WHERE e.site_id = ?1 AND e.head_rev = e.published_rev AND r.changeset_id IS NULL`,
      ),
    ).toEqual([{ live: 3 }])
    expect([born.outcome, born.entry?.status, born.entry?.position]).toEqual(['ok', 'published', 2])
    expect([after.changeset?.status, after.changeset?.releaseId, after.base]).toEqual([
      'activated',
      release?.id,
      { releaseId: release?.id, activationSeq: 4 },
    ])
    expect(journal.map((line) => [line.seq, line.entry_id, line.operation_id])).toEqual([
      [3, pagos.id, activated.receipt?.id],
      [4, nueva.id, activated.receipt?.id],
    ])
    expect([await countOf(site, 'publications'), await countOf(site, 'operations')]).toEqual([4, 1])
  })

  it('bases each item on what the site published, and copies the sections, field hashes and assets of its revision live', async () => {
    const { world, pagos, id, edit, create, approve } = await approved('activate-sections')
    await edit('pagos', 'Con tarjeta.\n\n![Una tarjeta](asset:ast_0123456789abcdef0123456789)')
    const nueva = await create('nueva')
    const site = world.tenant.key
    const db = routed(env.DB, site)
    const published = await db
      .prepare('SELECT published_rev FROM entries WHERE site_id = ?1 AND id = ?2')
      .bind(site, pagos.id)
      .first<string>('published_rev')
    const bases = await rows<{ entry_id: string; base_revision_id: string | null }>(
      site,
      'SELECT entry_id, base_revision_id FROM changeset_items WHERE site_id = ?1 ORDER BY base_revision_id IS NULL',
    )
    const metadata = (revision: string) =>
      db
        .prepare(
          `SELECT r.schema_version, r.field_hashes, (SELECT json_group_array(json_array(s.position,
            s.section_id, s.heading, s.level, s.hash, s.md_start, s.md_end, s.node_start, s.node_end))
            FROM revision_sections AS s WHERE s.revision_id = r.id) AS sections,
            (SELECT json_group_array(json_array(a.asset_id, a.source, a.json_path, a.node, a.kind,
            a.alt)) FROM revision_assets AS a WHERE a.revision_id = r.id) AS assets
            FROM revisions AS r WHERE r.site_id = ?1 AND r.id = ?2`,
        )
        .bind(site, revision)
        .first()
    const drafted = (
      await world.writer.getEntry({
        collection: 'help',
        locale: 'es',
        slug: 'pagos',
        changeset: id,
      })
    ).entry?.revision

    await world.approver.activateChangeset({ id, generation: await approve() })

    const live = await db
      .prepare('SELECT published_rev FROM entries WHERE site_id = ?1 AND id = ?2')
      .bind(site, pagos.id)
      .first<string>('published_rev')
    expect(bases).toEqual([
      { entry_id: pagos.id, base_revision_id: published },
      { entry_id: nueva.id, base_revision_id: null },
    ])
    expect(live).not.toBe(drafted)
    expect(await metadata(live ?? '')).toEqual(await metadata(drafted ?? ''))
    expect(
      JSON.parse(String(Reflect.get(Object(await metadata(live ?? '')), 'sections'))),
    ).toHaveLength(1)
    expect(JSON.parse(String(Reflect.get(Object(await metadata(live ?? '')), 'assets')))).toEqual([
      ['ast_0123456789abcdef0123456789', 'body', '$.nodes[1][2][1].src', 1, 'image', 'Una tarjeta'],
    ])
  })

  it('lets one of twenty concurrent activations win, and the others write nothing', async () => {
    const { world, id, edit, approve } = await approved('activate-race')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    const site = world.tenant.key
    const outbox = await countOf(site, 'outbox')

    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, at) =>
        world.operator.activateChangeset({ id, generation, idempotencyKey: `race-${String(at)}` }),
      ),
    )
    const winner = answers.find((answer) => answer.outcome === 'activated')
    const [, release] = await releasesOf(site)

    expect(answers.map((answer) => answer.outcome).toSorted()).toEqual([
      'activated',
      ...Array.from({ length: 19 }, () => 'not_open'),
    ])
    expect(await releasesOf(site)).toHaveLength(2)
    expect([
      await rows(
        site,
        'SELECT state, count(*) AS n FROM operations WHERE site_id = ?1 GROUP BY state ORDER BY state',
      ),
      await countOf(site, 'publications'),
      (await countOf(site, 'outbox')) ?? 0,
    ]).toEqual([
      [
        { state: 'refused', n: 19 },
        { state: 'succeeded', n: 1 },
      ],
      3,
      (outbox ?? 0) + 1,
    ])
    expect(winner?.release?.id).toBe(release?.id)
  })

  it('answers twenty activations with one key as the one that went live, nineteen of them replayed', async () => {
    const { world, id, edit, approve } = await approved('activate-replay')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()

    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        world.operator.activateChangeset({ id, generation, idempotencyKey: 'launch' }),
      ),
    )
    const later = await world.operator.activateChangeset({
      id,
      generation,
      idempotencyKey: 'launch',
    })

    expect(new Set(answers.map((answer) => answer.release?.id)).size).toBe(1)
    expect(answers.filter((answer) => answer.receipt?.replayed === true)).toHaveLength(19)
    expect([later.outcome, later.receipt?.replayed, later.release]).toEqual([
      'activated',
      true,
      answers[0]?.release,
    ])
    expect(await countOf(world.tenant.key, 'operations')).toBe(1)
  })

  it('writes nothing when a slug it creates was taken on the site since it was approved', async () => {
    const { world, id, create, approve } = await approved('activate-taken')
    await create('nueva')
    const generation = await approve()
    await world.page('nueva')

    const refused = await world.approver.activateChangeset({ id, generation })
    const after = await world.writer.getChangeset({ id })

    expect([refused.outcome, after.changeset?.status]).toEqual(['taken', 'open'])
    expect([await releasesOf(world.tenant.key), after.approval?.status]).toEqual([[], 'valid'])
  })

  it('moves an entry with the children it gained on the site since, and leaves a redirect from where it was', async () => {
    const { world, pagos, id, approve } = await approved('activate-move')
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      slug: 'cobros',
      parent: 'envios',
      changeset: id,
    })
    const generation = await approve()
    await world.page('tarjeta', 'pagos')

    const activated = await world.approver.activateChangeset({ id, generation })
    const redirects = await agent(world.reader).listRedirects({})

    expect(activated.outcome).toBe('activated')
    expect(
      (await rowsOf(world.tenant.key)).map((row) => [row.slug_path, row.position, row.parent]),
    ).toEqual([
      ['envios', 1, null],
      ['envios/cobros', 0, 'envios'],
      ['envios/cobros/tarjeta', 0, 'cobros'],
    ])
    expect(redirects.redirects.map((one) => [one.fromPath, one.toPath])).toEqual([
      ['/ayuda/pagos/', '/ayuda/envios/cobros/'],
    ])
  })

  it.each([
    [
      'the ChangeSet changed',
      'activate-between-changed',
      async ({ edit }: Interference) => {
        await edit('pagos', 'Con efectivo.')
      },
    ],
    [
      'the site published something',
      'activate-between-site',
      async ({ world }: Interference) => {
        await world.page('otra')
        await world.publishAll('otra')
      },
    ],
    [
      'a later decision rejected it',
      'activate-between-rejected',
      async ({ world, id }: Interference) => {
        const asked = await world.writer.requestReview({ changeset: id })
        await world.approver.rejectReview({
          id: asked.changesetReview?.id ?? '',
          reason: 'Not this week.',
        })
      },
    ],
  ])('writes nothing when %s between what it read and its write', async (_, label, interfere) => {
    let between: () => Promise<void> = async () => {}
    const { world, id, edit, approve, ...rest } = await approved(label, (store) => ({
      ...store,
      activateChangeset: async (site, write) => {
        await between()
        return store.activateChangeset(site, write)
      },
    }))
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    between = async () => {
      between = async () => {}
      await interfere({ world, id, edit, approve, ...rest })
    }

    const refused = await world.approver.activateChangeset({ id, generation })

    expect([refused.outcome, (await world.writer.getChangeset({ id })).changeset?.status]).toEqual([
      'conflict',
      'open',
    ])
    expect(await releasesOf(world.tenant.key)).toEqual([])
  })

  it('chains a second ChangeSet after the first, and keeps a key of one ChangeSet from another', async () => {
    const { world, id, edit, approve } = await approved('activate-chain')
    await edit('pagos', 'Con tarjeta.')
    const first = await world.operator.activateChangeset({
      id,
      generation: await approve(),
      idempotencyKey: 'launch',
    })
    const second = (await world.writer.createChangeset({ title: 'Shipping' })).changeset.id
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'envios',
      changeset: second,
    })
    await world.writer.updateDraft({
      id: inIt.entry?.id ?? '',
      version: inIt.entry?.version ?? 0,
      markdown: page('envios', 'En dos días.'),
      changeset: second,
    })
    const asked = await world.writer.requestReview({ changeset: second })
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(second),
    })
    const generation = (await world.writer.getChangeset({ id: second })).changeset?.generation ?? -1

    const reused = world.operator.activateChangeset({
      id: second,
      generation,
      idempotencyKey: 'launch',
    })
    await expect(reused).rejects.toMatchObject({ code: 'conflict' })
    const activated = await world.operator.activateChangeset({ id: second, generation })
    const chain = await releasesOf(world.tenant.key)

    expect(activated.outcome).toBe('activated')
    expect(chain.map((release) => [release.kind, release.seq])).toEqual([
      ['genesis', 2],
      ['changeset', 3],
      ['changeset', 4],
    ])
    expect(activated.release).toEqual({ id: chain[2]?.id, seq: 4, previousId: first.release?.id })
  })

  it('lists the newer draft of the site it replaces with its own revision', async () => {
    const { world, pagos, id, edit, approve } = await approved('activate-replaced')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    world.time.set('2026-10-13T11:00:00.000Z')
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      markdown: page('pagos', 'Un borrador del sitio.'),
    })

    const activated = await world.approver.activateChangeset({ id, generation })
    const head = await world.current('pagos')

    expect([activated.outcome, activated.replacedDrafts]).toEqual(['activated', [pagos.id]])
    expect(head.markdown).toContain('Con tarjeta.')
  })

  it('is refused without an approval, once the approval is void, and at another generation', async () => {
    const { world, id, edit, approve } = await approved('activate-void')
    await edit('pagos', 'Con tarjeta.')

    const unapproved = await world.approver.activateChangeset({ id, generation: 1 })
    const generation = await approve()
    const elsewhere = await world.approver.activateChangeset({ id, generation: generation + 1 })
    await edit('pagos', 'Con efectivo.')
    const changed = await world.approver.activateChangeset({ id, generation: generation + 1 })

    expect([unapproved.outcome, elsewhere.outcome]).toEqual(['not_approved', 'conflict'])
    expect([changed.outcome, changed.reason]).toEqual(['void', 'changed'])
    expect(await releasesOf(world.tenant.key)).toEqual([])
  })

  it('is void once the site published something after the approval', async () => {
    const { world, id, edit, approve } = await approved('activate-moved')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    await world.page('otra')
    await world.publishAll('otra')

    const refused = await world.approver.activateChangeset({ id, generation })

    expect([refused.outcome, refused.reason]).toEqual(['void', 'production_moved'])
    expect(await releasesOf(world.tenant.key)).toEqual([])
  })

  it('is blocked by a contract that fails now, with a definition the approval did not see', async () => {
    const { world, pagos, id, edit, approve } = await approved('activate-blocked')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    const stricter = resolveConfig(
      defineConfig({
        sites: {
          [world.tenant.key]: {
            locales: ['es', 'en'],
            defaultLocale: 'es',
            collections: {
              help: defineCollection({
                schema: z.looseObject({ title: z.string().min(1), summary: z.string() }),
                routes: { es: '/ayuda/:slug/', en: '/en/help/:slug/' },
                nesting: { maxDepth: 3 },
              }),
            },
          },
        },
      }),
    ).sites.get(world.tenant.key)
    if (stricter === undefined) throw new Error('no site')
    const person = agent(
      contextFor({ ...world.tenant, site: stricter }, world.plain, {
        clock: world.time.clock,
        principal: {
          kind: 'oauth',
          userId: world.tenant.userId,
          clientId: 'https://hollware.test/admin/oauth-client.json',
          site: world.tenant.key,
          scopes: ALL_SCOPES,
          person: { signIn: 'passkey', decideWith: null },
        },
      }),
    )

    const refused = await person.activateChangeset({ id, generation })

    expect([refused.outcome, refused.failedEntry, refused.verdict?.ok]).toEqual([
      'blocked',
      pagos.id,
      false,
    ])
    expect(await releasesOf(world.tenant.key)).toEqual([])
  })

  it('is void once an entry of the ChangeSet goes to the trash, and an entry born in it never does', async () => {
    const { world, id, edit, create, approve } = await approved('activate-trash')
    const borrador = await world.page('borrador')
    await edit('pagos', 'Con tarjeta.')
    await edit('borrador', 'Revisado.')
    const nueva = await create('nueva')
    const generation = await approve()
    const approvedHash = (await world.writer.getChangeset({ id })).hash

    const born = await world.writer.deleteEntry({ id: nueva.id, version: nueva.version })
    const trashed = await world.writer.deleteEntry({ id: borrador.id, version: borrador.version })
    const read = await world.writer.getChangeset({ id })
    const refused = await world.approver.activateChangeset({ id, generation })
    const restored = await world.writer.restoreEntry({ id: borrador.id })
    const back = await world.writer.getChangeset({ id })
    const stale = await world.approver.activateChangeset({
      id,
      generation: back.changeset?.generation ?? -1,
    })

    expect([born.outcome, trashed.outcome, restored.outcome]).toEqual([
      'not_found',
      'trashed',
      'restored',
    ])
    expect([read.changeset?.generation, read.approval?.status, read.approval?.reason]).toEqual([
      generation + 1,
      'void',
      'changed',
    ])
    expect(read.hash).not.toBe(approvedHash)
    expect([back.changeset?.generation, back.hash, back.approval?.status]).toEqual([
      generation + 2,
      approvedHash,
      'void',
    ])
    expect([refused.outcome, stale.outcome]).toEqual(['void', 'void'])
    expect(await releasesOf(world.tenant.key)).toEqual([])
  })

  it('writes the hash it approved in the release', async () => {
    const { world, id, edit, approve } = await approved('activate-hash')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    const { hash, approval } = await world.writer.getChangeset({ id })

    await world.approver.activateChangeset({ id, generation })
    const [release] = await rows<{ hash: string }>(
      world.tenant.key,
      "SELECT hash FROM releases WHERE site_id = ?1 AND kind = 'changeset'",
    )

    expect([release?.hash, approval?.hash]).toEqual([hash, hash])
  })

  it('is refused to an agent or a token: only a person of the admin activates', async () => {
    const { world, id, edit, approve } = await approved('activate-passkey')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()

    await expect(world.writer.activateChangeset({ id, generation })).rejects.toMatchObject({
      code: 'insufficient_scope',
    })
    await expect(
      world.writer.activateChangeset({ id, generation, publishAt: '2099-01-01T00:00:00.000Z' }),
    ).rejects.toMatchObject({ code: 'insufficient_scope' })
    expect((await world.writer.getChangeset({ id })).changeset?.status).toBe('open')
  })

  it('is refused to another app the person allowed, and to a person signed in another way than asked', async () => {
    const { world, id, edit, approve } = await approved('activate-app')
    await edit('pagos', 'Con tarjeta.')
    const generation = await approve()
    const as = (over: { clientId?: string; person?: { signIn: string; decideWith: string[] } }) =>
      agent(
        world.context({
          principal: {
            kind: 'oauth',
            userId: world.tenant.userId,
            clientId: over.clientId ?? 'https://hollware.test/admin/oauth-client.json',
            site: world.tenant.key,
            scopes: ALL_SCOPES,
            ...(over.person === undefined ? {} : { person: over.person }),
          },
        }),
      )

    await expect(
      as({ clientId: 'https://agent.example/client.json' }).activateChangeset({ id, generation }),
    ).rejects.toMatchObject({ code: 'insufficient_scope' })
    await expect(
      as({ person: { signIn: 'google', decideWith: ['passkey'] } }).activateChangeset({
        id,
        generation,
      }),
    ).rejects.toMatchObject({
      code: 'insufficient_scope',
      message: expect.stringContaining('signed in with passkey'),
    })
    const live = await as({
      person: { signIn: 'passkey', decideWith: ['passkey'] },
    }).activateChangeset({ id, generation })

    expect(live.outcome).toBe('activated')
  })
})
