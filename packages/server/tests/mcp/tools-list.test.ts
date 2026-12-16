import { createDraft, OPERATIONS, publish } from '@hollware/core'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import * as z from 'zod'

import { createToolTable, memoizeJsonSchema } from '../../src/mcp/tools.ts'
import {
  ALL_SCOPES,
  callRaw,
  connect,
  endpointWith,
  ENTRY_ID,
  INPUTS,
  makeCall,
  oauthPrincipal,
  rpc,
  tokenPrincipal,
} from './support.ts'

const WRITER_TOOLS = [
  'abandon_changeset',
  'cancel_operation',
  'comment_review',
  'compare_content_versions',
  'compare_translation',
  'complete_upload',
  'content_stats',
  'create_changeset',
  'create_draft',
  'delete_block_type',
  'delete_entry',
  'delete_menu',
  'delete_recipe',
  'delete_section',
  'describe_site',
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
  'list_changesets',
  'list_entries',
  'list_evidence',
  'list_grants',
  'list_operations',
  'list_redirects',
  'list_releases',
  'list_reviews',
  'list_revisions',
  'migrate_blocks',
  'move_entry',
  'move_section',
  'port_change',
  'preview_changeset',
  'preview_entry',
  'publish',
  'rebase_changeset',
  'record_evidence',
  'request_review',
  'request_upload',
  'resolve_item',
  'restore_entry',
  'restore_revision',
  'revoke_grant',
  'search',
  'set_block_type',
  'set_layout',
  'set_menu',
  'set_recipe',
  'update_asset',
  'update_draft',
  'update_fields',
  'update_section',
  'upload_asset',
  'validate',
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function toolsOf(raw: { result: Record<string, unknown> }): readonly Record<string, unknown>[] {
  const tools: unknown = raw.result.tools
  if (!Array.isArray(tools)) throw new Error('tools/list answered no list of tools')
  return tools.filter(isRecord)
}

const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const CHANGE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}
const DESTROY = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
}

const READ_ELSEWHERE = { ...READ, openWorldHint: true }
const CHANGE_ELSEWHERE = { ...CHANGE, openWorldHint: true }

const TOOLS = [
  { name: 'abandon_changeset', title: 'Abandon a ChangeSet', annotations: CHANGE },
  { name: 'activate_changeset', title: 'Activate a ChangeSet', annotations: CHANGE },
  { name: 'approve_review', title: 'Approve a review', annotations: CHANGE },
  { name: 'cancel_operation', title: 'Cancel an operation', annotations: DESTROY },
  { name: 'comment_review', title: 'Comment on a review', annotations: CHANGE },
  {
    name: 'compare_content_versions',
    title: 'Compare two versions of the content',
    annotations: READ,
  },
  {
    name: 'compare_translation',
    title: 'Compare a translation with its source',
    annotations: READ,
  },
  { name: 'complete_upload', title: 'Complete the upload of a file', annotations: CHANGE },
  {
    name: 'connect_analytics',
    title: 'Connect the analytics of the site',
    annotations: CHANGE_ELSEWHERE,
  },
  { name: 'content_stats', title: 'Read what readers read', annotations: READ_ELSEWHERE },
  { name: 'create_changeset', title: 'Open a ChangeSet', annotations: CHANGE },
  {
    name: 'create_content_version',
    title: 'Add a version of the content of a collection',
    annotations: CHANGE,
  },
  { name: 'create_draft', title: 'Create a draft', annotations: CHANGE },
  { name: 'create_site', title: 'Create a site', annotations: CHANGE },
  { name: 'delete_block_type', title: 'Delete a block type', annotations: DESTROY },
  {
    name: 'delete_content_version',
    title: 'Delete a version of the content',
    annotations: DESTROY,
  },
  { name: 'delete_entry', title: 'Move an entry to the trash', annotations: DESTROY },
  { name: 'delete_menu', title: 'Delete a menu', annotations: DESTROY },
  { name: 'delete_recipe', title: 'Delete a recipe', annotations: DESTROY },
  { name: 'delete_section', title: 'Delete a section', annotations: CHANGE },
  { name: 'delete_site', title: 'Put a site in the trash', annotations: DESTROY },
  { name: 'describe_site', title: 'Describe the site', annotations: READ },
  {
    name: 'disconnect_analytics',
    title: 'Disconnect the analytics of the site',
    annotations: CHANGE,
  },
  {
    name: 'enable_content_versions',
    title: 'Give a collection versions of its content',
    annotations: CHANGE,
  },
  { name: 'get_analytics', title: 'Read the analytics connection', annotations: READ },
  { name: 'get_asset', title: 'Get an image', annotations: READ },
  { name: 'get_block_type', title: 'Get a block type', annotations: READ },
  { name: 'get_changeset', title: 'Read a ChangeSet', annotations: READ },
  { name: 'get_entry', title: 'Get an entry', annotations: READ },
  { name: 'get_menu', title: 'Get a menu', annotations: READ },
  { name: 'get_operation', title: 'Read an operation', annotations: READ },
  { name: 'get_recipe', title: 'Get a recipe', annotations: READ },
  { name: 'get_release', title: 'Read a release', annotations: READ },
  { name: 'get_review', title: 'Read a review', annotations: READ },
  { name: 'get_revision', title: 'Get a revision of an entry', annotations: READ },
  { name: 'get_structure', title: 'Get the structure of the site', annotations: READ },
  { name: 'get_translations', title: 'Get the translations of an entry', annotations: READ },
  { name: 'insert_section', title: 'Insert a section', annotations: CHANGE },
  { name: 'list_asset_usages', title: 'List where an image is used', annotations: READ },
  { name: 'list_assets', title: 'List the images, videos and PDFs of the site', annotations: READ },
  { name: 'list_backups', title: 'List the backups of the site', annotations: READ },
  { name: 'list_changesets', title: 'List the ChangeSets', annotations: READ },
  { name: 'list_entries', title: 'List entries', annotations: READ },
  { name: 'list_evidence', title: 'List the evidence of a ChangeSet', annotations: READ },
  { name: 'list_grants', title: 'List the grants', annotations: READ },
  { name: 'list_operations', title: 'List the operations', annotations: READ },
  { name: 'list_redirects', title: 'List the redirects of the site', annotations: READ },
  { name: 'list_releases', title: 'List the releases', annotations: READ },
  { name: 'list_reviews', title: 'List the reviews', annotations: READ },
  { name: 'list_revisions', title: 'List the revisions of an entry', annotations: READ },
  { name: 'make_webhook_secret', title: 'Make the secret of a webhook', annotations: CHANGE },
  { name: 'migrate_blocks', title: 'Propose a block migration', annotations: CHANGE },
  { name: 'move_entry', title: 'Move an entry', annotations: CHANGE },
  { name: 'move_section', title: 'Move a section', annotations: CHANGE },
  { name: 'port_change', title: 'Port a change to other versions', annotations: CHANGE },
  { name: 'preview_changeset', title: 'Preview a ChangeSet', annotations: CHANGE },
  { name: 'preview_entry', title: 'Preview the draft of an entry', annotations: CHANGE },
  { name: 'publish', title: 'Publish an entry', annotations: CHANGE },
  { name: 'rebase_changeset', title: 'Rebase a ChangeSet', annotations: CHANGE },
  { name: 'record_evidence', title: 'Record evidence on a ChangeSet', annotations: CHANGE },
  { name: 'reject_review', title: 'Reject a review', annotations: CHANGE },
  { name: 'request_changes', title: 'Ask for changes', annotations: CHANGE },
  { name: 'request_review', title: 'Ask for a review', annotations: CHANGE },
  { name: 'request_upload', title: 'Ask for the URLs to upload a file to', annotations: CHANGE },
  { name: 'resolve_item', title: 'Resolve an entry of a ChangeSet', annotations: CHANGE },
  {
    name: 'restore_content_version',
    title: 'Restore a version of the content to a release',
    annotations: CHANGE,
  },
  { name: 'restore_entry', title: 'Bring an entry back from the trash', annotations: CHANGE },
  { name: 'restore_revision', title: 'Go back to a revision', annotations: CHANGE },
  { name: 'restore_site', title: 'Bring a site back from the trash', annotations: CHANGE },
  { name: 'revoke_grant', title: 'Revoke a grant', annotations: CHANGE },
  { name: 'rollback_release', title: 'Roll back to a release', annotations: CHANGE },
  { name: 'schedule_unpublish', title: 'Unpublish an entry at a time', annotations: DESTROY },
  { name: 'search', title: 'Search entries', annotations: READ },
  { name: 'set_block_type', title: 'Set a block type', annotations: CHANGE },
  { name: 'set_collection', title: 'Add, change or remove a collection', annotations: DESTROY },
  {
    name: 'set_content_version_alias',
    title: 'Point an alias at a version of the content',
    annotations: DESTROY,
  },
  { name: 'set_layout', title: 'Set the layout of a collection', annotations: CHANGE },
  { name: 'set_menu', title: 'Set a menu', annotations: CHANGE },
  { name: 'set_recipe', title: 'Set a recipe', annotations: CHANGE },
  { name: 'unpublish', title: 'Unpublish an entry', annotations: DESTROY },
  { name: 'update_asset', title: 'Change the alt of an image', annotations: CHANGE },
  { name: 'update_content_version', title: 'Change a version of the content', annotations: CHANGE },
  { name: 'update_draft', title: 'Update a draft', annotations: CHANGE },
  { name: 'update_fields', title: 'Update fields', annotations: CHANGE },
  { name: 'update_section', title: 'Update a section', annotations: CHANGE },
  { name: 'update_site', title: 'Change the structure of the site', annotations: DESTROY },
  {
    name: 'upload_asset',
    title: 'Upload an image, a video or a PDF',
    annotations: CHANGE_ELSEWHERE,
  },
  { name: 'validate', title: 'Validate a Markdown file', annotations: READ },
]

const OUTCOMES: Record<string, string[]> = {
  approve_review: [
    'published',
    'approved',
    'blocked',
    'needs_acknowledgement',
    'agents_pending',
    'conflict',
    'not_pending',
    'not_found',
  ],
  comment_review: ['commented', 'not_pending', 'not_found'],
  connect_analytics: ['connected', 'refused', 'unreachable', 'invalid', 'unavailable'],
  compare_content_versions: ['ok'],
  compare_translation: ['ok', 'not_found', 'no_source'],
  content_stats: ['ok', 'unavailable'],
  disconnect_analytics: ['disconnected', 'not_connected'],
  enable_content_versions: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict'],
  create_content_version: [
    'updated',
    'unchanged',
    'invalid',
    'needs_confirmation',
    'conflict',
    'preparing',
  ],
  update_content_version: [
    'updated',
    'unchanged',
    'invalid',
    'needs_confirmation',
    'conflict',
    'recorded',
  ],
  set_content_version_alias: [
    'updated',
    'unchanged',
    'invalid',
    'needs_confirmation',
    'conflict',
    'recorded',
  ],
  delete_content_version: [
    'updated',
    'unchanged',
    'invalid',
    'needs_confirmation',
    'conflict',
    'recorded',
  ],
  restore_content_version: ['restored', 'unchanged', 'not_found', 'conflict', 'taken'],
  set_menu: ['recorded', 'unchanged', 'invalid', 'conflict'],
  delete_menu: ['recorded', 'not_found', 'conflict'],
  get_menu: ['ok', 'not_found'],
  set_recipe: ['recorded', 'unchanged', 'invalid', 'conflict'],
  delete_recipe: ['recorded', 'not_found', 'conflict', 'blocked'],
  get_recipe: ['ok', 'not_found'],
  set_layout: ['recorded', 'unchanged', 'invalid', 'conflict'],
  set_block_type: ['recorded', 'unchanged', 'invalid', 'conflict', 'blocked'],
  delete_block_type: ['recorded', 'not_found', 'conflict', 'blocked'],
  get_block_type: ['ok', 'not_found'],
  migrate_blocks: ['migrated', 'conflicts', 'not_open'],
  get_analytics: ['connected', 'not_connected'],
  create_draft: ['saved', 'refused', 'in_trash'],
  create_site: ['created', 'taken', 'invalid'],
  delete_entry: ['trashed', 'published', 'has_children', 'conflict', 'not_found'],
  delete_site: ['trashed', 'needs_confirmation', 'not_found'],
  describe_site: ['ok'],
  get_entry: ['ok', 'not_found'],
  get_operation: ['ok', 'not_found'],
  cancel_operation: ['cancelling', 'finished', 'not_cancellable', 'not_found'],
  get_review: ['ok', 'not_found'],
  get_structure: ['ok'],
  get_translations: ['ok', 'not_found'],
  list_entries: ['ok'],
  list_evidence: ['ok', 'not_found'],
  list_operations: ['ok'],
  list_grants: ['ok'],
  list_reviews: ['ok'],
  make_webhook_secret: ['made', 'not_found', 'unavailable'],
  upload_asset: ['created', 'exists', 'refused', 'unavailable'],
  request_upload: ['ready', 'exists', 'refused', 'unavailable'],
  complete_upload: ['created', 'exists', 'refused', 'unavailable'],
  list_asset_usages: ['ok', 'not_found'],
  list_assets: ['ok'],
  list_backups: ['ok', 'unavailable'],
  create_changeset: ['created'],
  get_changeset: ['ok', 'not_found', 'conflict'],
  list_changesets: ['ok'],
  list_releases: ['ok'],
  get_release: ['ok', 'not_found'],
  rollback_release: ['rolled_back', 'unchanged', 'not_found', 'conflict', 'taken'],
  abandon_changeset: ['abandoned', 'not_open', 'not_found'],
  record_evidence: ['recorded', 'stale', 'not_found', 'not_open', 'not_covered'],
  rebase_changeset: ['rebased', 'unchanged', 'conflicts', 'not_found', 'not_open', 'conflict'],
  resolve_item: ['resolved', 'unresolved', 'unchanged', 'conflict', 'not_found', 'not_open'],
  activate_changeset: [
    'activated',
    'scheduled',
    'cancelled',
    'not_found',
    'not_open',
    'not_approved',
    'void',
    'blocked',
    'conflict',
    'taken',
    'unresolved',
  ],
  get_asset: ['ok', 'not_found'],
  list_revisions: ['ok', 'not_found'],
  move_entry: ['moved', 'unchanged', 'taken', 'invalid_parent', 'blocked', 'conflict', 'not_found'],
  preview_changeset: ['ok', 'not_open', 'not_found'],
  preview_entry: ['ok', 'not_found'],
  list_redirects: ['ok'],
  schedule_unpublish: [
    'scheduled',
    'unpublished',
    'cancelled',
    'has_children',
    'blocked',
    'not_published',
    'not_found',
  ],
  get_revision: ['ok', 'not_found'],
  restore_revision: ['saved', 'unchanged', 'conflict', 'not_found', 'refused', 'ambiguous'],
  publish: [
    'published',
    'scheduled',
    'blocked',
    'needs_acknowledgement',
    'pending_review',
    'conflict',
    'not_found',
  ],
  reject_review: ['rejected', 'not_pending', 'not_found'],
  request_changes: ['changes_requested', 'not_pending', 'not_found'],
  request_review: [
    'pending_review',
    'blocked',
    'needs_acknowledgement',
    'conflict',
    'not_found',
    'unresolved',
  ],
  port_change: ['ported', 'unchanged', 'not_found', 'not_open', 'conflict'],
  restore_entry: ['restored', 'not_trashed', 'parent_in_trash', 'not_found'],
  restore_site: ['restored', 'not_found'],
  revoke_grant: ['revoked', 'ended', 'not_found'],
  search: ['ok'],
  set_collection: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict'],
  unpublish: ['unpublished', 'has_children', 'blocked', 'needs_acknowledgement', 'not_found'],
  update_asset: ['updated', 'unchanged', 'not_found'],
  update_draft: ['saved', 'unchanged', 'conflict', 'not_found', 'refused', 'ambiguous'],
  update_fields: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
  update_section: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
  delete_section: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
  insert_section: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
  move_section: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
  update_site: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict'],
  validate: ['ok'],
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tools/list', () => {
  it.each(['2026', '2025'] as const)(
    'lists one tool for each operation, sorted by name, as a %s client reads it',
    async (era) => {
      const { endpoint } = endpointWith()
      const { client } = await connect(endpoint, { era })

      const { tools } = await client.listTools()

      expect(tools.map(({ name, title, annotations }) => ({ name, title, annotations }))).toEqual(
        TOOLS,
      )
      expect(tools.map((tool) => tool.description)).toEqual(
        OPERATIONS.map((operation) => operation.description),
      )
      expect(
        tools.map((tool) => {
          const properties = tool.outputSchema?.properties
          return typeof properties === 'object' && properties !== null && 'outcome' in properties
            ? properties.outcome
            : undefined
        }),
      ).toEqual(TOOLS.map(({ name }) => ({ type: 'string', enum: OUTCOMES[name] })))
      await client.close()
    },
  )

  it('shows the input and the output schemas of the spec', async () => {
    const { endpoint } = endpointWith()
    const { client } = await connect(endpoint, { era: '2026' })

    const { tools } = await client.listTools()

    const unpublish = tools.find((tool) => tool.name === 'unpublish')
    expect(unpublish?.inputSchema).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        id: {
          type: 'string',
          pattern: '^ent_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'The id of an entry (ent_…), as the other operations return it.',
        },
        changeset: {
          type: 'string',
          pattern: '^chs_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'Unpublish it when this open ChangeSet goes live, not now: inside the ChangeSet it is a draft, and has_children counts the children the ChangeSet has.',
        },
        acknowledgeWarnings: {
          type: 'array',
          default: [],
          description:
            'The warnings of referrers you accept, as needs_acknowledgement listed them.',
          items: {
            type: 'object',
            properties: { contract: { type: 'string' }, path: { type: 'string' } },
            required: ['contract', 'path'],
          },
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description:
            'Names this change: a retry with the same key and input answers what the first answered, replayed, and runs nothing again; with another input, conflict.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    })
    expect(Object.keys(unpublish?.outputSchema?.properties ?? {})).toEqual([
      'receipt',
      'outcome',
      'entry',
      'children',
      'referrers',
      'menus',
    ])
    const publishTool = tools.find((tool) => tool.name === 'publish')
    expect(publishTool?.inputSchema.required).toEqual(['id', 'version'])
    for (const operation of OPERATIONS) {
      const tool = tools.find((candidate) => candidate.name === operation.name)
      expect(tool?.inputSchema, operation.name).toEqual(
        operation.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
      )
      expect(tool?.outputSchema, operation.name).toEqual(
        operation.output['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
      )
    }
    await client.close()
  })

  it.each(['modern', 'legacy'] as const)(
    'is the same bytes for every OAuth client, whatever its scopes, and every endpoint (%s)',
    async (era) => {
      const first = endpointWith().endpoint
      const second = endpointWith().endpoint
      const reader = makeCall({ principal: oauthPrincipal(['content:read']), requestId: 'req_a' })
      const nobody = makeCall({ principal: oauthPrincipal([]), requestId: 'req_b' })
      const everything = makeCall({ principal: oauthPrincipal(ALL_SCOPES), requestId: 'req_c' })

      const answers = [
        await rpc(first, era, 'tools/list', {}, { call: reader }),
        await rpc(first, era, 'tools/list', {}, { call: reader }),
        await rpc(first, era, 'tools/list', {}, { call: nobody }),
        await rpc(first, era, 'tools/list', {}, { call: everything }),
        await rpc(second, era, 'tools/list', {}, { call: everything }),
      ]

      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200])
      const [firstAnswer, ...others] = answers
      expect(firstAnswer?.text.length).toBeGreaterThan(20_000)
      for (const answer of others) expect(answer.text).toBe(firstAnswer?.text)
    },
  )

  it.each(['modern', 'legacy'] as const)(
    'lists to a personal token only the tools its scopes allow, each as the whole list shows it, and still answers a call of another with the challenge (%s)',
    async (era) => {
      const { endpoint } = endpointWith()
      const writer = makeCall({
        principal: tokenPrincipal([
          'content:read',
          'content:write',
          'review:read',
          'review:comment',
        ]),
        requestId: 'req_writer',
      })
      const owner = makeCall({ principal: oauthPrincipal(ALL_SCOPES), requestId: 'req_owner' })

      const own = toolsOf(await rpc(endpoint, era, 'tools/list', {}, { call: writer }))
      const whole = toolsOf(await rpc(endpoint, era, 'tools/list', {}, { call: owner }))
      const none = toolsOf(
        await rpc(
          endpoint,
          era,
          'tools/list',
          {},
          { call: makeCall({ principal: tokenPrincipal([]) }) },
        ),
      )
      const refused = await callRaw(endpoint, era, 'unpublish', INPUTS.unpublish, { call: writer })

      expect(own.map((tool) => tool.name)).toEqual(WRITER_TOOLS)
      expect(whole).toHaveLength(88)
      for (const tool of own) {
        expect(tool, String(tool.name)).toEqual(whole.find((other) => other.name === tool.name))
      }
      expect(none).toEqual([])
      expect([refused.status, refused.headers.get('www-authenticate')]).toEqual([
        403,
        'Bearer error="insufficient_scope", error_description="unpublish requires: content:publish", scope="content:publish"',
      ])
    },
  )

  it('says that the lists of tools and prompts never change, that a client may share an OAuth list for five minutes, and that a personal token keeps its own', async () => {
    const { endpoint } = endpointWith()
    const viaOauth = { call: makeCall({ principal: oauthPrincipal() }) }

    const modern = await rpc(endpoint, 'modern', 'tools/list', {}, viaOauth)
    const personal = await rpc(endpoint, 'modern', 'tools/list')
    const legacy = await rpc(endpoint, 'legacy', 'tools/list', {}, viaOauth)
    const discover = await rpc(endpoint, 'modern', 'server/discover')
    const initialize = await rpc(endpoint, 'legacy', 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'raw-client', version: '0.0.0' },
    })

    expect([modern.result.ttlMs, modern.result.cacheScope]).toEqual([300_000, 'public'])
    expect([personal.result.ttlMs, personal.result.cacheScope]).toEqual([300_000, 'private'])
    expect(Object.keys(legacy.result)).toEqual(['tools'])
    expect(discover.result.capabilities).toEqual({
      tools: { listChanged: false },
      prompts: { listChanged: false },
      extensions: { 'io.modelcontextprotocol/tasks': {} },
    })
    expect(initialize.result.capabilities).toEqual({
      tools: { listChanged: false },
      prompts: { listChanged: false },
    })
    expect(initialize.result.serverInfo).toEqual({ name: 'hollware', version: '0.0.0' })
  })

  it('converts the schemas to JSON Schema once, whatever the number of requests or eras', async () => {
    const converters = OPERATIONS.flatMap((operation) => [
      vi.spyOn(operation.input['~standard'].jsonSchema, 'input'),
      vi.spyOn(operation.output['~standard'].jsonSchema, 'output'),
    ])
    const { endpoint } = endpointWith()

    await rpc(endpoint, 'modern', 'tools/list')
    await rpc(endpoint, 'modern', 'tools/list')
    await rpc(endpoint, 'legacy', 'tools/list')
    await callRaw(endpoint, 'modern', 'publish', INPUTS.publish)
    await callRaw(endpoint, 'legacy', 'create_draft', INPUTS.create_draft)
    await rpc(endpoint, 'modern', 'tools/list')

    expect(converters).toHaveLength(176)
    expect(converters.map((converter) => converter.mock.calls.length)).toEqual(
      Array.from({ length: 176 }, () => 1),
    )
  })
})

describe('the tool table', () => {
  it('sorts the operations by name, whatever order they come in', () => {
    const names = createToolTable([...OPERATIONS].reverse()).map((tool) => tool.spec.name)

    expect(names).toEqual([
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
    ])
  })

  it('refuses an operation that asks for no scope', () => {
    expect(() => createToolTable([{ ...createDraft, scopes: [] }])).toThrow(
      'create_draft asks for no scope; every tool needs at least one',
    )
  })
})

describe('the cached schemas', () => {
  it('validate and fill the defaults as the Zod schema does', async () => {
    const standard = memoizeJsonSchema(publish.input)['~standard']

    expect(await standard.validate({ id: ENTRY_ID, version: 3 })).toEqual({
      value: { id: ENTRY_ID, version: 3, acknowledgeWarnings: [], group: [] },
    })
    const refused = await standard.validate({ id: 'nope', version: 3 })
    expect(refused.issues?.map((issue) => issue.path)).toEqual([['id']])
  })

  it('keep the conversion of the input and of the output apart, and each target apart', () => {
    const zod = publish.input['~standard'].jsonSchema
    const memoized = memoizeJsonSchema(publish.input)['~standard'].jsonSchema
    const draft = { target: 'draft-2020-12' } as const
    const older = { target: 'draft-07' } as const

    const input = memoized.input(draft)
    const output = memoized.output(draft)
    const olderInput = memoized.input(older)

    expect(input).toEqual(zod.input(draft))
    expect(output).toEqual(zod.output(draft))
    expect(olderInput).toEqual(zod.input(older))
    expect(input.required).toEqual(['id', 'version'])
    expect(output.required).toEqual(['id', 'version', 'acknowledgeWarnings', 'group'])
    expect(olderInput).not.toEqual(input)
  })

  it('are converted again when the library is given options, which can change the result', () => {
    const schema = z.object({ id: z.string() })
    const converter = vi.spyOn(schema['~standard'].jsonSchema, 'input')
    const memoized = memoizeJsonSchema(schema)['~standard'].jsonSchema

    memoized.input({ target: 'draft-2020-12' })
    memoized.input({ target: 'draft-2020-12' })
    memoized.input({ target: 'draft-07' })
    memoized.input({ target: 'draft-07', libraryOptions: { unrepresentable: 'any' } })
    memoized.input({ target: 'draft-07', libraryOptions: { unrepresentable: 'any' } })

    expect(converter).toHaveBeenCalledTimes(4)
  })
})
