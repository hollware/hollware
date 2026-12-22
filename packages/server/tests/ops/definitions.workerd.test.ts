import { OPERATIONS, type OperationByName, type OperationName } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'

import { cross } from '../../src/boundary.ts'
import { allHandlers } from '../../src/ops/index.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteEventFor } from '../../src/ops/event.ts'
import { runDueActivations } from '../../src/schedule/run.ts'
import { routed } from '../support/store.ts'
import { DEFINITION, LIVE, NOW, setUp } from './definition-world.ts'
import { warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

function crossed<Name extends OperationName>(
  name: Name,
  input: z.input<OperationByName<Name>['input']>,
  context: OperationContext,
): Promise<z.output<OperationByName<Name>['output']>> {
  const spec = OPERATIONS.find((one): one is OperationByName<Name> => one.name === name)
  if (spec === undefined) throw new Error(`no operation ${name}`)
  return cross({ handlers, audit: null }, spec, input, context)
}

const TITLED = {
  ...DEFINITION,
  collections: {
    docs: {
      ...DEFINITION.collections.docs,
      schema: { ...DEFINITION.collections.docs.schema, required: ['title'] },
    },
  },
}

const UNTITLED = `---\nsummary: No title.\n---\n\nA page with no title.\n`

describe('the site a ChangeSet would leave', () => {
  it('answers conflict, naming the problem, to a write in a ChangeSet whose definition does not hold, and its menus still record', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    await world.store.recordDefinitionChanges(world.key, changeset, [
      { path: ['defaultLocale'], value: '"fr"', base: '["en"]', expected: 0 },
    ])

    await expect(
      crossed(
        'create_draft',
        { collection: 'docs', locale: 'en', slug: 'intro', markdown: UNTITLED, changeset },
        world.context(),
      ),
    ).rejects.toThrow(
      `The ChangeSet ${changeset} would leave a site whose definition does not hold: sites.${world.key}.defaultLocale is "fr", which is not one of the locales ("en").`,
    )
    await expect(
      crossed('get_changeset', { id: changeset }, world.context()),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(
      await crossed(
        'set_menu',
        { changeset, name: 'main', revision: 0, items: [] },
        world.context(),
      ),
    ).toEqual({ outcome: 'recorded', revision: 1 })
  })

  it('checks a draft of a ChangeSet by the schema the ChangeSet sets, when it is written, reviewed, approved and activated at a time', async () => {
    const world = await setUp(TITLED)
    const changeset = await world.opened()
    await world.store.recordDefinitionChanges(world.key, changeset, [
      {
        path: ['collections', 'docs', 'schema'],
        value: JSON.stringify(DEFINITION.collections.docs.schema),
        base: `[${JSON.stringify(TITLED.collections.docs.schema)}]`,
        expected: 0,
      },
    ])

    const created = await crossed(
      'create_draft',
      { collection: 'docs', locale: 'en', slug: 'intro', markdown: UNTITLED, changeset },
      world.context(),
    )
    const asked = await crossed('request_review', { changeset }, world.context())
    const read = await crossed('get_changeset', { id: changeset }, world.context())
    const seen = {
      generation: read.changeset?.generation ?? -1,
      hash: read.hash ?? '',
      base: read.base ?? { releaseId: null, activationSeq: -1 },
    }
    const approved = await world
      .approver()
      .approveReview({ id: asked.changesetReview?.id ?? '', seen })
    const scheduled = await crossed(
      'activate_changeset',
      { id: changeset, generation: seen.generation, publishAt: '2026-12-15T13:00:00.000Z' },
      world.context(world.person),
    )
    const ran = await runDueActivations({
      key: world.context().site.key,
      site: async () => world.context().site,
      store: world.store,
      clock: { now: () => new Date('2026-12-15T13:00:01.000Z') },
      mayActivate: async (userId) => userId === world.seeded.userId,
      log: () => undefined,
    })

    expect([created.outcome, asked.outcome, approved.outcome, scheduled.outcome, ran]).toEqual([
      'saved',
      'pending_review',
      'approved',
      'scheduled',
      1,
    ])
  })
  it('fails an activation at a time, as conflict, once the live definition leaves its ChangeSet a site that does not hold', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    await world.store.recordDefinitionChanges(world.key, changeset, [
      {
        path: ['collections', 'docs', 'schema'],
        value: JSON.stringify(DEFINITION.collections.docs.schema),
        base: `[${JSON.stringify(DEFINITION.collections.docs.schema)}]`,
        expected: 0,
      },
    ])
    const generation = await world.approved(changeset)
    await crossed(
      'activate_changeset',
      { id: changeset, generation, publishAt: '2026-12-15T13:00:00.000Z' },
      world.context(world.person),
    )
    await world.define({
      ...DEFINITION,
      collections: { pages: { ...DEFINITION.collections.docs, routes: { en: '/:slug/' } } },
    })
    const logged: object[] = []

    const ran = await runDueActivations({
      key: world.context().site.key,
      site: async () => world.context().site,
      store: world.store,
      clock: { now: () => new Date('2026-12-15T13:00:01.000Z') },
      mayActivate: async (userId) => userId === world.seeded.userId,
      log: (entry) => logged.push(entry),
    })

    expect([ran, logged.map((entry) => Reflect.get(entry, 'outcome'))]).toEqual([0, ['conflict']])
  })
})

describe('the revisions of a definition a ChangeSet changes', () => {
  it('keeps a menu saved twice in a ChangeSet fresh, and puts it live', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const items = [...LIVE.items, { depth: 0, label: { en: 'Blog' }, link: { path: '/blog/' } }]

    const first = await world.writer().setMenu({ changeset, name: 'main', revision: 1, items })
    const second = await world
      .writer()
      .setMenu({ changeset, name: 'main', revision: 2, items: items.slice(1) })
    const menus = (await world.writer().getChangeset({ id: changeset })).menus
    await world.live(changeset)

    expect([first, second, menus]).toEqual([
      { outcome: 'recorded', revision: 2 },
      { outcome: 'recorded', revision: 3 },
      [{ name: 'main', change: 'changed', revision: 3, liveRevision: 1, stale: false }],
    ])
    expect((await world.writer().getMenu({ name: 'main' })).menu?.revision).toBe(3)
  })

  it('never gives a menu deleted in a ChangeSet and made again there a revision it had, so who read the first writes over nothing', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    const set = (revision: number, label: string) =>
      crossed(
        'set_menu',
        { changeset, name: 'main', revision, label: { en: label }, items: [] },
        world.context(),
      )
    const remove = (revision: number) =>
      crossed('delete_menu', { changeset, name: 'main', revision }, world.context())

    const first = await set(0, 'First')
    const again = await set(1, 'Again')
    await remove(2)
    const second = await set(0, 'Second')
    const late = await set(1, 'Late')
    await remove(3)
    const deleted = await world.store.recordDefinitionChanges(world.key, changeset, [
      { path: ['menus', 'main'], value: null, base: '[]', expected: 5 },
    ])
    const third = await set(0, 'Third')

    expect([first, again, second, third].map(({ revision }) => revision)).toEqual([1, 2, 3, 4])
    expect([late.outcome, deleted]).toEqual(['conflict', 'recorded'])
  })

  it('answers conflict at the review of a ChangeSet that deletes a menu another ChangeSet changed first', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const deleting = await world.opened()
    const changing = await world.opened()
    await world.writer().deleteMenu({ changeset: deleting, name: 'main', revision: 1 })
    await world.writer().setMenu({ changeset: changing, name: 'main', revision: 1, items: [] })

    await world.live(changing)
    const menus = (await world.writer().getChangeset({ id: deleting })).menus
    const asked = await world.writer().requestReview({ changeset: deleting })

    expect(menus).toEqual([
      { name: 'main', change: 'deleted', revision: null, liveRevision: 2, stale: true },
    ])
    expect(asked).toEqual({ outcome: 'conflict' })
  })

  it('answers conflict to the second of two saves of a menu at the same revision at once', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    const save = (path: string) =>
      world.writer().setMenu({
        changeset,
        name: 'main',
        revision: 0,
        items: [{ depth: 0, label: { en: 'One' }, link: { path } }],
      })

    const answers = await Promise.all([save('/one/'), save('/two/')])

    expect(answers).toEqual([
      { outcome: 'recorded', revision: 1 },
      { outcome: 'conflict', currentRevision: 1 },
    ])
  })

  it('reviews a ChangeSet that deletes a menu another ChangeSet deleted first', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const first = await world.opened()
    const second = await world.opened()
    for (const changeset of [first, second]) {
      await world.writer().deleteMenu({ changeset, name: 'main', revision: 1 })
    }

    await world.live(first)
    const asked = await world.writer().requestReview({ changeset: second })

    expect(asked.outcome).toBe('pending_review')
  })

  it('records a change of the definition only at the record of it the writer read', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    const change = (value: string, expected: number) => ({
      path: ['menus', 'main'],
      value,
      base: '[]',
      expected,
    })
    const menu = (revision: number) => JSON.stringify({ ...LIVE, revision })

    const first = await world.store.recordDefinitionChanges(world.key, changeset, [
      change(menu(1), 0),
    ])
    const again = await world.store.recordDefinitionChanges(world.key, changeset, [
      change(menu(2), 0),
    ])
    const next = await world.store.recordDefinitionChanges(world.key, changeset, [
      change(menu(2), 1),
    ])
    const taken = await world.store.recordDefinitionChanges(world.key, changeset, [
      change(menu(2), 2),
    ])
    const held = await world.store.changesetDefinition(world.key, changeset)

    expect([first, again, next, taken]).toEqual(['recorded', 'conflict', 'recorded', 'conflict'])
    expect(held.changes).toEqual([
      { path: ['menus', 'main'], value: menu(2), base: '[]', revision: 2 },
    ])
  })
})

describe('a rollback of the definition', () => {
  it('brings a menu back at a revision none had before, which makes a ChangeSet set over the later one stale', async () => {
    const world = await setUp()
    const first = await world.opened()
    await world.writer().setMenu({ changeset: first, name: 'main', revision: 0, items: [] })
    const kept = await world.live(first)
    const second = await world.opened()
    await world.writer().setMenu({
      changeset: second,
      name: 'main',
      revision: 1,
      items: [{ depth: 0, label: { en: 'Blog' }, link: { path: '/blog/' } }],
    })
    await world.live(second)
    const pending = await world.opened()
    await world.writer().setMenu({ changeset: pending, name: 'main', revision: 2, items: [] })

    const { base } = await world.writer().listReleases({})
    const rolled = await world.approver().rollbackRelease({ id: kept.id, seen: base })
    const restored = await world.writer().getMenu({ name: 'main' })
    const menus = (await world.writer().getChangeset({ id: pending })).menus

    expect(rolled.outcome).toBe('rolled_back')
    expect([restored.menu?.revision, restored.menu?.items]).toEqual([4, []])
    expect(menus).toEqual([
      { name: 'main', change: 'changed', revision: 3, liveRevision: 4, stale: true },
    ])
  })

  it('answers conflict to a rollback that would leave a menu linking an entry it takes off the site', async () => {
    const world = await setUp()
    const before = await world.opened()
    await world.writer().setMenu({ changeset: before, name: 'footer', revision: 0, items: [] })
    const kept = await world.live(before)
    const linking = await world.opened()
    const intro = await world.draft('intro', linking)
    await world.writer().setMenu({
      changeset: linking,
      name: 'main',
      revision: 0,
      items: [{ depth: 0, link: { entry: intro.id } }],
    })
    await world.live(linking)
    const main = (await world.writer().getMenu({ name: 'main' })).menu
    await world.define(
      {
        ...DEFINITION,
        menus: { footer: { revision: 1, label: {}, items: [] }, main, side: main },
      },
      3,
    )

    const { base } = await world.writer().listReleases({})
    const rolled = world.approver().rollbackRelease({ id: kept.id, seen: base })

    await expect(rolled).rejects.toThrow(
      `The rollback to ${kept.id} would leave menus linking entries it takes off the site: side (${main?.items[0]?.id ?? ''}) to ${intro.id}.`,
    )
    expect((await world.writer().getMenu({ name: 'main' })).outcome).toBe('ok')
  })
})

describe('a write of the definition outside a ChangeSet', () => {
  it('writes a fresh revision only above every revision its path had', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const write = (fresh: boolean) =>
      world.store.writeDefinition(world.key, {
        expected: 1,
        definition: JSON.stringify({ ...DEFINITION, menus: { main: LIVE } }),
        changes: [{ path: ['menus', 'main'], before: null, after: JSON.stringify(LIVE) }],
        promotions: [],
        deletions: [],
        redirects: [],
        retargets: [],
        event: siteEventFor({
          site: world.key,
          at: NOW.toISOString(),
          definitions: [],
        }),
        ...(fresh ? { fresh } : {}),
      })

    expect([await write(true), await write(false)]).toEqual(['conflict', 'written'])
  })
})

describe('a rollback that keeps or refuses', () => {
  it('keeps the live menu, at its revision, when the rollback would bring back the same items', async () => {
    const world = await setUp()
    const set = async (
      revision: number,
      items: { depth: number; label: { en: string }; link: { path: string } }[],
    ) => {
      const changeset = await world.opened()
      await world.writer().setMenu({ changeset, name: 'main', revision, items })
      return world.live(changeset)
    }
    const kept = await set(0, [])
    await set(1, [{ depth: 0, label: { en: 'Blog' }, link: { path: '/blog/' } }])
    await set(2, [])

    const { base } = await world.writer().listReleases({})
    const rolled = await world.approver().rollbackRelease({ id: kept.id, seen: base })

    expect([
      rolled.outcome,
      (await world.writer().getMenu({ name: 'main' })).menu?.revision,
    ]).toEqual(['unchanged', 3])
  })

  it('answers conflict to a rollback that would bring back a menu that does not hold', async () => {
    const world = await setUp()
    const before = await world.opened()
    await world.writer().setMenu({ changeset: before, name: 'footer', revision: 0, items: [] })
    const kept = await world.live(before)
    await routed(env.DB, world.key)
      .prepare(
        `INSERT INTO definition_changes (id, site_id, seq, path, before, after, created_at, updated_at)
          VALUES ('dch_broken', ?1, 1000000, '["menus","main"]', '{"revision":"one","label":{},"items":[]}', NULL, ?2, ?2)`,
      )
      .bind(world.key, NOW.toISOString())
      .run()

    const { base } = await world.writer().listReleases({})

    await expect(world.approver().rollbackRelease({ id: kept.id, seen: base })).rejects.toThrow(
      `The rollback to ${kept.id} would leave a site whose definition does not hold: sites.${world.key}.menus.main.revision Invalid input: expected number, received string.`,
    )
  })
})

describe('the versions of the content in a ChangeSet', () => {
  async function versioned() {
    const world = await setUp()
    await crossed('enable_content_versions', { collection: 'docs', key: '1.x' }, world.context())
    await crossed(
      'create_content_version',
      { collection: 'docs', key: '2.x', mode: 'empty' },
      world.context(),
    )
    return world
  }

  it('answers conflict to a deletion in a ChangeSet whose definition does not hold', async () => {
    const world = await versioned()
    const changeset = await world.opened()
    await world.store.recordDefinitionChanges(world.key, changeset, [
      { path: ['defaultLocale'], value: '"fr"', base: '["en"]', expected: 0 },
    ])

    await expect(
      crossed(
        'delete_content_version',
        { collection: 'docs', contentVersion: '2.x', redirectTo: '/docs/', changeset },
        world.context(),
      ),
    ).rejects.toThrow(
      `The deletion would leave a site whose definition does not hold: sites.${world.key}.defaultLocale is "fr", which is not one of the locales ("en").`,
    )
  })

  it('answers conflict to the second of two changes of a version at once in a ChangeSet', async () => {
    const world = await versioned()
    const changeset = await world.opened()
    const change = (label: string) =>
      crossed(
        'update_content_version',
        { collection: 'docs', contentVersion: '2.x', label: { en: label }, changeset },
        world.context(),
      )

    const answers = await Promise.allSettled([change('Two'), change('Second')])

    expect(
      answers.map((one) => (one.status === 'fulfilled' ? one.value.outcome : one.reason.message)),
    ).toEqual([
      'recorded',
      `The ChangeSet ${changeset} recorded another change at the same place while this one was made.`,
    ])
  })
})

describe('the definitions only a ChangeSet changes', () => {
  it('keeps the menus of the site through set_collection', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })

    const kept = await crossed(
      'set_collection',
      {
        version: 1,
        name: 'pages',
        collection: { ...DEFINITION.collections.docs, routes: { en: '/:slug/' } },
      },
      world.context(),
    )
    const structure = await crossed('get_structure', {}, world.context())

    expect([kept.outcome, structure.definition.menus]).toEqual(['updated', { main: LIVE }])
  })

  it('refuses a new site whose menus do not hold, or link an entry', async () => {
    const world = await setUp()
    const owner = world.context({
      kind: 'token',
      userId: world.seeded.userId,
      tokenId: world.seeded.tokenId,
      site: world.key,
      scopes: ['site:owner'],
    })
    const site = (key: string, menus: Record<string, unknown>) =>
      crossed('create_site', { key, definition: { ...DEFINITION, menus } }, owner)

    const broken = await site('broken', { main: { revision: 'one', label: {}, items: [] } })
    const linked = await site('linked', {
      main: {
        revision: 1,
        label: {},
        items: [
          {
            id: LIVE.items[0]?.id,
            depth: 0,
            label: {},
            link: { entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', collection: 'docs' },
          },
        ],
      },
    })

    expect([broken, linked]).toEqual([
      {
        outcome: 'invalid',
        problems: [
          {
            path: 'sites.broken.menus.main.revision',
            message: 'Invalid input: expected number, received string',
            fix: 'Change it with set_menu in a ChangeSet, as the message says.',
          },
        ],
      },
      {
        outcome: 'invalid',
        problems: [
          {
            path: 'sites.linked.menus.main',
            message: 'links ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW, an entry a new site does not have',
            fix: 'Link to a path, and link entries with set_menu once they are published.',
          },
        ],
      },
    ])
  })
})
