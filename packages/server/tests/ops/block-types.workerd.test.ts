import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { ContentStore } from '../../src/ports.ts'
import { FEATURE, PRICED, PRICING, blockWorld, crossed, page, pricing } from './block-world.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

describe('set_block_type, get_block_type and delete_block_type in a ChangeSet', () => {
  it('records a block type at revision 1, which only its ChangeSet reads until it goes live', async () => {
    const w = await blockWorld()
    const changeset = await w.opened()

    const set = await w.define(changeset, 'pricing', PRICING)
    const outside = await w.call('get_block_type', { name: 'pricing' })
    const inside = await w.call('get_block_type', { name: 'pricing', changeset })
    const again = await w.define(changeset, 'pricing', PRICING)
    const same = await w.define(changeset, 'pricing', PRICING, 1)
    await w.define(changeset, 'feature', FEATURE)
    await w.live(changeset)
    const live = await w.call('get_block_type', { name: 'pricing' })
    const described = await w.call('describe_site', {})

    expect(set).toEqual({
      outcome: 'recorded',
      revision: 1,
      affected: { entries: [], incompatible: [], more: false },
    })
    expect(outside).toEqual({ outcome: 'not_found' })
    expect(inside).toEqual({
      outcome: 'ok',
      blockType: { revision: 1, label: {}, ...PRICING },
      affected: { entries: [], incompatible: [], more: false },
    })
    expect([again, same]).toEqual([
      { outcome: 'conflict', currentRevision: 1 },
      { outcome: 'unchanged', revision: 1 },
    ])
    expect(live).toEqual({ outcome: 'ok', blockType: { revision: 1, label: {}, ...PRICING } })
    expect(described.site.blocks).toEqual(['feature', 'pricing'])
  })

  it('makes the ChangeSet that set it stale, whose review answers conflict, and a rollback brings the old one back', async () => {
    const w = await blockWorld()
    const first = await w.opened()
    await w.define(first, 'feature', FEATURE)
    const release = await w.live(first)
    const mine = await w.opened()
    const theirs = await w.opened()
    await w.define(mine, 'feature', { ...FEATURE, description: 'Mine.' }, 1)
    await w.define(theirs, 'feature', { ...FEATURE, description: 'Theirs.' }, 1)
    await w.live(theirs)

    const read = await w.call('get_changeset', { id: mine })
    const whole = await w.call('get_changeset', {
      id: mine,
      definition: {
        kind: 'blocks',
        name: 'feature',
        generation: read.changeset?.generation ?? -1,
        hash: read.hash ?? '',
      },
    })
    const asked = await w.call('request_review', { changeset: mine })
    const { base } = await w.writer().listReleases({})
    const back = await w.approver().rollbackRelease({ id: release.id, seen: base })
    const restored = await w.call('get_block_type', { name: 'feature' })

    const stored = { ...FEATURE, slots: { default: { blocks: [], markdown: true } }, label: {} }
    const summary = {
      name: 'feature',
      change: 'changed',
      revision: 2,
      liveRevision: 3,
      stale: true,
      valueBytes: 247,
      valueHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      wasBytes: 249,
      wasHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    }
    expect(read.blocks).toEqual([summary])
    expect(read.blocks?.[0]?.valueHash).not.toBe(read.blocks?.[0]?.wasHash)
    expect(whole.definition).toEqual({
      ...read.blocks?.[0],
      kind: 'blocks',
      value: { ...stored, description: 'Mine.', revision: 2 },
      was: { ...stored, description: 'Theirs.', revision: 3 },
    })
    expect(asked.outcome).toBe('conflict')
    expect(back.outcome).toBe('rolled_back')
    expect(restored.blockType).toEqual({
      ...FEATURE,
      slots: { default: { blocks: [], markdown: true } },
      label: {},
      revision: 4,
    })
  })

  it('answers invalid for a collection the site has not, or the name of a component', async () => {
    const w = await blockWorld()
    const changeset = await w.opened()

    const unknown = await w.define(changeset, 'pricing', {
      ...PRICING,
      allowedIn: { collections: ['posts'], topLevel: true },
    })

    expect(unknown.outcome).toBe('invalid')
    expect(unknown.problems?.map((problem) => problem.path)).toEqual([
      `sites.${w.key}.blocks.pricing.allowedIn`,
    ])
  })

  it('lets a draft of its ChangeSet use it at once, and refuses it outside', async () => {
    const w = await blockWorld()
    const changeset = await w.opened()
    await w.define(changeset, 'pricing', PRICING)
    await w.define(changeset, 'feature', FEATURE)

    const inside = await w.call('create_draft', {
      collection: 'pages',
      locale: 'en',
      slug: 'plans',
      markdown: page(pricing('pro', 'For teams.', ['fast'])),
      changeset,
    })
    const outside = await w.call('create_draft', {
      collection: 'pages',
      locale: 'en',
      slug: 'other',
      markdown: page(pricing('pro', 'For teams.')),
    })

    expect(inside.verdict?.errors).toEqual([])
    expect(outside.verdict?.errors.map((error) => error.contract)).toEqual(['unknown-component'])
  })
})

describe('a change of a block type and the migration of its blocks', () => {
  async function changed() {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast'])))
    await w.publish('plans')
    await w.write('drafted', page(pricing('solo', 'For one.')))
    await w.publish('drafted')
    await w.revise('drafted', page(pricing('solo', 'For one person.')))
    const plans = await w.read('plans', { published: true })
    const drafted = await w.read('drafted', { published: true })
    const changeset = await w.opened()
    const set = await w.define(changeset, 'pricing', PRICED, 1)
    return { w, changeset, set, plans: plans.entry, drafted: drafted.entry }
  }

  it('answers what the change breaks: the published entries, and apart the drafts that hold its blocks', async () => {
    const { w, changeset, set, plans, drafted } = await changed()
    const read = await w.call('get_block_type', { name: 'pricing', changeset })

    const use = (entry: typeof plans, draft: boolean) => ({
      entry: entry?.id,
      collection: 'pages',
      revision: entry?.revision,
      draft,
      pending: [],
    })
    const affected = {
      entries: [use(plans, false), use(drafted, true)],
      incompatible: [use(drafted, true)],
      more: false,
    }

    expect(set).toEqual({ outcome: 'recorded', revision: 2, affected })
    expect(read.affected).toEqual(affected)
  })

  it('blocks the review and the activation until each broken entry has its migration in the ChangeSet', async () => {
    const { w, changeset, plans, drafted } = await changed()
    const tooEarly = await w.call('request_review', { changeset })

    const draft = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { cost: 'price' } },
      entries: [
        { id: plans?.id ?? '', revision: plans?.revision ?? '' },
        { id: drafted?.id ?? '', revision: drafted?.revision ?? '' },
      ],
    })
    const migrated = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { cost: 'price' } },
      entries: [{ id: plans?.id ?? '', revision: plans?.revision ?? '' }],
    })
    const twice = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { cost: 'price' } },
      entries: [{ id: plans?.id ?? '', revision: plans?.revision ?? '' }],
    })

    const still = await w.call('request_review', { changeset })

    expect([tooEarly.outcome, tooEarly.failedEntry]).toEqual(['blocked', plans?.id])
    expect(tooEarly.verdict?.errors.map((error) => error.code)).toEqual([
      'component.missing',
      'component.invalid',
    ])
    expect(draft).toEqual({
      outcome: 'conflicts',
      conflicts: [{ entry: drafted?.id, reason: 'draft' }],
    })
    expect(migrated).toEqual({ outcome: 'migrated', migrated: [plans?.id] })
    expect(twice).toEqual({
      outcome: 'conflicts',
      conflicts: [{ entry: plans?.id, reason: 'in_changeset' }],
    })
    expect([still.outcome, still.failedEntry]).toEqual(['blocked', drafted?.id])
  })

  async function single() {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.', ['fast'])))
    await w.publish('plans')
    const before = await w.blocks('plans', true)
    const plans = (await w.read('plans', { published: true })).entry
    const changeset = await w.opened()
    await w.define(changeset, 'pricing', PRICED, 1)
    const migrated = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { cost: 'price' }, defaults: { plan: 'none' } },
      entries: [{ id: plans?.id ?? '', revision: plans?.revision ?? '' }],
    })
    if (migrated.outcome !== 'migrated') throw new Error(JSON.stringify(migrated))
    return { w, changeset, before }
  }

  it('puts the migrated revision live with the type, every block keeping its id', async () => {
    const { w, changeset, before } = await single()

    await w.live(changeset)
    const live = await w.read('plans', { published: true, blocks: true })

    expect(live.entry?.markdown).toContain('::pricing{plan="pro" :price="10"}')
    expect(live.blocks?.map((block) => block.id)).toEqual(before.map((block) => block.id))
  })

  it('refuses the activation once the entry publishes another revision than the one migrated', async () => {
    const { w, changeset } = await single()
    await w.revise('plans', page(pricing('pro', 'For every team.', ['fast'])))
    await w.publish('plans')

    const activated = await w.activate(changeset, await w.approved(changeset))

    expect([activated.outcome, activated.release]).toEqual(['conflict', undefined])
    expect((await w.read('plans', { published: true })).entry?.markdown).toContain(
      'For every team.',
    )
  })

  it('checks again at activation the entries published since the approval', async () => {
    const { w, changeset } = await single()
    const generation = await w.approved(changeset)
    const extra = await w.write('extra', page(pricing('team', 'For all.')))
    await w.publish('extra')

    const activated = await w.activate(changeset, generation)

    expect([activated.outcome, activated.failedEntry]).toEqual(['blocked', extra.id])
  })

  it('never migrates an entry another ChangeSet changes, and names that ChangeSet', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.')))
    await w.publish('plans')
    const plans = (await w.read('plans', { published: true })).entry
    const other = await w.opened()
    const there = await w.call('get_entry', {
      collection: 'pages',
      locale: 'en',
      slug: 'plans',
      formats: ['markdown'],
      changeset: other,
    })
    const edited = await w.call('update_draft', {
      id: there.entry?.id ?? '',
      version: there.entry?.version ?? 0,
      changeset: other,
      markdown: page(pricing('pro', 'For teams, elsewhere.')),
    })
    if (edited.outcome !== 'saved') throw new Error(JSON.stringify(edited))
    const changeset = await w.opened()
    const set = await w.define(changeset, 'pricing', PRICED, 1)

    const migrated = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { cost: 'price' } },
      entries: [{ id: plans?.id ?? '', revision: plans?.revision ?? '' }],
    })

    expect(set.affected?.incompatible.map((use) => [use.entry, use.pending])).toEqual([
      [plans?.id, [other]],
    ])
    expect(migrated).toEqual({
      outcome: 'conflicts',
      conflicts: [{ entry: plans?.id, reason: 'pending' }],
    })
  })

  it('writes no migration of an entry that a draft overtook while it was planned', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.')))
    await w.publish('plans')
    const plans = (await w.read('plans', { published: true })).entry
    const changeset = await w.opened()
    await w.define(changeset, 'pricing', PRICED, 1)
    const context = w.context()
    const racing = new Proxy(context.store, {
      get(target, key, receiver) {
        if (key !== 'migrateBlocksIn') return Reflect.get(target, key, receiver)
        return async (...args: Parameters<ContentStore['migrateBlocksIn']>) => {
          await w.revise('plans', page(pricing('pro', 'For teams, overtaken.')))
          return target.migrateBlocksIn(...args)
        }
      },
    })

    const migrated = await crossed(
      'migrate_blocks',
      {
        changeset,
        name: 'pricing',
        migration: { rename: { cost: 'price' } },
        entries: [{ id: plans?.id ?? '', revision: plans?.revision ?? '' }],
      },
      { ...context, store: racing },
    )
    const read = await w.call('get_changeset', { id: changeset })

    expect(migrated).toEqual({
      outcome: 'conflicts',
      conflicts: [{ entry: plans?.id, reason: 'drifted' }],
    })
    expect(read.items).toEqual([])
  })

  it('answers unchanged for a migration in a ChangeSet that does not change the type, and for an entry it leaves as it is', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.')))
    await w.publish('plans')
    const plans = (await w.read('plans', { published: true })).entry
    const entries = [{ id: plans?.id ?? '', revision: plans?.revision ?? '' }]
    const other = await w.opened()
    const changeset = await w.opened()
    await w.define(changeset, 'pricing', PRICED, 1)

    const elsewhere = await w.call('migrate_blocks', {
      changeset: other,
      name: 'pricing',
      migration: { rename: { cost: 'price' } },
      entries,
    })
    const nothing = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { amount: 'price' } },
      entries,
    })
    const stale = await w.call('migrate_blocks', {
      changeset,
      name: 'pricing',
      migration: { rename: { cost: 'price' } },
      entries: [{ id: plans?.id ?? '', revision: 'rev_01JAB3XQ8ZK4M6N2P5R7S9T0VW' }],
    })

    expect([elsewhere, nothing, stale]).toEqual([
      { outcome: 'conflicts', conflicts: [{ entry: plans?.id, reason: 'unchanged' }] },
      { outcome: 'conflicts', conflicts: [{ entry: plans?.id, reason: 'unchanged' }] },
      { outcome: 'conflicts', conflicts: [{ entry: plans?.id, reason: 'drifted' }] },
    ])
  })

  it('records nothing when the change breaks more than 100 published entries', async () => {
    const w = await blockWorld()
    await w.typesLive()
    const add = async (at: number) => {
      await w.write(`plan-${at}`, page(pricing('pro', 'For teams.')))
      await w.publish(`plan-${at}`)
    }
    for (let at = 0; at < 100; at++) await add(at)
    const { affected } = await w.define(await w.opened(), 'pricing', PRICED, 1)
    await add(100)
    const changeset = await w.opened()

    const set = await w.define(changeset, 'pricing', PRICED, 1)
    const read = await w.call('get_block_type', { name: 'pricing', changeset })

    expect([affected?.entries.length, affected?.more]).toEqual([100, false])
    expect([set.outcome, set.affected?.entries.length, set.affected?.more]).toEqual([
      'blocked',
      100,
      true,
    ])
    expect(read.blockType?.revision).toBe(1)
  })

  it('refuses to delete a type while an entry holds its blocks', async () => {
    const w = await blockWorld()
    await w.typesLive()
    await w.write('plans', page(pricing('pro', 'For teams.')))
    await w.publish('plans')
    const changeset = await w.opened()

    const deleted = await w.call('delete_block_type', { changeset, name: 'pricing', revision: 1 })
    const missing = await w.call('delete_block_type', { changeset, name: 'gallery', revision: 1 })
    const moved = await w.call('delete_block_type', { changeset, name: 'feature', revision: 2 })
    const unused = await w.call('delete_block_type', { changeset, name: 'feature', revision: 1 })

    expect([missing, moved]).toEqual([
      { outcome: 'not_found' },
      { outcome: 'conflict', currentRevision: 1 },
    ])
    expect(deleted.outcome).toBe('blocked')
    expect(deleted.affected?.entries.map((use) => use.entry)).toEqual([
      (await w.read('plans')).entry?.id,
    ])
    expect(unused).toEqual({ outcome: 'recorded' })
  })
})

describe('a stale block type that a person of the admin deletes', () => {
  it('answers conflict at the revision of its ChangeSet, and keeps the proposal', async () => {
    const w = await blockWorld()
    const first = await w.opened()
    await w.define(first, 'feature', FEATURE)
    await w.live(first)
    const mine = await w.opened()
    const theirs = await w.opened()
    await w.define(mine, 'feature', { ...FEATURE, description: 'Mine.' }, 1)
    await w.define(theirs, 'feature', { ...FEATURE, description: 'Theirs.' }, 1)
    await w.live(theirs)

    const deleted = await w.asPerson('delete_block_type', {
      changeset: mine,
      name: 'feature',
      revision: 2,
    })
    const kept = await w.call('get_block_type', { name: 'feature', changeset: mine })

    expect(deleted).toEqual({ outcome: 'conflict', currentRevision: 2 })
    expect([kept.blockType?.revision, kept.blockType?.description]).toEqual([2, 'Mine.'])
  })
})

describe('a block type written again at the revision that is live', () => {
  it('takes what is live as its base, the same value as live included, so the ChangeSet is no more stale', async () => {
    const w = await blockWorld()
    await w.typesLive()
    const at = (await w.call('get_block_type', { name: 'pricing' })).blockType?.revision ?? -1
    const mine = await w.opened()
    const theirs = await w.opened()
    const described = { ...PRICING, description: 'The plans.' }
    await w.define(mine, 'pricing', PRICED, at)
    await w.define(theirs, 'pricing', described, at)
    await w.live(theirs)
    const stale = await w.call('get_changeset', { id: mine })
    const live = (await w.call('get_block_type', { name: 'pricing' })).blockType?.revision ?? -1

    const unseen = await w.define(mine, 'pricing', described, live)
    const written = await w.define(
      mine,
      'pricing',
      described,
      live,
      stale.blocks?.[0]?.revision ?? -1,
    )
    const read = await w.call('get_changeset', { id: mine })
    const asked = await w.call('request_review', { changeset: mine })

    expect([
      stale.blocks?.map((one) => one.stale),
      unseen.outcome,
      written.outcome,
      read.blocks?.map((one) => one.stale),
      asked.outcome,
    ]).toEqual([[true], 'conflict', 'recorded', [false], 'pending_review'])
  })
})
