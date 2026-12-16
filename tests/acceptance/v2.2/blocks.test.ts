import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  agentWith,
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
  seedToken,
  SITE_KEY,
} from '../v0.1/support/harness.ts'
import { expectOutcome, field, openSite, post, seenOf, type Site } from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site

beforeAll(async () => {
  site = await openSite(server)
})

afterAll(async () => {
  await server.close()
})

const OFFER = {
  props: {
    type: 'object',
    properties: { plan: { type: 'string' }, cost: { type: 'number' } },
    required: ['plan'],
    additionalProperties: false,
  },
  slots: { default: { markdown: true } },
  allowedIn: { collections: ['blog'], topLevel: true },
}

const PRICED = {
  ...OFFER,
  props: {
    type: 'object',
    properties: { plan: { type: 'string' }, price: { type: 'number' } },
    required: ['plan', 'price'],
    additionalProperties: false,
  },
}

const offer = (plan: string, text: string) => `::offer{plan="${plan}" :cost="10"}\n${text}\n::\n`

const withOffers = (slug: string, ...offers: readonly string[]) =>
  `${post(`Offers of ${slug}`, slug)}\n${offers.join('\n')}`

async function openChangeset(title: string): Promise<string> {
  const opened = await site.agent.call('create_changeset', { title })
  return String(field(opened.output, 'changeset', 'id'))
}

async function approved(changeset: string): Promise<unknown> {
  const asked = expectOutcome(
    await site.agent.call('request_review', { changeset }),
    'pending_review',
  )
  const seen = await seenOf(site.agent, changeset)
  const decided = await site.person.call('approve_review', {
    id: field(asked.output, 'changesetReview', 'id'),
    seen,
  })
  if (decided['outcome'] !== 'approved') throw new Error(JSON.stringify(decided))
  return seen['generation']
}

async function live(changeset: string): Promise<void> {
  const generation = await approved(changeset)
  const activated = await site.person.call('activate_changeset', { id: changeset, generation })
  if (activated['outcome'] !== 'activated') throw new Error(JSON.stringify(activated))
}

async function offerLive(): Promise<void> {
  const held = await site.agent.call('get_block_type', { name: 'offer' })
  if (held.output['outcome'] === 'ok') return
  const changeset = await openChangeset('The offer block')
  expectOutcome(
    await site.agent.call('set_block_type', { changeset, name: 'offer', revision: 0, ...OFFER }),
    'recorded',
  )
  await live(changeset)
}

async function published(slug: string, markdown: string): Promise<Record<string, unknown>> {
  const saved = await site.agent.call('create_draft', {
    collection: 'blog',
    locale: 'en',
    slug,
    markdown,
  })
  const entry = field(saved.output, 'entry')
  const draft = { id: field(entry, 'id'), version: field(entry, 'version') }
  const asked = await site.agent.call('publish', draft)
  expectOutcome(
    await site.agent.call('publish', {
      ...draft,
      acknowledgeWarnings: field(asked.output, 'verdict', 'warnings'),
    }),
    'published',
  )
  return Object(entry)
}

async function ids(slug: string): Promise<unknown[]> {
  const read = await site.agent.call('get_entry', {
    collection: 'blog',
    locale: 'en',
    slug,
    formats: ['markdown'],
    blocks: true,
  })
  const blocks = read.output['blocks']
  return Array.isArray(blocks) ? blocks.map((block: unknown) => field(block, 'id')) : []
}

describe('AC-2.2-50: a block type goes live with its ChangeSet, and each block keeps its id', () => {
  it('lets a draft of the ChangeSet use it, then gives the same ids over MCP, RPC and HTTP, which an edit keeps', async () => {
    const changeset = await openChangeset('Offers')
    await site.agent.call('set_block_type', { changeset, name: 'offer', revision: 0, ...OFFER })
    const inside = await site.agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'offers-in-a-changeset',
      markdown: withOffers('offers-in-a-changeset', offer('solo', 'For one.')),
      changeset,
    })
    const outside = await site.agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'offers-too-early',
      markdown: withOffers('offers-too-early', offer('solo', 'For one.')),
    })
    await live(changeset)
    const entry = await published(
      'offers',
      withOffers('offers', offer('solo', 'For one.'), offer('team', 'For all.')),
    )
    const mcp = await ids('offers')
    const rpc = await (
      await site.rpc()
    ).getEntry(SITE_KEY, 'blog', 'offers', 'en', { blocks: true, formats: ['document'] })
    const response = await server.fetch(`${HOLLWARE_URL}/v1/blog/en/offers?blocks=true`, {
      headers: { authorization: `Bearer ${await seedOwnerToken(server)}` },
    })
    const http = Object(await response.json())
    const read = await site.agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'offers',
      formats: ['markdown'],
    })
    const saved = await site.agent.call('update_draft', {
      id: field(entry, 'id'),
      version: field(read.output, 'entry', 'version'),
      markdown: withOffers('offers', offer('solo', 'For one person.'), offer('team', 'For all.')),
    })
    const edited = await ids('offers')
    const draft = { id: field(entry, 'id'), version: field(saved.output, 'entry', 'version') }
    const asked = await site.agent.call('publish', draft)
    expectOutcome(
      await site.agent.call('publish', {
        ...draft,
        acknowledgeWarnings: field(asked.output, 'verdict', 'warnings'),
      }),
      'published',
    )

    expect(field(inside.output, 'verdict', 'errors')).toEqual([])
    expect(field(outside.output, 'verdict', 'ok')).toBe(false)
    expect(mcp).toHaveLength(2)
    expect(field(rpc, 'blocks')).toEqual(http['blocks'])
    expect(Object(http['blocks']).map((block: unknown) => field(block, 'id'))).toEqual(mcp)
    expect(edited).toEqual(mcp)
  })
})

describe('AC-2.2-51: a change that breaks published blocks goes live only with their migration', () => {
  it('blocks the review, proposes the migration from what each entry publishes, leaves a draft to its author, and puts it live with the ids', async () => {
    await offerLive()
    const plans = await published('plans', withOffers('plans', offer('pro', 'For teams.')))
    const drafted = await published('drafted', withOffers('drafted', offer('solo', 'For one.')))
    const before = await ids('plans')
    const read = await site.agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'drafted',
      formats: ['markdown'],
    })
    await site.agent.call('update_draft', {
      id: field(drafted, 'id'),
      version: field(read.output, 'entry', 'version'),
      markdown: withOffers('drafted', offer('solo', 'For one person.')),
    })
    const changeset = await openChangeset('Offers have a price')
    const set = await site.agent.call('set_block_type', {
      changeset,
      name: 'offer',
      revision: 1,
      ...PRICED,
    })
    const affected = Object(field(set.output, 'affected', 'entries')).filter(
      (use: unknown) => field(use, 'draft') === false,
    )
    const blocked = await site.agent.call('request_review', { changeset })
    const migration = { rename: { cost: 'price' } }
    const conflicts = await site.agent.call('migrate_blocks', {
      changeset,
      name: 'offer',
      migration,
      entries: Object(field(set.output, 'affected', 'entries')).map((use: unknown) => ({
        id: field(use, 'entry'),
        revision: field(use, 'revision'),
      })),
    })
    const migrated = await site.agent.call('migrate_blocks', {
      changeset,
      name: 'offer',
      migration,
      entries: affected.map((use: unknown) => ({
        id: field(use, 'entry'),
        revision: field(use, 'revision'),
      })),
    })
    const left = await site.agent.call('request_review', { changeset })
    const there = await site.agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'drafted',
      formats: ['markdown'],
      changeset,
    })
    await site.agent.call('update_draft', {
      id: field(drafted, 'id'),
      version: field(there.output, 'entry', 'version'),
      changeset,
      markdown: withOffers('drafted', '::offer{plan="solo" :price="10"}\nFor one person.\n::\n'),
    })
    await live(changeset)
    const after = await site.agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'plans',
      formats: ['markdown'],
      published: true,
    })

    expect(set.output['outcome']).toBe('recorded')
    expect(blocked.output['outcome']).toBe('blocked')
    expect(field(conflicts.output, 'conflicts')).toEqual(
      expect.arrayContaining([{ entry: field(drafted, 'id'), reason: 'draft' }]),
    )
    expect(migrated.output['outcome']).toBe('migrated')
    expect(field(migrated.output, 'migrated')).toContain(field(plans, 'id'))
    expect([left.output['outcome'], left.output['failedEntry']]).toEqual([
      'blocked',
      field(drafted, 'id'),
    ])
    expect(before).toHaveLength(1)
    expect(field(after.output, 'entry', 'markdown')).toContain('::offer{plan="pro" :price="10"}')
    expect(await ids('plans')).toEqual(before)
  })
})

describe('AC-2.2-52: a migration takes entries:write beside layouts:manage', () => {
  it('lets a token of layouts:manage set a block type and refuses it migrate_blocks', async () => {
    const token = await seedToken(server, { scopes: ['layouts:manage'] })
    const changeset = await openChangeset('Layouts only, blocks')
    const set = await agentWith(server, token).call('set_block_type', {
      changeset,
      name: 'banner',
      revision: 0,
      ...OFFER,
    })
    const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/migrate_blocks`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        changeset,
        name: 'banner',
        migration: {},
        entries: [{ id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', revision: 'rev_1' }],
      }),
    })
    const code = field(await response.json(), 'code')
    expectOutcome(await site.agent.call('abandon_changeset', { id: changeset }), 'abandoned')

    expect([set.output['outcome'], code]).toEqual(['recorded', 'insufficient_scope'])
  })
})
