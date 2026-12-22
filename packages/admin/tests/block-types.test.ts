import { expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { createApi } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  blockedUses,
  blockDefinition,
  blockTypeSource,
  deleteBlockType,
  migratable,
  migrationOf,
  proposeMigration,
  readBlockType,
  saveBlockType,
  validBlockTypeName,
  type StoredBlockType,
} from '../app/lib/block-types.ts'

import { heldOf } from './held.ts'

const CHANGESET = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
const PUBLISHED = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
const DRAFTED = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VB'
const PENDING = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VC'

const PRICING: StoredBlockType = {
  revision: 2,
  label: { en: 'Pricing' },
  props: {
    type: 'object',
    properties: { price: { type: 'number' } },
    additionalProperties: false,
  },
  slots: {},
  allowedIn: { collections: ['posts'], topLevel: true },
}

function world(answer: unknown) {
  const sent: { url: string; body: unknown }[] = []
  const auth: Auth = {
    signIn: async () => {},
    switchSite: async () => {},
    complete: async () => '/',
    token: async () => 'access-1',
    forget: () => {},
    signOut: async () => {},
  }
  const api = createApi({
    text: () => en.api,
    fetch: async (input, init) => {
      sent.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null'),
      })
      return Response.json(answer)
    },
    auth,
    here: () => '/admin/settings/site/blocks',
  })
  return { api, sent }
}

it('edits a block type as JSON without its revision, and sends it back at the revision it read', async () => {
  const { api, sent } = world({ outcome: 'recorded', revision: 3 })
  const source = blockTypeSource(PRICING)

  expect(JSON.parse(source)).toEqual({
    label: { en: 'Pricing' },
    props: {
      type: 'object',
      properties: { price: { type: 'number' } },
      additionalProperties: false,
    },
    slots: {},
    allowedIn: { collections: ['posts'], topLevel: true },
  })
  expect(JSON.parse(blockTypeSource(null))).toEqual({
    props: { type: 'object', properties: {}, additionalProperties: false },
    allowedIn: { collections: [], topLevel: true },
  })
  expect([
    blockDefinition('[]'),
    blockDefinition('{"props":{}}'),
    blockDefinition('{"allowedIn":{}}'),
    blockDefinition('{'),
  ]).toEqual([null, null, null, null])

  await readBlockType(api, 'pricing', null)
  await readBlockType(api, 'pricing', CHANGESET)
  await saveBlockType(
    api,
    CHANGESET,
    'pricing',
    heldOf(PRICING),
    blockDefinition(source) ?? PRICING,
  )
  await saveBlockType(
    api,
    CHANGESET,
    'fresh',
    heldOf(null),
    blockDefinition(blockTypeSource(null)) ?? PRICING,
  )
  await deleteBlockType(api, CHANGESET, 'pricing', heldOf(PRICING))

  expect(sent).toEqual([
    { url: '/v1/ops/get_block_type', body: { name: 'pricing' } },
    { url: '/v1/ops/get_block_type', body: { name: 'pricing', changeset: CHANGESET } },
    {
      url: '/v1/ops/set_block_type',
      body: {
        changeset: CHANGESET,
        name: 'pricing',
        revision: 2,
        label: { en: 'Pricing' },
        props: {
          type: 'object',
          properties: { price: { type: 'number' } },
          additionalProperties: false,
        },
        slots: {},
        allowedIn: { collections: ['posts'], topLevel: true },
      },
    },
    {
      url: '/v1/ops/set_block_type',
      body: {
        changeset: CHANGESET,
        name: 'fresh',
        revision: 0,
        props: { type: 'object', properties: {}, additionalProperties: false },
        allowedIn: { collections: [], topLevel: true },
      },
    },
    {
      url: '/v1/ops/delete_block_type',
      body: { changeset: CHANGESET, name: 'pricing', revision: 2 },
    },
  ])
})

it('lists a published use with an incompatible draft once', () => {
  const use = { collection: 'posts', entry: PUBLISHED, draft: true, pending: [], revision: 'rev_1' }
  expect(
    blockedUses({
      entries: [use],
      incompatible: [use, { ...use, entry: DRAFTED }],
      more: false,
    }).map((row) => row.entry),
  ).toEqual([PUBLISHED, DRAFTED])
})

it('proposes the migration of the published entries only, never of a draft or another ChangeSet', async () => {
  const { api, sent } = world({ outcome: 'migrated', migrated: [PUBLISHED] })
  const use = { collection: 'posts', draft: false, pending: [] }
  const entries = migratable({
    entries: [
      { ...use, entry: PUBLISHED, revision: 'rev_1' },
      { ...use, entry: DRAFTED, revision: 'rev_2', draft: true },
      { ...use, entry: PENDING, revision: 'rev_3', pending: [CHANGESET] },
      { ...use, entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VD', revision: null },
    ],
    incompatible: [],
    more: false,
  })
  const migration = migrationOf('{"rename":{"cost":"price"}}')

  expect(entries).toEqual([{ id: PUBLISHED, revision: 'rev_1' }])
  expect(migration).toEqual({ rename: { cost: 'price' }, defaults: {}, drop: [] })
  expect([migrationOf('{"move":{}}'), migrationOf('{')]).toEqual([null, null])

  await proposeMigration(
    api,
    CHANGESET,
    'pricing',
    migration ?? { rename: {}, defaults: {}, drop: [] },
    entries,
  )

  expect(sent).toEqual([
    {
      url: '/v1/ops/migrate_blocks',
      body: {
        changeset: CHANGESET,
        name: 'pricing',
        migration: { rename: { cost: 'price' }, defaults: {}, drop: [] },
        entries: [{ id: PUBLISHED, revision: 'rev_1' }],
      },
    },
  ])
  expect([validBlockTypeName('pricing-table'), validBlockTypeName('Pricing table')]).toEqual([
    true,
    false,
  ])
})
