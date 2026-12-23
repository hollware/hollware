import { Validator } from '@cfworker/json-schema'
import { getChangeset, type Scope } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'
import * as z from 'zod'

import type { Principal } from '../../src/auth/types.ts'
import { editorialTools } from '../../src/mcp/compact/server.ts'
import { lean } from '../../src/mcp/compact/specs.ts'
import { compactTools } from '../../src/mcp/compact/tools.ts'
import type { McpCall } from '../../src/mcp/index.ts'
import { createToolTable, listedTool } from '../../src/mcp/tools.ts'
import type {
  ContentStore,
  GrantRecord,
  SettledOperation,
  StoredOperation,
} from '../../src/ports.ts'
import {
  CANNED,
  CLOCK,
  endpointWith,
  ENTRY_ID,
  INPUTS,
  oauthPrincipal,
  rpc,
  SITE,
  STORE,
  tokenPrincipal,
  type Overrides,
} from './support.ts'

const CHANGE = 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX'

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function field(value: unknown, ...path: string[]): unknown {
  let current = value
  for (const key of path) current = recordOf(current)?.[key]
  return current
}

const TOOLS = [
  'apply_change',
  'check_change',
  'commit_change',
  'describe_site',
  'get_change',
  'open_change',
  'read_site',
  'search',
  'upload_asset',
]

const CEILINGS: Record<string, number> = {
  apply_change: 6_600,
  check_change: 600,
  commit_change: 1_000,
  describe_site: 700,
  get_change: 1_300,
  open_change: 550,
  read_site: 5_600,
  search: 2_200,
  upload_asset: 2_200,
}

interface Row extends StoredOperation {
  retired: boolean
}

function receiptsStore() {
  const rows: Row[] = []
  const live = (key: string) => rows.find((row) => row.key === key && !row.retired)
  const store: ContentStore = {
    ...STORE,
    within: () => store,
    changesetDefinition: async () => ({ version: 1, definition: null, changes: [] }),
    findOperation: async (_site, ref) =>
      ('id' in ref ? rows.find((row) => row.id === ref.id) : live(ref.key)) ?? null,
    settleOperation: async (_site, settled: SettledOperation) => {
      for (const row of rows) {
        if (
          row.key === settled.key &&
          row.id !== settled.id &&
          ['refused', 'failed'].includes(row.state)
        ) {
          row.retired = true
        }
      }
      const holder = live(settled.key)
      if (holder !== undefined && holder.id !== settled.id) return false
      const row: Row = {
        id: settled.id,
        key: settled.key,
        name: settled.name,
        argsHash: settled.argsHash,
        state: settled.state,
        outcome: settled.outcome,
        actorUserId: settled.actor.userId,
        identity: settled.identity,
        grant: settled.grant?.id ?? null,
        resultHash: settled.resultHash ?? null,
        createdAt: settled.at,
        updatedAt: settled.at,
        result: settled.result,
        actor: settled.actor,
        retired: false,
      }
      const at = rows.findIndex((existing) => existing.id === settled.id)
      if (at === -1) rows.push(row)
      else rows[at] = row
      return true
    },
  }
  return { rows, store }
}

function withGrant(kind: GrantRecord['kind'], id = 'grt_01JAB3XQ8ZK4M6N2P5R7S9T0VA'): Principal {
  const token = tokenPrincipal()
  const grant: GrantRecord = {
    id,
    kind,
    agentUserId: 'usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
    agent: 'reviewer',
    issuedBy: null,
    intent: null,
    scopes: ['content:read', 'entries:write'],
    expiresAt: '2027-01-01T00:00:00.000Z',
    budget: { operations: null, revisions: null, bytes: null },
    issuedAt: '2026-12-01T00:00:00.000Z',
    ...(kind === 'changeset_review'
      ? {
          target: {
            changeset: CHANGE,
            review: 'rvw_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
            generation: 1,
            hash: '0'.repeat(64),
            snapshot: '0'.repeat(64),
          },
        }
      : {}),
  }
  return token.kind === 'token'
    ? { ...token, agent: { name: 'reviewer', review: null, grant } }
    : token
}

const READS_ONLY: ContentStore = {
  ...STORE,
  changesetDefinition: async () => ({ version: 1, definition: null, changes: [] }),
}

function editorial(principal: Principal, store: ContentStore = READS_ONLY): McpCall {
  return {
    principal,
    requestId: 'req_editorial',
    profile: 'editorial',
    context: { site: SITE, store, clock: CLOCK, receipts: true },
  }
}

async function call(endpoint: Parameters<typeof rpc>[0], at: McpCall, name: string, args: unknown) {
  const answer = await rpc(
    endpoint,
    'modern',
    'tools/call',
    { name, arguments: args },
    { call: at },
  )
  return {
    status: answer.status,
    isError: answer.result['isError'],
    output: recordOf(answer.result['structuredContent']),
    text: answer.result['content'],
    message: answer.message,
    headers: answer.headers,
  }
}

async function listed(principal: Principal) {
  const { endpoint } = endpointWith()
  const answer = await rpc(endpoint, 'modern', 'tools/list', {}, { call: editorial(principal) })
  const tools = answer.result['tools']
  const names = Array.isArray(tools) ? tools.map((tool) => Reflect.get(Object(tool), 'name')) : []
  return { names, result: answer.result }
}

const draft = (slug: string) => ({
  kind: 'create',
  collection: 'blog',
  locale: 'en',
  slug,
  markdown: `---\ntitle: ${slug}\n---\n\nA post.\n`,
})

describe('the tools of the editorial profile', () => {
  it('are its nine, by name, the same at each listing', async () => {
    const first = await listed(oauthPrincipal())
    const second = await listed(oauthPrincipal())

    expect(first.names).toEqual(TOOLS)
    expect(second.result).toEqual(first.result)
  })

  it.each<[readonly Scope[], readonly string[]]>([
    [['content:read'], ['check_change', 'describe_site', 'get_change', 'read_site', 'search']],
    [['menus:manage'], ['apply_change']],
    [['changesets:write'], ['apply_change', 'open_change']],
    [['entries:write'], ['apply_change', 'commit_change']],
    [['media:write'], ['upload_asset']],
  ])(
    'are listed to a personal token of %j as one of their operations allows',
    async (scopes, names) => {
      expect((await listed(tokenPrincipal(scopes))).names).toEqual(names)
    },
  )

  it('send a large file nowhere but upload_asset, field descriptions included', () => {
    const text = JSON.stringify(editorialTools())

    expect(['request_upload', 'complete_upload'].filter((name) => text.includes(name))).toEqual([])
    expect(text).toContain(
      'PUT /v1/assets streams the request body, and POST /v1/uploads starts one in parts of 50 MiB',
    )
  })

  it('weigh, as a model is given them, under 20,000 bytes, each under its ceiling, and under an eighth of every operation', () => {
    const definition = (tool: { name: string; description?: string; inputSchema: unknown }) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
    const compact = editorialTools().map(definition)
    const full = bytes(createToolTable().map(listedTool).map(definition))

    const whole = bytes(editorialTools())

    expect(whole).toBeLessThan(65_536)
    expect(whole / bytes(createToolTable().map(listedTool))).toBeLessThan(0.15)
    expect(bytes(compact)).toBeLessThan(20_000)
    expect(bytes(compact) / full).toBeLessThan(0.125)
    expect(
      Object.fromEntries(
        compact.flatMap((tool) =>
          bytes(tool) > (CEILINGS[tool.name] ?? 0) ? [[tool.name, bytes(tool)]] : [],
        ),
      ),
    ).toEqual({})
  })

  it('are listed whole to an app whatever its scopes, for any client to keep, and to a token for itself', async () => {
    const app = await listed(oauthPrincipal(['content:read']))
    const token = await listed(tokenPrincipal(['content:read']))

    expect([app.names, app.result['cacheScope'], token.result['cacheScope']]).toEqual([
      TOOLS,
      'public',
      'private',
    ])
  })

  it('are listed to a token confined to the review of one ChangeSet only when it may run every operation of each', async () => {
    const confined = await listed(withGrant('changeset_review'))

    expect(confined.names).toEqual(['check_change', 'get_change'])
  })

  it('refuse apply_change to a token with no scope of its patches with 403 and the challenge', async () => {
    const { endpoint, seen } = endpointWith()

    const answer = await call(
      endpoint,
      editorial(tokenPrincipal(['content:read'])),
      'apply_change',
      {
        change: CHANGE,
        idempotencyKey: 'k',
        patches: [draft('refused')],
      },
    )

    expect(answer.status).toBe(403)
    expect(answer.headers.get('www-authenticate')).toContain(
      'scope="entries:write menus:manage changesets:write"',
    )
    expect(seen).toEqual([])
  })
})

describe('apply_change', () => {
  it('checks each patch with the scopes of its operation, and runs none it refuses', async () => {
    const { store } = receiptsStore()
    const { endpoint, seen } = endpointWith()

    const answer = await call(
      endpoint,
      editorial(tokenPrincipal(['content:read', 'menus:manage']), store),
      'apply_change',
      {
        change: CHANGE,
        idempotencyKey: 'scopes',
        stopOnError: false,
        patches: [draft('no-scope'), { kind: 'menu', ...INPUTS.set_menu, changeset: undefined }],
      },
    )

    expect(answer.output).toMatchObject({
      outcome: 'partial',
      results: [
        { index: 0, kind: 'create', outcome: 'error', error: { code: 'insufficient_scope' } },
        { index: 1, kind: 'menu', outcome: 'recorded', isError: false },
      ],
    })
    expect(seen.map(({ tool }) => tool)).toEqual(['get_changeset', 'set_menu', 'get_changeset'])
  })

  it('writes each patch in the ChangeSet it names, under a key of the batch', async () => {
    const { store } = receiptsStore()
    const { endpoint, seen } = endpointWith()

    const answer = await call(endpoint, editorial(tokenPrincipal(), store), 'apply_change', {
      change: CHANGE,
      idempotencyKey: 'handle',
      patches: [draft('in-change'), { kind: 'rebase' }],
    })
    const receipt = { id: String(Reflect.get(Object(answer.output?.['receipt']), 'id')) }

    expect(seen.filter(({ tool }) => tool !== 'get_changeset').map(({ input }) => input)).toEqual([
      expect.objectContaining({ changeset: CHANGE, idempotencyKey: `${receipt.id}/0` }),
      { id: CHANGE, idempotencyKey: `${receipt.id}/1` },
    ])
  })

  it('fails a patch whose operation answers for another ChangeSet', async () => {
    const { store } = receiptsStore()
    const { changeset } = CANNED.rebase_changeset.rebased
    const { endpoint } = endpointWith({
      rebase_changeset: async () => ({
        outcome: 'rebased',
        rebased: [],
        ...(changeset === undefined
          ? {}
          : { changeset: { ...changeset, id: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VZ' } }),
      }),
    })

    const answer = await call(endpoint, editorial(tokenPrincipal(), store), 'apply_change', {
      change: CHANGE,
      idempotencyKey: 'elsewhere',
      patches: [{ kind: 'rebase' }],
    })

    expect(answer.isError).toBe(true)
    expect(answer.output).toBeUndefined()
  })

  it.each([
    ['a create', { ...draft('elsewhere'), changeset: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VZ' }],
    ['a rebase', { kind: 'rebase', id: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VZ' }],
    ['a draft', { kind: 'draft', ...INPUTS.update_draft, idempotencyKey: 'mine' }],
  ])('refuses %s naming its own ChangeSet or key, running nothing', async (_name, patch) => {
    const { endpoint, seen } = endpointWith()

    const answer = await call(endpoint, editorial(tokenPrincipal()), 'apply_change', {
      change: CHANGE,
      idempotencyKey: 'smuggled',
      patches: [patch],
    })

    expect(answer.isError).toBe(true)
    expect(seen).toEqual([])
  })

  it('answers not_found for a ChangeSet it cannot read, keeping no batch and running no patch', async () => {
    const { rows, store } = receiptsStore()
    const { endpoint, seen } = endpointWith({}, { outcomes: { get_changeset: 'not_found' } })

    const answer = await call(endpoint, editorial(tokenPrincipal(), store), 'apply_change', {
      change: CHANGE,
      idempotencyKey: 'foreign',
      patches: [draft('foreign')],
    })

    expect([answer.isError, answer.output]).toEqual([true, { outcome: 'not_found', results: [] }])
    expect([rows, seen.map(({ tool }) => tool)]).toEqual([[], ['get_changeset']])
  })
})

function failingOnce(): Overrides {
  let failed = false
  return {
    update_fields: async () => {
      if (failed) return CANNED.update_fields.saved
      failed = true
      return CANNED.update_fields.not_found
    },
  }
}

describe('a batch under one idempotencyKey', () => {
  const patches = [draft('first'), { kind: 'fields', ...INPUTS.update_fields }, draft('third')]

  it('stops at a patch that fails, then runs only what did not go through when repeated', async () => {
    const { rows, store } = receiptsStore()
    const { endpoint, seen } = endpointWith(failingOnce())
    const at = editorial(tokenPrincipal(), store)
    const batch = { change: CHANGE, idempotencyKey: 'resume', patches }

    const first = await call(endpoint, at, 'apply_change', batch)
    const second = await call(endpoint, at, 'apply_change', batch)

    expect(first.output).toMatchObject({
      outcome: 'partial',
      receipt: { key: 'resume', replayed: false },
      results: [
        { outcome: 'saved', receipt: { replayed: false } },
        { outcome: 'not_found', isError: true },
        { outcome: 'skipped', reason: 'stop' },
      ],
    })
    expect(second.output).toMatchObject({
      outcome: 'applied',
      receipt: { key: 'resume', replayed: true },
      results: [
        { outcome: 'saved', receipt: { replayed: true } },
        { outcome: 'saved', receipt: { replayed: false } },
        { outcome: 'saved', receipt: { replayed: false } },
      ],
    })
    expect(seen.filter(({ tool }) => tool !== 'get_changeset').map(({ tool }) => tool)).toEqual([
      'create_draft',
      'update_fields',
      'update_fields',
      'create_draft',
    ])
    expect(rows.filter((row) => row.name === 'apply_change')).toHaveLength(1)
  })

  it.each([
    ['fewer patches', { patches: patches.slice(0, 1) }],
    ['other patches', { patches: [draft('other'), ...patches.slice(1)] }],
    ['another stopOnError', { stopOnError: false }],
  ])('answers conflict to %s under the key', async (_name, changed) => {
    const { store } = receiptsStore()
    const { endpoint } = endpointWith()
    const at = editorial(tokenPrincipal(), store)
    const batch = { change: CHANGE, idempotencyKey: 'held', patches }
    await call(endpoint, at, 'apply_change', batch)

    const again = await call(endpoint, at, 'apply_change', { ...batch, ...changed })

    expect([again.isError, again.text]).toEqual([
      true,
      [expect.objectContaining({ text: expect.stringContaining('"code":"conflict"') })],
    ])
  })

  it.each([
    ['another token', tokenPrincipal(), { tokenId: 'tok_01JAB3XQ8ZK4M6N2P5R7S9T0VC' }],
    ['another grant', withGrant('delegation'), { agent: undefined }],
  ])(
    'answers conflict to %s under the key of a batch none of whose patches went through',
    async (_name, first, changed) => {
      const { store } = receiptsStore()
      const { endpoint, seen } = endpointWith({}, { outcomes: { create_draft: 'refused' } })
      const batch = {
        change: CHANGE,
        idempotencyKey: 'refused',
        stopOnError: false,
        patches: [draft('a')],
      }
      await call(endpoint, editorial(first, store), 'apply_change', batch)
      const other: Principal = first.kind === 'token' ? { ...first, ...changed } : first
      seen.length = 0

      const again = await call(endpoint, editorial(other, store), 'apply_change', batch)

      expect(again.text).toEqual([
        expect.objectContaining({ text: expect.stringContaining('another principal') }),
      ])
      expect(seen.map(({ tool }) => tool)).toEqual(['get_changeset'])
    },
  )

  it('answers conflict to another token under the key', async () => {
    const { store } = receiptsStore()
    const { endpoint } = endpointWith()
    const batch = { change: CHANGE, idempotencyKey: 'theirs', patches }
    await call(endpoint, editorial(tokenPrincipal(), store), 'apply_change', batch)
    const mine = tokenPrincipal()
    const other: Principal =
      mine.kind === 'token' ? { ...mine, tokenId: 'tok_01JAB3XQ8ZK4M6N2P5R7S9T0VC' } : mine

    const again = await call(endpoint, editorial(other, store), 'apply_change', batch)

    expect(again.text).toEqual([
      expect.objectContaining({ text: expect.stringContaining('another principal') }),
    ])
  })

  it('waits for an upload past the limit of the others, up to that of the open web', async () => {
    const { store } = receiptsStore()
    const { endpoint } = endpointWith(
      {
        upload_asset: async () => {
          await new Promise((resolve) => setTimeout(resolve, 60))
          return CANNED.upload_asset.created
        },
      },
      { timeoutMs: 15, openWorldTimeoutMs: 2000 },
    )

    const answer = await call(
      endpoint,
      editorial(tokenPrincipal(), store),
      'upload_asset',
      INPUTS.upload_asset,
    )

    expect(answer.output).toMatchObject({ outcome: 'created' })
  })

  it('starts no patch once its time is out, finishes the one it started, and resumes', async () => {
    const { store } = receiptsStore()
    let slow = true
    const { endpoint, seen } = endpointWith(
      {
        create_draft: async () => {
          if (slow) await new Promise((resolve) => setTimeout(resolve, 600))
          slow = false
          return CANNED.create_draft.saved
        },
      },
      { timeoutMs: 400 },
    )
    const at = editorial(tokenPrincipal(), store)
    const batch = {
      change: CHANGE,
      idempotencyKey: 'slow',
      patches: [draft('slow'), draft('later')],
    }

    const first = await call(endpoint, at, 'apply_change', batch)
    const second = await call(endpoint, at, 'apply_change', batch)

    expect(first.output).toMatchObject({
      outcome: 'partial',
      results: [
        { outcome: 'saved', receipt: { replayed: false } },
        { outcome: 'skipped', reason: 'time' },
      ],
    })
    expect(second.output).toMatchObject({
      outcome: 'applied',
      results: [
        { receipt: { replayed: true } },
        { outcome: 'saved', receipt: { replayed: false } },
      ],
    })
    expect(seen.filter(({ tool }) => tool === 'create_draft')).toHaveLength(2)
  })

  it('answers a patch another call still runs as in_flight, and one whose call died after its write as committed', async () => {
    const { rows, store } = receiptsStore()
    const { endpoint, seen } = endpointWith({}, { outcomes: { create_draft: 'refused' } })
    const at = editorial(tokenPrincipal(), store)
    const batch = {
      change: CHANGE,
      idempotencyKey: 'running',
      stopOnError: false,
      patches: [draft('a'), draft('b'), draft('c')],
    }
    await call(endpoint, at, 'apply_change', batch)
    const [abandoned, running] = rows.filter((row) => row.name === 'create_draft')
    const ago = (ms: number) => new Date(CLOCK.now().getTime() - ms).toISOString()
    Object.assign(abandoned ?? {}, {
      state: 'running',
      outcome: null,
      result: null,
      updatedAt: ago(60_000),
    })
    Object.assign(running ?? {}, {
      state: 'running',
      outcome: null,
      result: null,
      updatedAt: ago(59_000),
    })
    seen.length = 0

    const answer = await call(endpoint, at, 'apply_change', batch)

    expect(answer.output).toMatchObject({
      outcome: 'partial',
      results: [
        { outcome: 'committed', isError: false, receipt: { id: abandoned?.id } },
        { outcome: 'in_flight', isError: true },
        { outcome: 'skipped', reason: 'in_flight' },
      ],
    })
    expect(seen.map(({ tool }) => tool)).toEqual(['get_changeset', 'get_changeset'])
  })
})

const OTHER_ENTRY = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VY'

function item(id: string, checks: { errors: number; warnings: number }, stale = false) {
  return {
    entry: { ...CANNED.create_draft.saved.entry, id },
    revision: 'rev_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
    born: true,
    changes: ['created'],
    movedFrom: null,
    stale,
    checks,
  }
}

function pages(answers: Record<string, Record<string, unknown>>): Overrides {
  return {
    get_changeset: async (input) => {
      const answer = answers[input.cursor ?? 'first']
      if (answer === undefined) throw new Error(`no page ${input.cursor}`)
      return getChangeset.output.parse(answer)
    },
  }
}

const open = { outcome: 'ok', changeset: CANNED.get_changeset.ok.changeset }

describe('check_change', () => {
  it('reads every page of the ChangeSet, and an error, a stale entry or a warning on the last counts', async () => {
    const { endpoint, seen } = endpointWith(
      pages({
        first: { ...open, items: [item(ENTRY_ID, { errors: 0, warnings: 0 })], nextCursor: 'two' },
        two: {
          ...open,
          items: [item(OTHER_ENTRY, { errors: 1, warnings: 2 }, true)],
          nextCursor: null,
        },
      }),
    )

    const answer = await call(endpoint, editorial(tokenPrincipal()), 'check_change', {
      change: CHANGE,
    })

    expect(answer.output).toEqual({
      outcome: 'ok',
      change: { id: CHANGE, status: 'open', generation: 0 },
      complete: true,
      ready: false,
      blocking: [
        { kind: 'errors', entry: OTHER_ENTRY, count: 1 },
        { kind: 'stale', entry: OTHER_ENTRY },
      ],
      warnings: [{ kind: 'warnings', entry: OTHER_ENTRY, count: 2 }],
      entries: 2,
    })
    expect(seen.map(({ input }) => input)).toEqual([
      { id: CHANGE, limit: 100, conflicts: false },
      { id: CHANGE, limit: 100, cursor: 'two', conflicts: false },
    ])
  })

  it('is ready when nothing blocks', async () => {
    const { endpoint } = endpointWith(
      pages({
        first: { ...open, items: [item(ENTRY_ID, { errors: 0, warnings: 0 })], nextCursor: null },
      }),
    )

    const answer = await call(endpoint, editorial(tokenPrincipal()), 'check_change', {
      change: CHANGE,
    })

    expect(answer.output).toMatchObject({ complete: true, ready: true, blocking: [] })
  })

  it.each([
    [
      'has more pages than it reads',
      Object.fromEntries(
        ['first', ...Array.from({ length: 10 }, (_, page) => `p${page}`)].map((cursor, page) => [
          cursor,
          { ...open, items: [], nextCursor: `p${page}` },
        ]),
      ),
      10,
    ],
    [
      'changes while it is read',
      {
        first: { ...open, items: [], nextCursor: 'two' },
        two: { outcome: 'conflict' },
      },
      2,
    ],
  ])('is never ready when the ChangeSet %s', async (_name, answers, reads) => {
    const { endpoint, seen } = endpointWith(pages(answers))

    const answer = await call(endpoint, editorial(tokenPrincipal()), 'check_change', {
      change: CHANGE,
    })

    expect(answer.output).toMatchObject({
      complete: false,
      ready: false,
      blocking: [{ kind: 'incomplete' }],
    })
    expect(seen).toHaveLength(reads)
  })
})

describe('commit_change', () => {
  it('asks request_review for the ChangeSet, and nothing else', async () => {
    const { store } = receiptsStore()
    const { endpoint, seen } = endpointWith()

    const answer = await call(endpoint, editorial(tokenPrincipal(), store), 'commit_change', {
      change: CHANGE,
    })

    expect(seen.map(({ tool, input }) => [tool, input])).toEqual([
      ['request_review', { changeset: CHANGE, acknowledgeWarnings: [], group: [], unpublish: [] }],
    ])
    expect(answer.output).toMatchObject({ outcome: 'pending_review', isError: false })
  })
})

describe('read_site', () => {
  it('runs each read with its operation, and says which failed', async () => {
    const { endpoint, seen } = endpointWith({}, { outcomes: { get_menu: 'not_found' } })

    const answer = await call(endpoint, editorial(tokenPrincipal()), 'read_site', {
      reads: [
        { kind: 'entry', ...INPUTS.get_entry },
        { kind: 'menu', name: 'main' },
      ],
    })

    expect(seen.map(({ tool }) => tool)).toEqual(['get_entry', 'get_menu'])
    expect([answer.isError, answer.output]).toMatchObject([
      false,
      {
        outcome: 'partial',
        results: [
          { kind: 'entry', outcome: 'ok', isError: false, result: { outcome: 'ok' } },
          { kind: 'menu', outcome: 'not_found', isError: true },
        ],
      },
    ])
  })
})

describe('the input an editorial tool lists', () => {
  it('keeps the description of a tool, of its fields and of each kind, and drops those inside a kind', () => {
    const listed = lean({
      description: 'A batch.',
      properties: {
        patches: {
          description: 'The patches.',
          items: {
            anyOf: [
              {
                description: 'Update fields: update_fields in the ChangeSet.',
                properties: {
                  id: { description: 'The id of an entry.', type: 'string' },
                  description: { description: 'A field named description.', type: 'string' },
                  fields: {
                    additionalProperties: { description: 'One field.', type: 'object' },
                  },
                },
              },
              { description: 'Nothing.', type: 'null' },
            ],
          },
        },
      },
    })

    expect(listed).toEqual({
      description: 'A batch.',
      properties: {
        patches: {
          description: 'The patches.',
          items: {
            anyOf: [
              {
                description: 'Update fields: update_fields in the ChangeSet.',
                properties: {
                  id: { type: 'string' },
                  description: { type: 'string' },
                  fields: { additionalProperties: { type: 'object' } },
                },
              },
              { description: 'Nothing.', type: 'null' },
            ],
          },
        },
      },
    })
  })

  it('drops what only validates, keeps the names of fields, what says a shape and a strict object, and names the prefix of an id it drops', () => {
    const listed = lean({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
      propertyNames: { pattern: '^[a-z]+$' },
      properties: {
        pattern: { type: 'string', minLength: 1, maxLength: 120, pattern: '^[a-z]+$' },
        default: { type: 'boolean', default: true },
        entry: { type: 'string', pattern: '^ent_[0-9A-HJKMNP-TV-Z]{26}$' },
        change: {
          type: 'string',
          pattern: '^chs_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'The ChangeSet.',
        },
        at: { type: 'string', format: 'date-time', pattern: '^\\d{4}-.*$' },
        limit: { type: 'integer', minimum: 1, maximum: 100, exclusiveMaximum: 101 },
        tags: { type: 'array', minItems: 1, maxItems: 25, items: { const: { default: 1 } } },
        frontmatter: { type: 'object', additionalProperties: { type: 'string', maxLength: 9 } },
        both: { allOf: [{ type: 'string', minLength: 1 }] },
        tree: { $ref: '#/$defs/pattern' },
        kind: { type: 'string', const: 'menu' },
        after: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
        link: { anyOf: [{ type: 'object', additionalProperties: false }, { type: 'null' }] },
      },
      $defs: { pattern: { type: 'string', maxLength: 3 } },
      required: ['pattern'],
    })

    expect(listed).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        pattern: { type: 'string' },
        default: { type: 'boolean' },
        entry: { type: 'string', description: 'ent_…' },
        change: { type: 'string', description: 'The ChangeSet.' },
        at: { type: 'string', format: 'date-time' },
        limit: { type: 'integer' },
        tags: { type: 'array', items: { const: { default: 1 } } },
        frontmatter: { type: 'object', additionalProperties: { type: 'string' } },
        both: { allOf: [{ type: 'string' }] },
        tree: { $ref: '#/$defs/pattern' },
        kind: { const: 'menu' },
        after: { type: ['string', 'null'] },
        link: { anyOf: [{ type: 'object', additionalProperties: false }, { type: 'null' }] },
      },
      $defs: { pattern: { type: 'string' } },
      required: ['pattern'],
    })
  })

  it('keeps every strict object of an input strict, so what the listing accepts there validation accepts', () => {
    const strict = (schema: unknown, at = ''): string[] => {
      if (typeof schema !== 'object' || schema === null) return []
      return [
        ...(!Array.isArray(schema) && field(schema, 'additionalProperties') === false ? [at] : []),
        ...Object.entries(schema).flatMap(([key, child]) => strict(child, `${at}/${key}`)),
      ]
    }
    const listings = new Map(editorialTools().map((tool) => [tool.name, tool.inputSchema]))
    const inputs = compactTools().map(
      (tool) => [tool.name, z.toJSONSchema(tool.input, { io: 'input' })] as const,
    )

    expect(inputs.map(([name]) => [name, strict(listings.get(name))])).toEqual(
      inputs.map(([name, input]) => [name, strict(input)]),
    )
    expect(inputs.flatMap(([, input]) => strict(input)).length).toBeGreaterThan(40)
  })

  it('refuses in its listing the link a menu reads back with its collection, as the server refuses it', () => {
    const apply = compactTools().find((tool) => tool.name === 'apply_change')
    const listing = new Validator(
      Object(editorialTools().find((tool) => tool.name === 'apply_change')?.inputSchema),
      '2020-12',
      false,
    )
    const input = (link: Record<string, string>) => ({
      change: 'chs_01HZZZZZZZZZZZZZZZZZZZZZZZ',
      idempotencyKey: 'key',
      patches: [
        {
          kind: 'menu',
          name: 'main',
          revision: 1,
          items: [{ depth: 0, label: { en: 'A' }, link }],
        },
      ],
    })
    const read = input({ entry: 'ent_01HZZZZZZZZZZZZZZZZZZZZZZZ', collection: 'blog' })
    const written = input({ entry: 'ent_01HZZZZZZZZZZZZZZZZZZZZZZZ' })

    expect([
      listing.validate(read).valid,
      apply?.input.safeParse(read).success,
      listing.validate(written).valid,
      apply?.input.safeParse(written).success,
    ]).toEqual([false, false, true, true])
  })

  it('names the prefix of every id the listing drops the pattern of, the hexadecimal ids of assets and the described item of get_change too', () => {
    const read = editorialTools().find((tool) => tool.name === 'read_site')
    const kinds = field(read?.inputSchema, 'properties', 'reads', 'items', 'oneOf')
    const asset = (Array.isArray(kinds) ? kinds : []).find(
      (kind) => field(kind, 'properties', 'kind', 'const') === 'asset',
    )

    const get = editorialTools().find((tool) => tool.name === 'get_change')

    expect([
      field(asset, 'properties', 'id'),
      field(get?.inputSchema, 'properties', 'item', 'description'),
    ]).toEqual([
      { type: 'string', description: 'ast_…' },
      'Only this entry (ent_…), whole: its published and proposed Markdown, the diff and the verdict.',
    ])
  })

  it('lists apply_change without the descriptions of the fields of its patches', () => {
    const apply = editorialTools().find((tool) => tool.name === 'apply_change')
    const text = JSON.stringify(apply?.inputSchema)

    expect(text).toContain('Update fields: update_fields in the ChangeSet.')
    expect(text).not.toContain('The id of an entry (ent_…), as the other operations return it.')
  })

  it.each([
    ['an idempotencyKey over 120 characters', { idempotencyKey: 'k'.repeat(121) }],
    ['26 patches', { patches: Array.from({ length: 26 }, (_, index) => draft(`p-${index}`)) }],
    ['no patch', { patches: [] }],
    ['a change that is no ChangeSet id', { change: 'chs_lowercase' }],
    ['a slug the pattern refuses', { patches: [draft('Not A Slug')] }],
    ['a field no patch has', { patches: [{ ...draft('extra'), extra: true }] }],
  ])('refuses %s, a limit it no longer lists, and runs nothing', async (_name, broken) => {
    const { endpoint, seen } = endpointWith()

    const answer = await call(endpoint, editorial(tokenPrincipal()), 'apply_change', {
      change: CHANGE,
      idempotencyKey: 'limits',
      patches: [draft('within')],
      ...broken,
    })

    expect([answer.isError, answer.output, seen]).toEqual([true, undefined, []])
    expect(JSON.stringify(answer.text)).toContain('Input validation error')
  })
})
