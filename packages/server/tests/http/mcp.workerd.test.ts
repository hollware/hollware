import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'

import manifest from '../../package.json' with { type: 'json' }
import { siteDb } from '../../src/site/content.ts'
import { seedToken } from '../auth/support.ts'
import { newRevision } from '../db/support.ts'
import { callRaw, CANNED, connect, ENTRY_ID, INPUTS, rpc, textOf } from '../mcp/support.ts'
import { boot, captureLogs, restoreLogs, onlyCall, SITE_KEY } from './support.ts'

const REQUEST_ID = '9d2c1b7e-6a4f-4e0b-8c35-1f7a2b6d4e90'
const LATER = '2026-11-11T12:00:00.000Z'

const TOOLS = [
  'abandon_changeset',
  'activate_changeset',
  'approve_review',
  'cancel_operation',
  'comment_review',
  'compare_content_versions',
  'compare_translation',
  'complete_upload',
  'connect_analytics',
  'content_stats',
  'create_changeset',
  'create_content_version',
  'create_draft',
  'create_site',
  'delete_block_type',
  'delete_content_version',
  'delete_entry',
  'delete_menu',
  'delete_recipe',
  'delete_section',
  'delete_site',
  'describe_site',
  'disconnect_analytics',
  'enable_content_versions',
  'get_analytics',
  'get_asset',
  'get_block_type',
  'get_changeset',
  'get_entry',
  'get_menu',
  'get_operation',
  'get_recipe',
  'get_release',
  'get_review',
  'get_revision',
  'get_structure',
  'get_translations',
  'insert_section',
  'list_asset_usages',
  'list_assets',
  'list_backups',
  'list_changesets',
  'list_entries',
  'list_evidence',
  'list_grants',
  'list_operations',
  'list_redirects',
  'list_releases',
  'list_reviews',
  'list_revisions',
  'make_webhook_secret',
  'migrate_blocks',
  'move_entry',
  'move_section',
  'port_change',
  'preview_changeset',
  'preview_entry',
  'publish',
  'rebase_changeset',
  'record_evidence',
  'reject_review',
  'request_changes',
  'request_review',
  'request_upload',
  'resolve_item',
  'restore_content_version',
  'restore_entry',
  'restore_revision',
  'restore_site',
  'revoke_grant',
  'rollback_release',
  'schedule_unpublish',
  'search',
  'set_block_type',
  'set_collection',
  'set_content_version_alias',
  'set_layout',
  'set_menu',
  'set_recipe',
  'unpublish',
  'update_asset',
  'update_content_version',
  'update_draft',
  'update_fields',
  'update_section',
  'update_site',
  'upload_asset',
  'validate',
]

afterEach(() => {
  vi.restoreAllMocks()
  restoreLogs()
})

describe('an SDK client through the Worker', () => {
  it.each(['2026', '2025'] as const)(
    'lists the tools and calls one, in the %s era, and the server says who it is',
    async (era) => {
      const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
      const worker = boot()
      const { client } = await connect(worker.endpoint(seeded.token), { era })

      const { tools } = await client.listTools()
      const described = await client.callTool({ name: 'describe_site', arguments: {} })

      expect(tools.map((tool) => tool.name)).toEqual(TOOLS)
      expect(described.structuredContent).toEqual(CANNED.describe_site.ok)
      expect(client.getServerVersion()).toEqual({
        name: 'hollware',
        title: 'Hollware',
        version: manifest.version,
      })
      await client.close()
      await worker.settle()
    },
  )
})

describe('what the handler gets from the gateway', () => {
  it('is the principal of the token, the site of the config, the head, and the clock and id of the request', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    const answer = await callRaw(
      worker.endpoint(seeded.token),
      'modern',
      'get_entry',
      INPUTS.get_entry,
    )
    await worker.settle()

    expect(answer.status).toBe(200)
    expect(answer.result.structuredContent).toEqual(CANNED.get_entry.ok)
    const { tool, input, context } = onlyCall(worker.seen)
    expect(tool).toBe('get_entry')
    expect(input).toEqual({
      collection: 'blog',
      locale: 'en',
      slug: 'hello-world',
      formats: ['markdown'],
      published: false,
      related: false,
      references: false,
      outline: false,
      layout: false,
    })
    expect(context.principal).toEqual({
      kind: 'token',
      userId: seeded.userId,
      tokenId: seeded.tokenId,
      site: 'gateway-tests',
      scopes: [
        'content:read',
        'content:write',
        'content:publish',
        'schema:admin',
        'site:owner',
        'review:read',
        'review:comment',
        'entries:write',
        'changesets:write',
        'menus:manage',
        'layouts:manage',
        'media:write',
        'versions:manage',
        'analytics:manage',
        'webhooks:manage',
      ],
    })
    expect(context.view).toBe('head')
    expect(context.requestId).toBe(REQUEST_ID)
    expect(context.client).toEqual({ name: 'raw-client', version: '0.0.0' })
    expect(context.clock).toBe(worker.clock)
    expect(context.site.key).toBe('gateway-tests')
    expect(context.site.locales).toEqual(['en', 'es'])
    expect(context.site.defaultLocale).toBe('en')
    expect(context.site.styleGuide).toBe('Plain words, short sentences.')
    expect([...context.site.collections.keys()]).toEqual(['blog'])
  })

  it('reads the primary database, never a replica session, so an agent reads what it just wrote', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot({
      overrides: {
        get_entry: async (_input, context) => {
          await context.store.findEntryById(context.site.key, ENTRY_ID, context.view)
          return CANNED.get_entry.not_found
        },
      },
    })

    await callRaw(worker.endpoint(seeded.token), 'modern', 'get_entry', INPUTS.get_entry)
    await worker.settle()

    expect(worker.sessions).toEqual([])
    expect(worker.queries.length).toBeGreaterThan(0)
    expect(worker.queries.every((query) => query.via === 'primary')).toBe(true)
  })

  it('gives the store the clock of the Worker, so that what an agent writes is stamped with it', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const slug = `clock-${crypto.randomUUID()}`
    const worker = boot({
      overrides: {
        create_draft: async (input, context) => {
          if (context.principal.kind !== 'token') throw new Error('a token was expected')
          const { userId, tokenId } = context.principal
          await context.store.createEntry(context.site.key, {
            collection: input.collection,
            locale: input.locale,
            slug: input.slug,
            translationGroup: null,
            revision: newRevision({ kind: 'token', userId, tokenId, meta: null }),
          })
          return CANNED.create_draft.saved
        },
      },
    })

    const answer = await callRaw(worker.endpoint(seeded.token), 'modern', 'create_draft', {
      ...INPUTS.create_draft,
      slug,
    })
    await worker.settle()

    expect(answer.status).toBe(200)
    const row = await siteDb(env, SITE_KEY)
      .prepare('SELECT created_at, updated_at FROM entries WHERE site_id = ?1 AND slug = ?2')
      .bind(SITE_KEY, slug)
      .first()
    expect(row).toEqual({
      created_at: '2026-10-13T12:00:00.000Z',
      updated_at: '2026-10-13T12:00:00.000Z',
    })
  })

  it('is logged as one JSON line per call, with the id of the request', async () => {
    const logs = captureLogs()
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    await callRaw(worker.endpoint(seeded.token), 'modern', 'describe_site', {})
    await worker.settle()

    expect(logs.entries()).toEqual([
      {
        kind: 'call',
        requestId: REQUEST_ID,
        tool: 'describe_site',
        outcome: 'ok',
        errorCode: null,
        isError: false,
        durationMs: expect.any(Number),
        detail: null,
      },
    ])
    expect(logs.lines().every((line) => line.startsWith('{') && !line.includes('\n'))).toBe(true)
  })
})

describe('a token without the scope of the tool', () => {
  it('is refused with 403 and the endpoint challenge, and the handler never runs', async () => {
    const logs = captureLogs()
    const seeded = await seedToken(env.DB, SITE_KEY, {
      scopes: ['content:read'],
      expiresAt: LATER,
    })
    const worker = boot()
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(REQUEST_ID)

    const answer = await callRaw(
      worker.endpoint(seeded.token),
      'modern',
      'create_draft',
      INPUTS.create_draft,
    )
    await worker.settle()

    expect(answer.status).toBe(403)
    expect(answer.headers.get('www-authenticate')).toBe(
      'Bearer error="insufficient_scope", error_description="create_draft requires: entries:write", scope="entries:write", resource_metadata="https://hollware.test/.well-known/oauth-protected-resource/mcp"',
    )
    expect(answer.message).toEqual({
      error: 'insufficient_scope',
      error_description: 'create_draft requires: entries:write',
    })
    expect(worker.seen).toEqual([])
    expect(logs.entries()).toEqual([
      {
        kind: 'call',
        requestId: REQUEST_ID,
        tool: 'create_draft',
        outcome: null,
        errorCode: 'insufficient_scope',
        isError: true,
        durationMs: 0,
        detail: null,
      },
    ])
  })

  it('still reads: the scopes of the token are the ones it carries', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, {
      scopes: ['content:read'],
      expiresAt: LATER,
    })
    const worker = boot()

    const answer = await callRaw(
      worker.endpoint(seeded.token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )
    await worker.settle()

    expect(answer.status).toBe(200)
    expect(answer.result.structuredContent).toEqual(CANNED.list_entries.ok)
    expect(onlyCall(worker.seen).context.principal).toMatchObject({
      scopes: ['content:read', 'review:read'],
    })
  })
})

describe('a token of one primitive, and one made before the fine scopes', () => {
  it('sets a menu with content:write alone, which implies menus:manage', async () => {
    captureLogs()
    const seeded = await seedToken(env.DB, SITE_KEY, {
      scopes: ['content:write'],
      expiresAt: LATER,
    })
    const worker = boot()

    const answer = await callRaw(
      worker.endpoint(seeded.token),
      'modern',
      'set_menu',
      INPUTS.set_menu,
    )
    await worker.settle()

    expect(answer.status).toBe(200)
    expect(answer.result.structuredContent).toMatchObject(CANNED.set_menu.recorded)
  })

  it('sets a menu with menus:manage alone, and is refused create_draft with the challenge of entries:write', async () => {
    captureLogs()
    const seeded = await seedToken(env.DB, SITE_KEY, {
      scopes: ['menus:manage'],
      expiresAt: LATER,
    })
    const worker = boot()

    const menu = await callRaw(worker.endpoint(seeded.token), 'modern', 'set_menu', INPUTS.set_menu)
    const draft = await callRaw(
      worker.endpoint(seeded.token),
      'modern',
      'create_draft',
      INPUTS.create_draft,
    )
    await worker.settle()

    expect(menu.status).toBe(200)
    expect(draft.status).toBe(403)
    expect(draft.message).toEqual({
      error: 'insufficient_scope',
      error_description: 'create_draft requires: entries:write',
    })
    expect(worker.seen.map((call) => call.tool)).toEqual(['set_menu'])
    expect(worker.seen[0]?.context.principal).toMatchObject({ scopes: ['menus:manage'] })
  })
})

describe('the request that reaches the endpoint', () => {
  it.each(['GET', 'DELETE', 'PUT', 'PATCH'])(
    'is served for %s too: /mcp has every method, and the endpoint decides',
    async (method) => {
      const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
      const worker = boot()

      const response = await worker.send('/mcp', { method, token: seeded.token })
      await worker.settle()

      expect(response.status).toBe(405)
      expect(await response.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed.' },
        id: null,
      })
    },
  )

  it('keeps its Mcp-Method header as the client wrote it, so that a header that disagrees with the body is refused', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const answer = await rpc(
      worker.endpoint(seeded.token),
      'modern',
      'tools/call',
      { name: 'describe_site', arguments: {} },
      { headers: { 'mcp-method': 'tools/list' } },
    )
    await worker.settle()

    expect(answer.status).toBe(400)
    expect(answer.message).toMatchObject({ error: { code: -32020 } })
    expect(worker.seen).toEqual([])
  })

  it('keeps its Mcp-Name header as the client wrote it', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const answer = await rpc(
      worker.endpoint(seeded.token),
      'modern',
      'tools/call',
      { name: 'describe_site', arguments: {} },
      { headers: { 'mcp-name': 'get_entry' } },
    )
    await worker.settle()

    expect(answer.status).toBe(400)
    expect(answer.message).toMatchObject({ error: { code: -32020 } })
    expect(worker.seen).toEqual([])
  })

  it.each(['modern', 'legacy'] as const)(
    'carries the run, parent and person of _meta to the operation, %s',
    async (era) => {
      const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
      const worker = boot()

      const answer = await callRaw(
        worker.endpoint(seeded.token),
        era,
        'get_entry',
        INPUTS.get_entry,
        {
          meta: {
            'com.hollware/run': 'nightly',
            'com.hollware/parent': 'opn_01M9PRVZEPNMS2XMNAQMBC5N60',
            'com.hollware/onBehalfOf': seeded.userId,
          },
        },
      )
      await worker.settle()

      expect(answer.result.isError).toBe(false)
      expect(onlyCall(worker.seen).context.run).toEqual({
        run: 'nightly',
        parent: 'opn_01M9PRVZEPNMS2XMNAQMBC5N60',
        onBehalfOf: seeded.userId,
      })
    },
  )

  it('answers a run of _meta that is not valid as invalid_input, and runs nothing', async () => {
    const seeded = await seedToken(env.DB, SITE_KEY, { expiresAt: LATER })
    const worker = boot()

    const answer = await callRaw(
      worker.endpoint(seeded.token),
      'modern',
      'get_entry',
      INPUTS.get_entry,
      { meta: { 'com.hollware/run': 'two words' } },
    )
    await worker.settle()

    expect(answer.result.isError).toBe(true)
    expect(textOf(answer.result)).toMatchObject({
      code: 'invalid_input',
      message: expect.stringMatching(/^The run declared in _meta is not valid: run: /),
    })
    expect(worker.seen).toEqual([])
  })
})
