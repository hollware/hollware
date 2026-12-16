import { CHANGESET_REVIEW_SCOPES, HollwareError, newId, OPERATIONS } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { membersOf } from '../../src/auth/members.ts'
import { cross } from '../../src/boundary.ts'
import { handlers } from '../../src/ops/index.ts'
import { generationOf } from '../../src/ops/changesets.ts'
import { reviewDigest } from '../../src/ops/review-target.ts'
import type { Principal } from '../../src/auth/types.ts'
import type { ContentStore, GrantRecord, RunDeclaration } from '../../src/ports.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent, ALL_SCOPES, warmUpComark } from './support.ts'
import { START } from './world.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

async function agentMember(site: string): Promise<string> {
  const userId = newId('usr')
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, role, kind, created_at, updated_at) VALUES (?1, 'Reviewer', 'editor', 'agent', ?2, ?2)",
    ).bind(userId, START),
    env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
    ).bind(newId('mbr'), site, userId, START),
  ])
  return userId
}

async function withChangeset(
  label: string,
  wrap: (store: ContentStore) => ContentStore = (one) => one,
) {
  const world = await newHelp(label, wrap)
  const site = world.tenant.key
  const pagos = await world.page('pagos')
  const envios = await world.page('envios')
  await world.publishAll('pagos', 'envios')
  const owner = world.operator
  const id = (await owner.createChangeset({ title: 'Payments' })).changeset.id
  const reviewerId = await agentMember(site)
  const tokenOf = (userId: string, tokenId = 'tok_01M9PRVZEPNMS2XMNAQMBC5N61'): Principal => ({
    kind: 'token',
    userId,
    tokenId,
    site,
    scopes: ALL_SCOPES,
  })
  const as = (principal: Principal, run?: RunDeclaration) =>
    agent(
      world.context({
        principal,
        receipts: true,
        members: membersOf(env.DB),
        ...(run === undefined ? {} : { run }),
      }),
    )
  const reviewer = as(tokenOf(reviewerId))
  const edit = async (
    by: ReturnType<typeof agent>,
    body: string,
    entry = pagos,
    title = 'Pagos',
    changeset = id,
  ) => {
    const inIt = await by.getEntry({
      collection: 'help',
      locale: 'es',
      slug: entry.slug,
      changeset,
    })
    const saved = await by.updateDraft({
      id: entry.id,
      version: inIt.entry?.version ?? 0,
      markdown: page(title, body),
      changeset,
    })
    if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
  }
  const read = async () => {
    const answer = await owner.getChangeset({ id })
    if (answer.evidence === undefined) throw new Error(`no evidence: ${JSON.stringify(answer)}`)
    return { ...answer, evidence: answer.evidence }
  }
  const coverage = async () =>
    ((await read()).items ?? []).map((item) => ({ entry: item.entry.id, revision: item.revision }))
  const check = async (by: ReturnType<typeof agent>, key: string, verdict = 'pass' as const) =>
    by.recordEvidence({
      idempotencyKey: key,
      changeset: id,
      snapshot: (await read()).evidence.snapshot,
      check: 'links',
      verdict,
      coverage: await coverage(),
    })
  const listed = async (includeStale = true) => {
    const answer = await owner.listEvidence({ changeset: id, includeStale })
    if (answer.evidence === undefined || answer.contributors === undefined) {
      throw new Error(`not listed: ${JSON.stringify(answer)}`)
    }
    return { ...answer, evidence: answer.evidence, contributors: answer.contributors }
  }
  return {
    world,
    site,
    pagos,
    envios,
    owner,
    id,
    reviewerId,
    tokenOf,
    as,
    reviewer,
    edit,
    read,
    coverage,
    check,
    listed,
  }
}

describe('record_evidence and list_evidence', () => {
  it('records what a check found at the snapshot get_changeset gives, which approves, publishes and activates nothing', async () => {
    const { world, owner, id, reviewer, reviewerId, edit, read, coverage, listed } =
      await withChangeset('evidence-recorded')
    await edit(owner, 'Con tarjeta.')
    const asked = await owner.requestReview({ changeset: id })
    const before = await read()
    const items = await coverage()

    const recorded = await reviewer.recordEvidence({
      idempotencyKey: 'links-1',
      changeset: id,
      snapshot: before.evidence.snapshot,
      check: 'links',
      verdict: 'fail',
      findings: [{ severity: 'error', message: 'A broken link.', entry: items[0]?.entry }],
      coverage: items,
      tool: 'linkcheck',
      toolVersion: '2.1.0',
    })
    const after = await read()
    const live = await agent(world.reader).getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
    })

    expect(before.evidence).toEqual({
      snapshot: `v1.1.${before.hash}.2.0.${before.digest}`,
      current: 0,
      stale: 0,
    })
    expect(recorded.outcome).toBe('recorded')
    expect(recorded.evidence).toMatchObject({
      check: 'links',
      verdict: 'fail',
      findings: [{ severity: 'error', message: 'A broken link.', entry: items[0]?.entry }],
      coverage: { items, complete: true },
      producer: {
        kind: 'agent',
        user: reviewerId,
        agent: null,
        grant: null,
        onBehalfOf: null,
        independent: true,
      },
      model: null,
      tool: 'linkcheck',
      toolVersion: '2.1.0',
      generation: 1,
      state: 'current',
      staleBecause: null,
      recordedAt: START,
    })
    expect(after.evidence).toEqual({ snapshot: before.evidence.snapshot, current: 1, stale: 0 })
    expect([after.review?.id, after.review?.status, after.approval]).toEqual([
      asked.changesetReview?.id,
      'pending',
      null,
    ])
    expect([after.changeset?.status, after.changeset?.generation]).toEqual(['open', 1])
    expect(live.entry?.markdown).toContain('Texto de pagos.')
    expect((await listed()).evidence.map((one) => one.id)).toEqual([recorded.evidence?.id])
  })

  it('is stale once the ChangeSet changes, records nothing at an old snapshot, and lists stale evidence only when asked', async () => {
    const { owner, id, reviewer, edit, read, check, coverage, listed } =
      await withChangeset('evidence-changed')
    await edit(owner, 'Con tarjeta.')
    const old = (await read()).evidence.snapshot
    const first = await check(reviewer, 'links-1')
    await edit(owner, 'Con transferencia.')
    const now = await read()

    const late = await reviewer.recordEvidence({
      idempotencyKey: 'links-2',
      changeset: id,
      snapshot: old,
      check: 'links',
      verdict: 'pass',
      coverage: await coverage(),
    })
    const fresh = await listed(false)
    const all = await listed(true)

    expect(late).toMatchObject({ outcome: 'stale', snapshot: `v1.2.${now.hash}.2.0.${now.digest}` })
    expect(now.evidence).toEqual({
      snapshot: `v1.2.${now.hash}.2.0.${now.digest}`,
      current: 0,
      stale: 1,
    })
    expect([fresh.snapshot, fresh.evidence]).toEqual([now.evidence.snapshot, []])
    expect(
      all.evidence.map((one) => [one.id, one.state, one.staleBecause, one.generation]),
    ).toEqual([[first.evidence?.id, 'stale', 'changed', 1]])
  })

  it('is stale once what the site publishes moves', async () => {
    const { world, owner, reviewer, edit, check, read, listed } =
      await withChangeset('evidence-production')
    await edit(owner, 'Con tarjeta.')
    await check(reviewer, 'links-1')
    await world.page('nueva')
    await world.publishAll('nueva')

    expect((await listed()).evidence.map((one) => one.staleBecause)).toEqual(['production_moved'])
    expect((await read()).evidence).toMatchObject({ current: 0, stale: 1 })
  })

  it('is stale once the definition of the site moves, or once it was recorded by another build of Hollware', async () => {
    const { site, owner, id, reviewer, edit, check, listed } =
      await withChangeset('evidence-definition')
    await edit(owner, 'Con tarjeta.')
    const recorded = await check(reviewer, 'links-1')
    await routed(env.DB, site)
      .prepare(
        `INSERT INTO changeset_evidence (id, site_id, changeset_id, generation, hash, activation_seq,
          definition_version, digest, build, "check", verdict, findings, coverage, complete,
          operation_id, producer_kind, producer_user_id, created_at, updated_at)
        SELECT 'evd_01M9PRVZEPNMS2XMNAQMBC5N00', site_id, changeset_id, generation, hash,
          activation_seq, definition_version, digest, '{"hollware":"0.0.1","pipeline":"0"}', "check",
          verdict, findings, coverage, complete, operation_id, producer_kind, producer_user_id,
          created_at, updated_at
        FROM changeset_evidence WHERE id = ?1`,
      )
      .bind(recorded.evidence?.id)
      .run()
    const built = (await listed()).evidence.map((one) => [one.id, one.staleBecause])
    await routed(env.DB, site)
      .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
      .bind(site)
      .run()
    const moved = (await listed()).evidence.map((one) => [one.id, one.staleBecause])

    expect(built).toEqual([
      [recorded.evidence?.id, null],
      ['evd_01M9PRVZEPNMS2XMNAQMBC5N00', 'build_changed'],
    ])
    expect(moved).toEqual([
      [recorded.evidence?.id, 'definition_changed'],
      ['evd_01M9PRVZEPNMS2XMNAQMBC5N00', 'definition_changed'],
    ])
    expect((await owner.listEvidence({ changeset: id })).evidence).toEqual([])
  })

  it('records nothing when the ChangeSet, what the site publishes or its definition moves between its check and its write', async () => {
    let moving: (() => Promise<unknown>) | null = null
    const racing = (store: ContentStore): ContentStore => ({
      ...store,
      within: (stamp) => racing(store.within(stamp)),
      recordEvidence: async (site, write) => {
        const move = moving
        moving = null
        if (move !== null) await move()
        return store.recordEvidence(site, write)
      },
    })
    const set = await withChangeset('evidence-race', racing)
    const { world, site, owner, reviewer, edit, read, check, listed } = set
    await edit(owner, 'Con tarjeta.')

    moving = () => edit(owner, 'Con transferencia.')
    const changed = await check(reviewer, 'changed')
    const now = (await read()).evidence.snapshot
    moving = async () => {
      await world.page('nueva')
      await world.publishAll('nueva')
    }
    const published = await check(reviewer, 'published')
    moving = () =>
      routed(env.DB, site)
        .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
        .bind(site)
        .run()
    const defined = await check(reviewer, 'defined')
    moving = () => owner.abandonChangeset({ id: set.id, idempotencyKey: 'abandon' })
    const abandoned = await check(reviewer, 'abandoned')

    expect([changed, published, defined, abandoned].map((answer) => answer.outcome)).toEqual([
      'stale',
      'stale',
      'stale',
      'stale',
    ])
    expect(changed.snapshot).toBe(now)
    expect((await listed()).evidence).toEqual([])
  })

  it('answers not_covered for an entry or a revision the ChangeSet does not hold, records nothing, and is incomplete when it covers some', async () => {
    const { owner, id, envios, reviewer, edit, read, coverage, listed } =
      await withChangeset('evidence-coverage')
    await edit(owner, 'Con tarjeta.')
    await edit(owner, 'Por correo.', envios, 'Envíos')
    const snapshot = (await read()).evidence.snapshot
    const items = await coverage()
    const [first, second] = items
    if (first === undefined || second === undefined) throw new Error('two items expected')
    const at = (covered: { entry: string; revision: string | null }[], key: string) =>
      reviewer.recordEvidence({
        idempotencyKey: key,
        changeset: id,
        snapshot,
        check: 'links',
        verdict: 'pass',
        coverage: covered,
      })

    const wrong = await at([{ entry: first.entry, revision: second.revision }], 'k1')
    const outside = await at([{ entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', revision: null }], 'k2')
    const kept = await at([{ entry: first.entry, revision: null }], 'k3')
    const before = await listed()
    const partial = await at([first], 'k4')
    const whole = await at(items, 'k5')

    expect(wrong).toMatchObject({
      outcome: 'not_covered',
      uncovered: [{ entry: first.entry, revision: second.revision }],
    })
    expect(outside).toMatchObject({
      outcome: 'not_covered',
      uncovered: [{ entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', revision: null }],
    })
    expect(kept).toMatchObject({
      outcome: 'not_covered',
      uncovered: [{ entry: first.entry, revision: null }],
    })
    expect(before.evidence).toEqual([])
    expect([partial.evidence?.coverage.complete, whole.evidence?.coverage.complete]).toEqual([
      false,
      true,
    ])
  })

  it('answers not_found for no ChangeSet and not_open for one abandoned', async () => {
    const { owner, id, reviewer, edit, read, coverage } = await withChangeset('evidence-closed')
    await edit(owner, 'Con tarjeta.')
    const snapshot = (await read()).evidence.snapshot
    const items = await coverage()
    const attempt = (changeset: string) =>
      reviewer.recordEvidence({
        idempotencyKey: `on-${changeset}`,
        changeset,
        snapshot,
        check: 'links',
        verdict: 'pass',
        coverage: items,
      })

    const missing = await attempt('chs_01M9PRVZEPNMS2XMNAQMBC5N60')
    await owner.abandonChangeset({ id, idempotencyKey: 'abandon' })
    const closed = await attempt(id)

    expect([missing, closed]).toMatchObject([{ outcome: 'not_found' }, { outcome: 'not_open' }])
    expect(await owner.listEvidence({ changeset: 'chs_01M9PRVZEPNMS2XMNAQMBC5N60' })).toEqual({
      outcome: 'not_found',
    })
  })
})

describe('the independence of evidence', () => {
  it('is false for who changed the ChangeSet, even when another wrote its last revision, and true for another', async () => {
    const { world, owner, reviewer, reviewerId, edit, check, listed } =
      await withChangeset('evidence-independent')
    await edit(reviewer, 'Del revisor.')
    await edit(owner, 'Con tarjeta.')
    const other = await agentMember(world.tenant.key)

    const own = await check(owner, 'own')
    const laundered = await check(reviewer, 'laundered')
    const fresh = await check(
      agent(
        world.context({
          principal: {
            kind: 'token',
            userId: other,
            tokenId: 'tok_01M9PRVZEPNMS2XMNAQMBC5N62',
            site: world.tenant.key,
            scopes: ALL_SCOPES,
          },
          receipts: true,
        }),
      ),
      'fresh',
    )
    const contributors = (await listed()).contributors

    expect([
      own.evidence?.producer.independent,
      laundered.evidence?.producer.independent,
      fresh.evidence?.producer.independent,
    ]).toEqual([false, false, true])
    expect(own.evidence?.producer.kind).toBe('person')
    expect(contributors).toEqual([
      {
        user: world.tenant.userId,
        credential: null,
        grant: null,
        agent: null,
        onBehalfOf: null,
        operations: ['create_changeset', 'update_draft'],
      },
      {
        user: reviewerId,
        credential: 'tok_01M9PRVZEPNMS2XMNAQMBC5N61',
        grant: null,
        agent: null,
        onBehalfOf: null,
        operations: ['update_draft'],
      },
    ])
  })

  it('is false for an agent that records on behalf of who changed the ChangeSet, and shows the model its client claimed', async () => {
    const { world, owner, as, reviewerId, edit, check, tokenOf } =
      await withChangeset('evidence-behalf')
    await edit(owner, 'Con tarjeta.')
    const behalf = as(tokenOf(reviewerId), {
      run: null,
      parent: null,
      onBehalfOf: world.tenant.userId,
    })
    const claiming = as(tokenOf(reviewerId), {
      run: null,
      parent: null,
      onBehalfOf: null,
      model: { name: 'claude-opus', version: '5.5' },
    })

    const onBehalf = await check(behalf, 'behalf')
    const claimed = await check(claiming, 'claimed')

    expect(onBehalf.evidence?.producer).toMatchObject({
      onBehalfOf: world.tenant.userId,
      independent: false,
    })
    expect(claimed.evidence).toMatchObject({
      producer: { independent: true },
      model: {
        name: 'claude-opus',
        version: '5.5',
        issuer: 'token:tok_01M9PRVZEPNMS2XMNAQMBC5N61',
      },
    })
  })

  it('is false for a person an agent changed the ChangeSet on behalf of', async () => {
    const { site, owner, as, reviewerId, edit, check, tokenOf } =
      await withChangeset('evidence-for')
    const person = newId('usr')
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Persona', 'editor', ?2, ?2)",
      ).bind(person, START),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
      ).bind(newId('mbr'), site, person, START),
    ])
    await edit(owner, 'Con tarjeta.')
    await edit(
      as(tokenOf(reviewerId), { run: null, parent: null, onBehalfOf: person }),
      'Para ella.',
    )

    const theirs = await check(as(tokenOf(person, 'tok_01M9PRVZEPNMS2XMNAQMBC5N64')), 'theirs')

    expect(theirs.evidence?.producer).toMatchObject({ user: person, independent: false })
  })

  it('is false while a change of the ChangeSet has no credential it was made with', async () => {
    const { world, id, reviewer, check, pagos } = await withChangeset('evidence-unknown')
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: page('Pagos', 'Sin sello.'),
      changeset: id,
    })

    expect((await check(reviewer, 'unknown')).evidence?.producer.independent).toBe(false)
  })
})

async function heldOf(world: { context: () => Parameters<typeof generationOf>[0] }, id: string) {
  const held = await generationOf(world.context(), id)
  if (held === null) throw new Error('no ChangeSet')
  return held
}

describe('the snapshot of evidence', () => {
  it('says its evidence is stale when a draft it shows changed between its check and its write', async () => {
    let moving: (() => Promise<unknown>) | null = null
    const racing = (store: ContentStore): ContentStore => ({
      ...store,
      within: (stamp) => racing(store.within(stamp)),
      recordEvidence: async (site, write) => {
        await moving?.()
        return store.recordEvidence(site, write)
      },
    })
    const { world, owner, pagos, edit, check, listed } = await withChangeset(
      'evidence-draft-race',
      racing,
    )
    await edit(owner, 'Con tarjeta.')
    const head = await owner.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
    const still = await check(owner, 'still')
    moving = async () => {
      world.time.set('2026-11-02T10:00:00.000Z')
      await world.writer.updateDraft({
        id: pagos.id,
        version: head.entry?.version ?? 0,
        markdown: page('Pagos', 'Fuera del ChangeSet.'),
      })
    }
    const raced = await check(owner, 'raced')

    expect([still, raced].map((answer) => [answer.outcome, answer.evidence?.staleBecause])).toEqual(
      [
        ['recorded', null],
        ['recorded', 'changed'],
      ],
    )
    expect((await listed()).evidence.map((one) => one.staleBecause)).toEqual(['changed', 'changed'])
  })

  it('holds the digest of what the ChangeSet reads, so evidence of anyone at an earlier one is refused as stale', async () => {
    const { world, owner, id, pagos, edit, read, coverage, listed } = await withChangeset(
      'evidence-digest-snapshot',
    )
    await edit(owner, 'Con tarjeta.')
    const before = await read()
    world.time.set('2026-11-02T10:00:00.000Z')
    const head = await owner.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
    await world.writer.updateDraft({
      id: pagos.id,
      version: head.entry?.version ?? 0,
      markdown: page('Pagos', 'Fuera del ChangeSet.'),
    })
    const after = await read()

    const late = await owner.recordEvidence({
      idempotencyKey: 'digest-late',
      changeset: id,
      snapshot: before.evidence.snapshot,
      check: 'links',
      verdict: 'pass',
      coverage: await coverage(),
    })

    const undigested = await owner
      .recordEvidence({
        idempotencyKey: 'digest-none',
        changeset: id,
        snapshot: after.evidence.snapshot.slice(0, -65),
        check: 'links',
        verdict: 'pass',
        coverage: await coverage(),
      })
      .then(
        (answer) => answer.outcome,
        (error: unknown) => (error instanceof Error ? error.name : error),
      )

    expect([
      undigested,
      before.evidence.snapshot === `v1.1.${before.hash}.2.0.${before.digest}`,
      after.evidence.snapshot === `v1.1.${before.hash}.2.0.${after.digest}`,
      before.digest === after.digest,
      [late.outcome, late.snapshot],
      (await listed()).evidence,
    ]).toEqual(['ZodError', true, true, false, ['stale', after.evidence.snapshot], []])
  })
})

describe('evidence under a grant', () => {
  async function granted(
    label: string,
    wrap: (store: ContentStore) => ContentStore = (one) => one,
  ) {
    const set = await withChangeset(label, wrap)
    await set.edit(set.owner, 'Con tarjeta.')
    const asked = await set.owner.requestReview({ changeset: set.id })
    const review = asked.changesetReview
    if (review === undefined) throw new Error(`not asked: ${JSON.stringify(asked)}`)
    const held = await generationOf(set.world.context(), set.id)
    if (held === null) throw new Error('no ChangeSet')
    const snapshot = await reviewDigest(held)
    const record = (kind: GrantRecord['kind'], over: Partial<GrantRecord> = {}): GrantRecord => ({
      id: newId('agt'),
      kind,
      agentUserId: set.reviewerId,
      agent: 'reviewer',
      issuedBy: set.world.tenant.userId,
      intent: 'Review the ChangeSet',
      scopes: [...CHANGESET_REVIEW_SCOPES],
      expiresAt: '2030-01-01T00:00:00.000Z',
      budget: { operations: null, revisions: null, bytes: null },
      issuedAt: START,
      ...(kind === 'changeset_review'
        ? {
            target: {
              changeset: set.id,
              review: review.id,
              generation: review.generation,
              hash: review.hash,
              snapshot,
            },
          }
        : {}),
      ...over,
    })
    const under = async (grant: GrantRecord) => {
      await set.world.plain.recordGrant(set.site, grant)
      return set.as({
        kind: 'token',
        userId: set.reviewerId,
        tokenId: grant.id,
        site: set.site,
        scopes: [...CHANGESET_REVIEW_SCOPES],
        agent: { name: 'reviewer', review: null, grant },
      })
    }
    return { ...set, review, snapshot, record, under }
  }

  it('records on the ChangeSet of a review grant on behalf of its issuer, independent only of an issuer who changed nothing, and stale once the grant is revoked', async () => {
    const { world, site, owner, id, record, under, check, listed } = await granted('evidence-grant')
    const own = record('changeset_review')
    const other = record('changeset_review', { issuedBy: 'usr_01M9PRVZEPNMS2XMNAQMBC5N63' })

    const reviewer = await under(own)
    const byAuthor = await check(reviewer, 'by-author')
    const byOther = await check(await under(other), 'by-other')
    await world.plain.revokeGrant(site, other.id, START)
    const after = await listed()
    const first = await owner.listEvidence({ changeset: id, includeStale: true, limit: 1 })
    const second = await owner.listEvidence({
      changeset: id,
      includeStale: true,
      limit: 1,
      cursor: first.nextCursor ?? undefined,
    })

    expect([byAuthor.evidence?.producer, byOther.evidence?.producer]).toMatchObject([
      {
        kind: 'agent',
        grant: own.id,
        agent: 'reviewer',
        onBehalfOf: world.tenant.userId,
        independent: false,
      },
      {
        kind: 'agent',
        grant: other.id,
        agent: 'reviewer',
        onBehalfOf: 'usr_01M9PRVZEPNMS2XMNAQMBC5N63',
        independent: true,
      },
    ])
    expect(after.evidence.map((one) => [one.id, one.staleBecause])).toEqual([
      [byOther.evidence?.id, 'trust_revoked'],
      [byAuthor.evidence?.id, null],
    ])
    expect([
      (await listed(false)).evidence.map((one) => one.id),
      first.evidence?.map((one) => one.id),
      first.nextCursor,
      second.evidence?.map((one) => one.id),
      second.nextCursor,
    ]).toEqual([
      [byAuthor.evidence?.id],
      [byOther.evidence?.id],
      byOther.evidence?.id,
      [byAuthor.evidence?.id],
      null,
    ])
  })

  it('tells an agent whose ChangeSet a person asked to review, and that changed it since, to have them ask again', async () => {
    const { world, site, owner, pagos, edit, record, as } = await granted('grant-person-asked')
    const grant = record('delegation', { scopes: ALL_SCOPES })
    await world.plain.recordGrant(site, grant)
    const author = as({
      kind: 'token',
      userId: grant.agentUserId,
      tokenId: grant.id,
      site,
      scopes: ALL_SCOPES,
      agent: { name: 'reviewer', review: null, grant },
    })
    const { changeset } = await author.createChangeset({ title: 'Of the agent' })
    await edit(author, 'Primero.', pagos, 'Pagos', changeset.id)
    await owner.requestReview({ changeset: changeset.id })
    await edit(author, 'Segundo.', pagos, 'Pagos', changeset.id)

    const refused = await author.requestReview({ changeset: changeset.id }).then(
      (answer) => answer.outcome,
      (error: unknown) =>
        error instanceof HollwareError ? [error.code, error.message, error.fix] : error,
    )
    await owner.requestReview({ changeset: changeset.id })
    const pending = (await author.getChangeset({ id: changeset.id })).review

    expect(refused).toEqual([
      'insufficient_scope',
      'The grant this change runs under changes only the ChangeSets its agent opened, and takes the place of no review a person asked for.',
      'Make the change in a ChangeSet the agent opened with create_changeset. When a person asked for the review of one that changed since, ask them to ask for it again.',
    ])
    expect([pending?.status, pending?.generation]).toEqual(['pending', 2])
  })

  it('refuses a grant of another kind, of another ChangeSet or of another generation, and records nothing', async () => {
    const { owner, id, review, snapshot, record, under, check, edit, listed, read, coverage } =
      await granted('evidence-refused')
    const other = (await owner.createChangeset({ title: 'Other' })).changeset.id
    const refused = async (attempt: Promise<unknown>) =>
      attempt.then(
        () => null,
        (error: unknown) =>
          error instanceof HollwareError ? `${error.code}: ${error.message}` : error,
      )

    const delegation = await refused(check(await under(record('delegation')), 'delegation'))
    const event = await refused(check(await under(record('event')), 'event'))
    const elsewhere = await under(
      record('changeset_review', {
        target: {
          changeset: other,
          review: review.id,
          generation: review.generation,
          hash: review.hash,
          snapshot,
        },
      }),
    )
    const another = await refused(check(elsewhere, 'elsewhere'))
    const earlier = await under(record('changeset_review'))
    await edit(owner, 'Con transferencia.')
    const moved = await refused(
      earlier.recordEvidence({
        idempotencyKey: 'moved',
        changeset: id,
        snapshot: (await read()).evidence.snapshot,
        check: 'links',
        verdict: 'pass',
        coverage: await coverage(),
      }),
    )
    const old = await refused(
      earlier.recordEvidence({
        idempotencyKey: 'old',
        changeset: id,
        snapshot: `v1.1.${'0'.repeat(64)}.0.0.${'0'.repeat(64)}`,
        check: 'links',
        verdict: 'pass',
        coverage: await coverage(),
      }),
    )

    const handler = `insufficient_scope: This grant records no evidence on the ChangeSet ${id}: only a grant a person issued for the review of that ChangeSet, at its generation, does.`
    const since = (changeset: string) =>
      `insufficient_scope: This grant reads the ChangeSet ${changeset} as it was reviewed, and it has changed since: what it holds, a draft it shows, what the site publishes, its definition or its pending review is no more as it was.`
    expect([delegation, event, another, moved, old]).toEqual([
      handler,
      handler,
      since(other),
      since(id),
      since(id),
    ])

    expect((await listed()).evidence).toEqual([])
  })

  it('gives a grant whose ChangeSet moved no snapshot of it, refused before the snapshot it sent is compared', async () => {
    const { owner, id, record, under, edit, read, coverage } = await granted('evidence-no-snapshot')
    const earlier = await under(record('changeset_review'))
    const sent = (await read()).evidence.snapshot
    await edit(owner, 'Con transferencia.')

    const answer = await earlier
      .recordEvidence({
        idempotencyKey: 'old-snapshot',
        changeset: id,
        snapshot: sent,
        check: 'links',
        verdict: 'pass',
        coverage: await coverage(),
      })
      .then(
        (output) => JSON.stringify(output),
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

    expect(answer).toBe('insufficient_scope')
  })

  it('records evidence under a review grant only while the review it names is pending at its generation', async () => {
    const { id, review, snapshot, record, under, read, coverage, listed } =
      await granted('evidence-pending-review')
    const ghost = await under(
      record('changeset_review', {
        target: {
          changeset: id,
          review: 'rvw_01M9PRVZEPNMS2XMNAQMBC5N69',
          generation: review.generation,
          hash: review.hash,
          snapshot,
        },
      }),
    )

    const answer = await ghost
      .recordEvidence({
        idempotencyKey: 'ghost',
        changeset: id,
        snapshot: (await read()).evidence.snapshot,
        check: 'links',
        verdict: 'pass',
        coverage: await coverage(),
      })
      .then(
        (output) => output.outcome,
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

    expect([answer, (await listed()).evidence]).toEqual(['insufficient_scope', []])
  })

  it('records no evidence under a review grant once the review it names is no longer pending', async () => {
    const { site, id, review, record, under, read, coverage, listed } = await granted(
      'evidence-cancelled-review',
    )
    const reviewer = await under(record('changeset_review'))
    await routed(env.DB, site)
      .prepare("UPDATE changeset_reviews SET status = 'cancelled' WHERE site_id = ?1 AND id = ?2")
      .bind(site, review.id)
      .run()

    const answer = await reviewer
      .recordEvidence({
        idempotencyKey: 'cancelled',
        changeset: id,
        snapshot: (await read()).evidence.snapshot,
        check: 'links',
        verdict: 'pass',
        coverage: await coverage(),
      })
      .then(
        (output) => output.outcome,
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

    expect([answer, (await listed()).evidence]).toEqual(['insufficient_scope', []])
  })

  it('lists to a review grant only the evidence of the generation it reviews, stale evidence of an earlier one left out', async () => {
    const { world, owner, id, record, under, edit, check, listed } =
      await granted('evidence-generation')
    const earlier = await check(owner, 'earlier')
    await edit(owner, 'Con transferencia.')
    const asked = await owner.requestReview({ changeset: id })
    const now = asked.changesetReview
    if (now === undefined) throw new Error(`not asked: ${JSON.stringify(asked)}`)
    const reviewer = await under(
      record('changeset_review', {
        target: {
          changeset: id,
          review: now.id,
          generation: now.generation,
          hash: now.hash,
          snapshot: await reviewDigest(await heldOf(world, id)),
        },
      }),
    )
    const current = await check(reviewer, 'current')

    const byGrant = await reviewer.listEvidence({ changeset: id, includeStale: true })
    const byOwner = await listed()
    const tally = (await reviewer.getChangeset({ id })).evidence

    expect([
      byGrant.evidence?.map((one) => one.id),
      byOwner.evidence.map((one) => one.id),
      tally?.current,
      tally?.stale,
    ]).toEqual([[current.evidence?.id], [current.evidence?.id, earlier.evidence?.id], 1, 0])
  })

  it('reads its ChangeSet and its evidence only as it was issued for, the ChangeSet changing after the grant was checked', async () => {
    const { owner, id, record, under, edit } = await granted('evidence-read-moved')
    const reviewer = await under(record('changeset_review'))
    const refused = async (attempt: Promise<{ readonly outcome: string }>) =>
      attempt.then(
        (answer) => answer.outcome,
        (error: unknown) =>
          error instanceof HollwareError ? `${error.code}: ${error.message}` : error,
      )

    const before = [
      await refused(reviewer.getChangeset({ id })),
      await refused(reviewer.listEvidence({ changeset: id })),
    ]
    await edit(owner, 'Con transferencia.')
    const after = [
      await refused(reviewer.getChangeset({ id })),
      await refused(reviewer.listEvidence({ changeset: id })),
    ]

    const moved = `insufficient_scope: This grant reads the ChangeSet ${id} as it was reviewed, and it has changed since: what it holds, a draft it shows, what the site publishes, its definition or its pending review is no more as it was.`
    expect([before, after]).toEqual([
      ['ok', 'ok'],
      [moved, moved],
    ])
  })

  describe('as it was reviewed, whatever moves while it runs', () => {
    const since = (changeset: string) =>
      `insufficient_scope: This grant reads the ChangeSet ${changeset} as it was reviewed, and it has changed since: what it holds, a draft it shows, what the site publishes, its definition or its pending review is no more as it was.`
    const outcomeOf = async (attempt: Promise<{ readonly outcome: string }>) =>
      attempt.then(
        (answer) => answer.outcome,
        (error: unknown) =>
          error instanceof HollwareError ? `${error.code}: ${error.message}` : String(error),
      )
    const racing = () => {
      const state: { reads: number; at: number; intrude: (() => Promise<void>) | null } = {
        reads: 0,
        at: 0,
        intrude: null,
      }
      const wrap = (store: ContentStore): ContentStore => ({
        ...store,
        within: (stamp) => wrap(store.within(stamp)),
        changesetItems: async (site, id) => {
          state.reads += 1
          const intrude = state.intrude
          if (state.reads === state.at && intrude !== null) {
            state.intrude = null
            await intrude()
          }
          return store.changesetItems(site, id)
        },
      })
      const arm = (at: number, intrude: () => Promise<void>) => {
        state.reads = 0
        state.at = at
        state.intrude = intrude
      }
      return { wrap, arm }
    }
    const headDraft = async (
      set: Awaited<ReturnType<typeof granted>>,
      body: string,
    ): Promise<void> => {
      set.world.time.set('2026-11-02T10:00:00.000Z')
      const head = await set.owner.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
      const saved = await set.world.writer.updateDraft({
        id: set.pagos.id,
        version: head.entry?.version ?? 0,
        markdown: page('Pagos', body),
      })
      if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
    }

    it('answers 403 when the definition it would read the ChangeSet in moved and no longer compiles, never the conflict it names', async () => {
      const broken = { on: false }
      const wrap = (store: ContentStore): ContentStore => ({
        ...store,
        within: (stamp) => wrap(store.within(stamp)),
        changesetDefinition: async (site, id) => {
          const held = await store.changesetDefinition(site, id)
          if (!broken.on) return held
          const change = {
            path: ['recipes', 'broken'],
            value: '{"nodes":7}',
            base: '[]',
            revision: 1,
          }
          return { ...held, changes: [...held.changes, change] }
        },
      })
      const set = await granted('review-candidate-moved', wrap)
      const grant = set.record('changeset_review')
      await set.world.plain.recordGrant(set.site, grant)
      const context = set.world.context({
        principal: {
          kind: 'token',
          userId: set.reviewerId,
          tokenId: grant.id,
          site: set.site,
          scopes: [...CHANGESET_REVIEW_SCOPES],
          agent: { name: 'reviewer', review: null, grant },
        },
        members: membersOf(env.DB),
      })
      const spec = OPERATIONS.find((one) => one.name === 'get_changeset')
      if (spec === undefined) throw new Error('no get_changeset')
      const read = () => outcomeOf(cross({ handlers, audit: null }, spec, { id: set.id }, context))
      const before = await read()
      broken.on = true

      expect([before, await read()]).toEqual(['ok', since(set.id)])
    })

    it('answers nothing that what the site publishes moved under while it was read', async () => {
      const race = racing()
      const set = await granted('review-publishes-while-read', race.wrap)
      const reviewer = await set.under(set.record('changeset_review'))
      race.arm(1, async () => {
        await set.world.page('nueva')
        await set.world.publishAll('nueva')
      })

      expect(await outcomeOf(reviewer.getChangeset({ id: set.id }))).toBe(since(set.id))
    })

    it('reads a ChangeSet no more once the draft under an entry it revises moves, its time with it', async () => {
      const set = await granted('review-draft-under')
      const reviewer = await set.under(set.record('changeset_review'))
      const before = await outcomeOf(reviewer.getChangeset({ id: set.id }))
      await headDraft(set, 'Fuera del ChangeSet.')

      expect([before, await outcomeOf(reviewer.getChangeset({ id: set.id }))]).toEqual([
        'ok',
        since(set.id),
      ])
    })

    it('holds evidence current only at the digest it was recorded at, and a later grant reads none of it', async () => {
      const set = await granted('review-evidence-digest')
      const reviewer = await set.under(set.record('changeset_review'))
      const recorded = await set.check(reviewer, 'before')
      await headDraft(set, 'Fuera del ChangeSet.')
      const asked = await set.owner.requestReview({ changeset: set.id })
      const now = asked.changesetReview ?? set.review
      const later = await set.under(
        set.record('changeset_review', {
          target: {
            changeset: set.id,
            review: now.id,
            generation: now.generation,
            hash: now.hash,
            snapshot: await reviewDigest(await heldOf(set.world, set.id)),
          },
        }),
      )

      expect([
        recorded.outcome,
        (await set.listed()).evidence.map((one) => [one.id, one.staleBecause]),
        (await set.read()).evidence.current,
        (await later.listEvidence({ changeset: set.id, includeStale: true })).evidence,
        (await later.getChangeset({ id: set.id })).evidence,
      ]).toEqual([
        'recorded',
        [[recorded.evidence?.id, 'changed']],
        0,
        [],
        { snapshot: (await set.read()).evidence.snapshot, current: 0, stale: 0 },
      ])
    })

    it('records nothing at a digest the grant was not issued for, the draft under it moving as it records', async () => {
      const race = racing()
      const set = await granted('review-records-moved', race.wrap)
      const reviewer = await set.under(set.record('changeset_review'))
      const snapshot = (await set.read()).evidence.snapshot
      const coverage = await set.coverage()
      race.arm(1, async () => headDraft(set, 'Fuera del ChangeSet.'))

      const answer = await outcomeOf(
        reviewer.recordEvidence({
          idempotencyKey: 'moved-as-recorded',
          changeset: set.id,
          snapshot,
          check: 'links',
          verdict: 'pass',
          coverage,
        }),
      )

      expect([answer, (await set.listed()).evidence]).toEqual([since(set.id), []])
    })

    it('replays no receipt once the ChangeSet moved since it was recorded', async () => {
      const set = await granted('review-replay')
      const reviewer = await set.under(set.record('changeset_review'))
      const input = {
        idempotencyKey: 'replayed',
        changeset: set.id,
        snapshot: (await set.read()).evidence.snapshot,
        check: 'links',
        verdict: 'pass' as const,
        coverage: await set.coverage(),
      }
      const first = await outcomeOf(reviewer.recordEvidence(input))
      await headDraft(set, 'Fuera del ChangeSet.')

      expect([first, await outcomeOf(reviewer.recordEvidence(input))]).toEqual([
        'recorded',
        since(set.id),
      ])
    })

    it('answers the refusal of a moved ChangeSet, not the failure of a read it moved under', async () => {
      const race = racing()
      const set = await granted('review-fails-moved', (store) => {
        const raced = race.wrap(store)
        return {
          ...raced,
          listEvidence: async (site, query) => {
            if (failing) {
              failing = false
              await headDraft(set, 'Fuera del ChangeSet.')
              throw new Error('the read failed')
            }
            return store.listEvidence(site, query)
          },
        }
      })
      let failing = false
      const reviewer = await set.under(set.record('changeset_review'))
      failing = true

      expect(await outcomeOf(reviewer.listEvidence({ changeset: set.id }))).toBe(since(set.id))
    })
  })
})

async function reviewedBy(set: Awaited<ReturnType<typeof withChangeset>>) {
  const asked = (await set.owner.requestReview({ changeset: set.id })).changesetReview
  if (asked === undefined) throw new Error('not asked')
  const grant: GrantRecord = {
    id: newId('agt'),
    kind: 'changeset_review',
    agentUserId: set.reviewerId,
    agent: 'reviewer',
    issuedBy: set.world.tenant.userId,
    intent: 'Review the ChangeSet',
    scopes: [...CHANGESET_REVIEW_SCOPES],
    expiresAt: '2030-01-01T00:00:00.000Z',
    budget: { operations: null, revisions: null, bytes: null },
    issuedAt: START,
    target: {
      changeset: set.id,
      review: asked.id,
      generation: asked.generation,
      hash: asked.hash,
      snapshot: await reviewDigest(await heldOf(set.world, set.id)),
    },
  }
  await set.world.plain.recordGrant(set.site, grant)
  return set.as({
    kind: 'token',
    userId: set.reviewerId,
    tokenId: grant.id,
    site: set.site,
    scopes: [...CHANGESET_REVIEW_SCOPES],
    agent: { name: 'reviewer', review: null, grant },
  })
}

describe('get_changeset under a review grant', () => {
  it('answers no approval of an earlier generation, nor what changed since it, while a person reads both', async () => {
    const set = await withChangeset('evidence-earlier-approval')
    await set.edit(set.owner, 'Con tarjeta.')
    const first = (await set.owner.requestReview({ changeset: set.id })).changesetReview
    if (first === undefined) throw new Error('not asked')
    await set.world.approver.approveReview({ id: first.id, seen: await set.world.seen(set.id) })
    await set.edit(set.owner, 'Con transferencia.')
    const reviewer = await reviewedBy(set)
    const shown = async (by: ReturnType<typeof agent>) => {
      const answer = await by.getChangeset({ id: set.id, item: set.pagos.id })
      const item = answer.items?.[0]
      return [
        answer.approval?.status ?? null,
        item === undefined ? 'none' : (Reflect.get(item, 'sinceApproval') ?? null),
        item === undefined ? 'none' : (Reflect.get(item, 'approved') ?? null),
      ]
    }

    expect([await shown(set.owner), await shown(reviewer)]).toEqual([
      ['void', 'changed', page('Pagos', 'Con tarjeta.')],
      [null, null, null],
    ])
  })

  it('names the referrers of what it takes off the site by what they publish, no draft of theirs', async () => {
    const set = await withChangeset('evidence-referrers')
    const { owner, envios } = set
    const draft = async (markdown: string) => {
      const now = await owner.getEntry({ collection: 'help', locale: 'es', slug: envios.slug })
      const saved = await owner.updateDraft({
        id: envios.id,
        version: now.entry?.version ?? 0,
        markdown,
      })
      if (saved.entry === undefined) throw new Error(`not saved: ${JSON.stringify(saved)}`)
      return saved.entry
    }
    const linking = await draft(page('Envíos', '[Pagos](/ayuda/pagos/).'))
    await owner.publish({ id: envios.id, version: linking.version })
    set.world.time.set('2026-11-03T00:00:00.000Z')
    await draft(page('Envíos', '[Pagos](/ayuda/pagos/), pronto.'))
    await owner.unpublish({ id: set.pagos.id, changeset: set.id })
    const reviewer = await reviewedBy(set)
    const referrer = async (by: ReturnType<typeof agent>) => {
      const found = (await by.getChangeset({ id: set.id })).referrers?.[0]?.entry
      return [found?.slug, found?.version, found?.hasUnpublishedChanges, found?.updatedAt]
    }

    expect([await referrer(owner), await referrer(reviewer)]).toEqual([
      ['envios', 5, true, '2026-11-03T00:00:00.000Z'],
      ['envios', 1, false, START],
    ])
  })
})
