import { HollwareError, OPERATIONS, siteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { cross } from '../../src/boundary.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { jobStep } from '../../src/site/jobs.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql, storeOf } from '../support/store.ts'
import { agent, warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-14T12:00:00.000Z')

const CREATE = OPERATIONS.find((operation) => operation.name === 'create_content_version')

const DEFINITION = siteDefinitionData.parse({
  url: 'https://docs.example',
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/docs/:slug/' },
    },
  },
})

const page = (title: string, usage: string, setup = 'About setup.', limits = 'About limits.') =>
  `---\ntitle: ${title}\n---\n\nThe page ${title}.\n\n## Setup\n\n${setup}\n\n## Usage\n\n${usage}\n\n## Limits\n\n${limits}\n`

const codeOf = (error: unknown) => (error instanceof HollwareError ? error.code : error)

async function setUp() {
  const key = `port-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const store = storeOf(env.DB, { now: () => NOW })
  const scopes: Principal['scopes'] = [
    'schema:admin',
    'content:read',
    'content:write',
    'content:publish',
  ]
  const token: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes,
  }
  const person: Principal = {
    kind: 'oauth',
    userId: seeded.userId,
    clientId: 'https://hollware.test/admin/oauth-client.json',
    site: key,
    scopes,
    person: { signIn: 'google', decideWith: null },
  }
  const context = (principal: Principal = token, receipts = false): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal,
      view: 'head',
      store,
      clock: { now: () => NOW },
      client: { name: 'test-agent' },
      requestId: 'req',
      receipts,
      structure: {
        store: createStructureStore(
          env.DB,
          () => NOW,
          (site) => siteDb(env, site),
        ),
        changed: () => registry.refresh(env.DB, { force: true }),
      },
    }
  }
  const sql = siteSql(key)
  const rows = async (query: string, ...params: unknown[]) =>
    (
      await sql
        .prepare(query)
        .bind(...params)
        .all()
    ).results
  const writer = () => agent(context())
  const approver = () => agent(context(person))
  const entryOf = async (collection: string, slug: string) => {
    const [row] = await rows(
      'SELECT id, version, head_rev FROM entries WHERE site_id = ?1 AND collection = ?2 AND slug = ?3',
      key,
      collection,
      slug,
    )
    return {
      id: String(row?.['id']),
      version: Number(row?.['version']),
      head: String(row?.['head_rev']),
    }
  }
  const live = async (collection: string, slug: string, markdown: string) => {
    const entry = await entryOf(collection, slug)
    const saved = await writer().updateDraft({ id: entry.id, version: entry.version, markdown })
    if (saved.outcome !== 'saved') throw new Error(JSON.stringify(saved))
    const published = await writer().publish({ id: entry.id, version: saved.entry?.version ?? 0 })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    return (await entryOf(collection, slug)).head
  }
  const copy = async (version: string, from: string) => {
    if (CREATE === undefined) throw new Error('no create_content_version')
    await invoke(
      handlers,
      CREATE,
      CREATE.input.parse({ collection: 'docs', key: version, from, mode: 'published' }),
      context(token, true),
    )
    const stub = env.SITES.get(env.SITES.idFromName(key))
    while (
      (await runInDurableObject(stub, (_: SiteStore, state) =>
        jobStep(state.storage, env.DB, NOW),
      )) !== null
    );
    await registry.refresh(env.DB, { force: true })
  }
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const created = await writer().createDraft({
    collection: 'docs',
    locale: 'en',
    slug: 'guide',
    markdown: page('Guide', 'About usage.'),
  })
  const first = await writer().publish({
    id: created.entry?.id ?? '',
    version: created.entry?.version ?? 0,
  })
  if (first.outcome !== 'published') throw new Error(JSON.stringify(first))
  await copy('2.x', '1.x')
  await copy('3.x', '2.x')
  await live('docs@3', 'guide', page('Guide', 'About usage in 3.x.'))
  await live('docs@2', 'guide', page('Guide', 'About usage.', 'About setup in 2.x.'))
  const fix = await live(
    'docs@2',
    'guide',
    page('Guide', 'About the usage.', 'About setup in 2.x.'),
  )
  const one = await entryOf('docs', 'guide')
  const draft = await writer().updateDraft({
    id: one.id,
    version: one.version,
    markdown: page('Guide', 'About usage.', 'About setup.', 'About limits, drafted.'),
  })
  if (draft.outcome !== 'saved') throw new Error(JSON.stringify(draft))
  await writer().createDraft({
    collection: 'docs@2',
    locale: 'en',
    slug: 'added',
    markdown: page('Added', 'About usage.'),
  })
  const [usage] = await rows(
    `SELECT s.section_id FROM revision_sections s
      WHERE s.site_id = ?1 AND s.revision_id = ?2 AND s.heading = 'Usage'`,
    key,
    fix,
  )
  return {
    key,
    context,
    rows,
    writer,
    approver,
    entryOf,
    fix,
    added: (await entryOf('docs@2', 'added')).head,
    usage: String(usage?.['section_id']),
    guide: {
      one: (await entryOf('docs', 'guide')).id,
      two: (await entryOf('docs@2', 'guide')).id,
      three: (await entryOf('docs@3', 'guide')).id,
    },
  }
}

type World = Awaited<ReturnType<typeof setUp>>

let shared: Promise<World> | undefined
const world = () => (shared ??= setUp())

async function opened(world: World, title: string) {
  const answer = await world.writer().createChangeset({ title })
  if (answer.outcome !== 'created') throw new Error(JSON.stringify(answer))
  return answer.changeset.id
}

async function proposed(world: World, changeset: string, item: string) {
  const read = await world.writer().getChangeset({ id: changeset, item })
  return read.items?.[0]?.proposed
}

describe('port_change', () => {
  it('carries a fix of 2.x to 1.x, where it merges, and to 3.x, where the section diverged, in one ChangeSet', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Port the usage fix')

    const answer = await shown
      .writer()
      .portChange({ revision: shown.fix, to: ['1.x', '3.x'], changeset })

    expect({
      outcome: answer.outcome,
      ported: answer.ported?.map((entry) => [entry.id, entry.collection]),
      conflicts: answer.conflicts?.map(({ entry, conflicts }) => [entry.id, conflicts]),
      unchanged: answer.unchanged,
      missing: answer.missing,
      archived: answer.archived,
    }).toEqual({
      outcome: 'ported',
      ported: [[shown.guide.one, 'docs']],
      conflicts: [
        [
          shown.guide.three,
          [
            {
              kind: 'section',
              id: shown.usage,
              base: '## Usage\n\nAbout usage.\n\n',
              ours: '## Usage\n\nAbout usage in 3.x.\n\n',
              theirs: '## Usage\n\nAbout the usage.\n\n',
            },
          ],
        ],
      ],
      unchanged: [],
      missing: [],
      archived: [],
    })
    expect(await proposed(shown, changeset, shown.guide.one)).toBe(
      page('Guide', 'About the usage.'),
    )
    expect(await proposed(shown, changeset, shown.guide.three)).toBe(null)
  })

  it('shows the port that waits in get_changeset, and leaves the ChangeSet neither reviewed nor activated until resolve_item settles it', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Port and settle')
    await shown.writer().portChange({ revision: shown.fix, to: ['1.x', '3.x'], changeset })

    const read = await shown.writer().getChangeset({ id: changeset })
    const asked = await shown.writer().requestReview({ changeset })
    const activated = await shown.approver().activateChangeset({
      id: changeset,
      generation: read.changeset?.generation ?? -1,
    })

    expect(read.items).toHaveLength(2)
    expect(
      new Map(
        read.items?.map((item) => [item.entry.id, [item.port?.from, item.port?.conflicts.length]]),
      ),
    ).toEqual(
      new Map([
        [
          shown.guide.three,
          [{ entry: shown.guide.two, revision: shown.fix, collection: 'docs@2' }, 1],
        ],
        [shown.guide.one, [undefined, undefined]],
      ]),
    )
    expect([asked.outcome, asked.failedEntry]).toEqual(['unresolved', shown.guide.three])
    expect([activated.outcome, activated.failedEntry]).toEqual(['unresolved', shown.guide.three])

    const settled = await shown.writer().resolveItem({
      id: changeset,
      item: shown.guide.three,
      generation: read.changeset?.generation ?? -1,
      resolutions: [{ kind: 'section', id: shown.usage, take: 'theirs' }],
    })
    const after = await shown.writer().getChangeset({ id: changeset, item: shown.guide.three })

    expect([settled.outcome, settled.markdown]).toEqual([
      'resolved',
      page('Guide', 'About the usage.'),
    ])
    expect([after.items?.[0]?.port, after.items?.[0]?.proposed]).toEqual([
      undefined,
      page('Guide', 'About the usage.'),
    ])
  })

  it('answers unresolved to resolve_item while a unit of the port is left, and writes nothing', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Port left open')
    await shown.writer().portChange({ revision: shown.fix, to: ['3.x'], changeset })
    const read = await shown.writer().getChangeset({ id: changeset })

    const answer = await shown.writer().resolveItem({
      id: changeset,
      item: shown.guide.three,
      generation: read.changeset?.generation ?? -1,
    })
    const after = await shown.writer().getChangeset({ id: changeset })

    expect([answer.outcome, answer.conflicts?.map((conflict) => conflict.id)]).toEqual([
      'unresolved',
      [shown.usage],
    ])
    expect(after.changeset?.generation).toBe(read.changeset?.generation)
  })

  it('lists a version without the page in missing, and a page that has the change in unchanged', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Port twice')
    await shown.writer().portChange({ revision: shown.fix, to: ['1.x'], changeset })

    const again = await shown.writer().portChange({ revision: shown.fix, to: ['1.x'], changeset })
    const missing = await shown
      .writer()
      .portChange({ revision: shown.added, to: ['1.x', '3.x'], changeset })

    expect([again.outcome, again.unchanged?.map((entry) => entry.id), again.missing]).toEqual([
      'unchanged',
      [shown.guide.one],
      [],
    ])
    expect([missing.outcome, missing.ported, missing.missing]).toEqual([
      'unchanged',
      [],
      ['1.x', '3.x'],
    ])
  })

  it('refuses a port to its own version, to an alias, to an unknown version, and onto a port that waits', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Refusals')
    await shown.writer().portChange({ revision: shown.fix, to: ['3.x'], changeset })
    const port = (to: string[]) =>
      shown
        .writer()
        .portChange({ revision: shown.fix, to, changeset })
        .then(
          () => 'ported',
          (error: unknown) => codeOf(error),
        )

    expect([
      await port(['2.x']),
      await port(['stable']),
      await port(['9.x']),
      await port(['3.x']),
    ]).toEqual(['invalid_input', 'invalid_input', 'unknown_content_version', 'invalid_input'])
  })

  it('answers not_found to a revision of another ChangeSet, and not_open to a closed ChangeSet', async () => {
    const shown = await world()
    const other = await opened(shown, 'Elsewhere')
    await shown.writer().updateDraft({
      id: shown.guide.two,
      version: (await shown.entryOf('docs@2', 'guide')).version,
      markdown: page('Guide', 'About usage elsewhere.'),
      changeset: other,
    })
    const [elsewhere] = await shown.rows(
      'SELECT id FROM revisions WHERE site_id = ?1 AND changeset_id = ?2',
      shown.key,
      other,
    )
    const changeset = await opened(shown, 'Closed')
    await shown.writer().abandonChangeset({ id: changeset })

    const foreign = await shown.writer().portChange({
      revision: String(elsewhere?.['id']),
      to: ['1.x'],
      changeset: await opened(shown, 'Here'),
    })
    const closed = await shown.writer().portChange({ revision: shown.fix, to: ['1.x'], changeset })

    expect([foreign.outcome, closed.outcome]).toEqual(['not_found', 'not_open'])
  })

  it('puts the ported fix live in 1.x and 3.x once the conflict is settled and the ChangeSet approved', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Port live')
    await shown.writer().portChange({ revision: shown.fix, to: ['1.x', '3.x'], changeset })
    const read = await shown.writer().getChangeset({ id: changeset })
    await shown.writer().resolveItem({
      id: changeset,
      item: shown.guide.three,
      generation: read.changeset?.generation ?? -1,
      resolutions: [{ kind: 'section', id: shown.usage, take: 'theirs' }],
    })
    const asked = await shown.writer().requestReview({ changeset })
    const now = await shown.writer().getChangeset({ id: changeset })
    const seen = {
      generation: now.changeset?.generation ?? -1,
      hash: now.hash ?? '',
      base: now.base ?? { releaseId: null, activationSeq: -1 },
    }
    await shown.approver().approveReview({ id: asked.changesetReview?.id ?? '', seen })

    const activated = await shown
      .approver()
      .activateChangeset({ id: changeset, generation: seen.generation })
    const published = await shown.rows(
      `SELECT e.collection, r.markdown FROM entries e
        JOIN revisions r ON r.site_id = e.site_id AND r.id = e.published_rev
        WHERE e.site_id = ?1 AND e.slug = 'guide' ORDER BY e.collection`,
      shown.key,
    )

    expect(activated.outcome).toBe('activated')
    expect(published).toEqual([
      { collection: 'docs', markdown: page('Guide', 'About the usage.') },
      { collection: 'docs@2', markdown: page('Guide', 'About the usage.', 'About setup in 2.x.') },
      { collection: 'docs@3', markdown: page('Guide', 'About the usage.') },
    ])
  })
})

describe('the store of a port', () => {
  it('writes nothing once the entry moved past the version the port read', async () => {
    const shown = await world()
    const changeset = await opened(shown, 'Moved meanwhile')
    const generation = (await shown.writer().getChangeset({ id: changeset })).changeset?.generation

    const written = await shown.context().store.portIn(shown.key, changeset, {
      generation: generation ?? -1,
      items: [
        {
          entryId: shown.guide.one,
          expectedVersion: 1,
          revision: null,
          translationGroup: null,
          port: { base: null, revision: shown.fix },
        },
      ],
    })
    const after = await shown.writer().getChangeset({ id: changeset })

    expect([written.outcome, after.items]).toEqual(['conflict', []])
  })
})

describe('port_change to an archived version', () => {
  it('lists the archived version in archived and carries the change to the others', async () => {
    const shown = await setUp()
    await handlers.update_content_version(
      { collection: 'docs', contentVersion: '3.x', maintenance: 'archived' },
      shown.context(),
    )
    const changeset = await opened(shown, 'Port past an archive')

    const answer = await shown
      .writer()
      .portChange({ revision: shown.fix, to: ['3.x', '1.x'], changeset })

    expect([
      answer.outcome,
      answer.ported?.map((entry) => entry.id),
      answer.missing,
      answer.archived,
    ]).toEqual(['ported', [shown.guide.one], [], ['3.x']])
  })
})

describe('port_change and resolve_item for a token bounded to a path', () => {
  it('ports and settles in its own ChangeSet within its bounds, and touches no source or page outside them', async () => {
    const shown = await setUp()
    const { principal } = shown.context()
    if (principal.kind !== 'token') throw new Error('the writer is a token')
    const bounds = { collections: ['docs'], paths: ['guide'], changeset: null }
    const bounded = shown.context({ ...principal, bounds })
    const run = (name: string, input: Record<string, unknown>) => {
      const spec = OPERATIONS.find((operation) => operation.name === name)
      if (spec === undefined) throw new Error(`no ${name}`)
      return cross(
        { handlers, audit: null },
        spec,
        { idempotencyKey: `${name}-${crypto.randomUUID()}`, ...input },
        bounded,
      ).then(
        (answer) => Object(answer),
        (error: unknown) => codeOf(error),
      )
    }
    const moved = async (collection: string, slug: string) => {
      const entry = await shown.entryOf(collection, 'guide')
      const answer = await shown.writer().moveEntry({ id: entry.id, version: entry.version, slug })
      if (answer.outcome !== 'moved') throw new Error(JSON.stringify(answer))
    }
    const first = await opened(shown, 'Bounded port')
    const second = await opened(shown, 'Bounded port again')
    const third = await opened(shown, 'Bounded port from outside')
    const fourth = await opened(shown, 'Bounded port to outside')

    const ported = await run('port_change', {
      revision: shown.fix,
      to: ['1.x', '3.x'],
      changeset: first,
    })
    const resolved = await run('resolve_item', {
      id: first,
      item: shown.guide.three,
      generation: (await shown.writer().getChangeset({ id: first })).changeset?.generation,
      resolutions: [{ kind: 'section', id: shown.usage, take: 'theirs' }],
    })
    const waiting = await run('port_change', {
      revision: shown.fix,
      to: ['3.x'],
      changeset: second,
    })
    await moved('docs@2', 'guide-two')
    const again = (await shown.writer().getChangeset({ id: second })).changeset?.generation
    const sourced = await Promise.all([
      run('resolve_item', {
        id: second,
        item: shown.guide.three,
        generation: again,
        resolutions: [{ kind: 'section', id: shown.usage, take: 'theirs' }],
      }),
      run('port_change', { revision: shown.fix, to: ['3.x'], changeset: third }),
    ])
    await moved('docs@3', 'guide-three')
    const target = await run('port_change', {
      revision: (await shown.entryOf('docs', 'guide')).head,
      to: ['3.x'],
      changeset: fourth,
    })

    expect([ported.outcome, resolved.outcome, waiting.outcome]).toEqual([
      'ported',
      'resolved',
      'ported',
    ])
    expect(sourced).toEqual(['insufficient_scope', 'insufficient_scope'])
    expect(target).toBe('insufficient_scope')
    expect((await shown.writer().getChangeset({ id: fourth })).items).toEqual([])
  })
})
