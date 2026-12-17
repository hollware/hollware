import { describe, expect, it } from 'vite-plus/test'
import * as z from 'zod'

import {
  defineOperation,
  getEntry,
  listEntries,
  OPERATION_NAMES,
  OPERATIONS,
  publish,
  updateDraft,
} from '../src/operations/index.ts'

const ENTRY_ID = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW'

const jsonSchema = (schema: z.ZodType, io: 'input' | 'output') =>
  schema['~standard'].jsonSchema[io]({ target: 'draft-2020-12' })

describe('operation specs', () => {
  it('are the eighty-eight operations, sorted by name, as tools/list shows them', () => {
    const names = OPERATIONS.map((operation) => operation.name)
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
    expect(names).toEqual([...names].sort())
    expect(OPERATION_NAMES).toEqual(names)
  })

  it('have the effects, scopes and outcomes of the operations table', () => {
    const table = Object.fromEntries(
      OPERATIONS.map((operation) => {
        const outcomes = Object.entries(operation.outcomes)
        return [
          operation.name,
          {
            effect: operation.effect,
            scopes: operation.scopes,
            outcomes: outcomes.map(([outcome]) => outcome),
            errors: outcomes.filter(([, info]) => info.isError).map(([outcome]) => outcome),
          },
        ]
      }),
    )
    expect(table).toEqual({
      approve_review: {
        effect: 'write',
        scopes: ['content:publish'],
        outcomes: [
          'published',
          'approved',
          'blocked',
          'needs_acknowledgement',
          'agents_pending',
          'conflict',
          'not_pending',
          'not_found',
        ],
        errors: ['blocked', 'agents_pending', 'conflict', 'not_pending', 'not_found'],
      },
      comment_review: {
        effect: 'write',
        scopes: ['review:comment'],
        outcomes: ['commented', 'not_pending', 'not_found'],
        errors: ['not_pending', 'not_found'],
      },
      compare_content_versions: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok'],
        errors: [],
      },
      compare_translation: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found', 'no_source'],
        errors: ['not_found', 'no_source'],
      },
      connect_analytics: {
        effect: 'write',
        scopes: ['analytics:manage'],
        outcomes: ['connected', 'refused', 'unreachable', 'invalid', 'unavailable'],
        errors: ['refused', 'unreachable', 'invalid', 'unavailable'],
      },
      content_stats: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'unavailable'],
        errors: ['unavailable'],
      },
      disconnect_analytics: {
        effect: 'write',
        scopes: ['analytics:manage'],
        outcomes: ['disconnected', 'not_connected'],
        errors: ['not_connected'],
      },
      enable_content_versions: {
        effect: 'write',
        scopes: ['schema:admin'],
        outcomes: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict'],
        errors: ['invalid', 'conflict'],
      },
      create_content_version: {
        effect: 'write',
        scopes: ['versions:manage'],
        outcomes: [
          'updated',
          'unchanged',
          'invalid',
          'needs_confirmation',
          'conflict',
          'preparing',
        ],
        errors: ['invalid', 'conflict'],
      },
      update_content_version: {
        effect: 'write',
        scopes: ['versions:manage'],
        outcomes: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict', 'recorded'],
        errors: ['invalid', 'conflict'],
      },
      set_content_version_alias: {
        effect: 'destructive',
        scopes: ['versions:manage'],
        outcomes: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict', 'recorded'],
        errors: ['invalid', 'conflict'],
      },
      delete_content_version: {
        effect: 'destructive',
        scopes: ['versions:manage'],
        outcomes: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict', 'recorded'],
        errors: ['invalid', 'conflict'],
      },
      restore_content_version: {
        effect: 'write',
        scopes: ['content:publish'],
        outcomes: ['restored', 'unchanged', 'not_found', 'conflict', 'taken'],
        errors: ['not_found', 'conflict', 'taken'],
      },
      get_analytics: {
        effect: 'read',
        scopes: ['analytics:manage'],
        outcomes: ['connected', 'not_connected'],
        errors: [],
      },
      create_draft: {
        effect: 'write',
        scopes: ['entries:write'],
        outcomes: ['saved', 'refused', 'in_trash'],
        errors: ['refused', 'in_trash'],
      },
      create_site: {
        effect: 'write',
        scopes: ['site:owner'],
        outcomes: ['created', 'taken', 'invalid'],
        errors: ['taken', 'invalid'],
      },
      delete_entry: {
        effect: 'destructive',
        scopes: ['entries:write'],
        outcomes: ['trashed', 'published', 'has_children', 'conflict', 'not_found'],
        errors: ['published', 'has_children', 'conflict', 'not_found'],
      },
      delete_site: {
        effect: 'destructive',
        scopes: ['site:owner'],
        outcomes: ['trashed', 'needs_confirmation', 'not_found'],
        errors: ['not_found'],
      },
      describe_site: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      delete_menu: {
        effect: 'destructive',
        scopes: ['menus:manage'],
        outcomes: ['recorded', 'not_found', 'conflict'],
        errors: ['not_found', 'conflict'],
      },
      list_asset_usages: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      get_menu: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      set_menu: {
        effect: 'write',
        scopes: ['menus:manage'],
        outcomes: ['recorded', 'unchanged', 'invalid', 'conflict'],
        errors: ['invalid', 'conflict'],
      },
      set_recipe: {
        effect: 'write',
        scopes: ['layouts:manage'],
        outcomes: ['recorded', 'unchanged', 'invalid', 'conflict'],
        errors: ['invalid', 'conflict'],
      },
      delete_recipe: {
        effect: 'destructive',
        scopes: ['layouts:manage'],
        outcomes: ['recorded', 'not_found', 'conflict', 'blocked'],
        errors: ['not_found', 'conflict', 'blocked'],
      },
      get_recipe: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      set_layout: {
        effect: 'write',
        scopes: ['layouts:manage'],
        outcomes: ['recorded', 'unchanged', 'invalid', 'conflict'],
        errors: ['invalid', 'conflict'],
      },
      set_block_type: {
        effect: 'write',
        scopes: ['layouts:manage'],
        outcomes: ['recorded', 'unchanged', 'invalid', 'conflict', 'blocked'],
        errors: ['invalid', 'conflict', 'blocked'],
      },
      delete_block_type: {
        effect: 'destructive',
        scopes: ['layouts:manage'],
        outcomes: ['recorded', 'not_found', 'conflict', 'blocked'],
        errors: ['not_found', 'conflict', 'blocked'],
      },
      get_block_type: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      migrate_blocks: {
        effect: 'write',
        scopes: ['layouts:manage', 'entries:write'],
        outcomes: ['migrated', 'conflicts', 'not_open'],
        errors: ['conflicts', 'not_open'],
      },
      get_entry: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      get_review: {
        effect: 'read',
        scopes: ['review:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      get_structure: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      get_translations: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      list_entries: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      list_evidence: {
        effect: 'read',
        scopes: ['review:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      list_grants: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      cancel_operation: {
        effect: 'destructive',
        scopes: ['content:read'],
        outcomes: ['cancelling', 'finished', 'not_cancellable', 'not_found'],
        errors: ['not_cancellable', 'not_found'],
      },
      get_operation: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      list_operations: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      list_reviews: { effect: 'read', scopes: ['review:read'], outcomes: ['ok'], errors: [] },
      upload_asset: {
        effect: 'write',
        scopes: ['media:write'],
        outcomes: ['created', 'exists', 'refused', 'unavailable'],
        errors: ['refused', 'unavailable'],
      },
      request_upload: {
        effect: 'write',
        scopes: ['media:write'],
        outcomes: ['ready', 'exists', 'refused', 'unavailable'],
        errors: ['refused', 'unavailable'],
      },
      complete_upload: {
        effect: 'write',
        scopes: ['media:write'],
        outcomes: ['created', 'exists', 'refused', 'unavailable'],
        errors: ['refused', 'unavailable'],
      },
      list_assets: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      get_asset: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      update_asset: {
        effect: 'edit',
        scopes: ['media:write'],
        outcomes: ['updated', 'unchanged', 'not_found'],
        errors: ['not_found'],
      },
      schedule_unpublish: {
        effect: 'destructive',
        scopes: ['content:publish'],
        outcomes: [
          'scheduled',
          'unpublished',
          'cancelled',
          'has_children',
          'blocked',
          'not_published',
          'not_found',
        ],
        errors: ['has_children', 'blocked', 'not_published', 'not_found'],
      },
      list_backups: {
        effect: 'read',
        scopes: ['site:owner'],
        outcomes: ['ok', 'unavailable'],
        errors: ['unavailable'],
      },
      move_entry: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: [
          'moved',
          'unchanged',
          'taken',
          'invalid_parent',
          'blocked',
          'conflict',
          'not_found',
        ],
        errors: ['taken', 'invalid_parent', 'blocked', 'conflict', 'not_found'],
      },
      preview_changeset: {
        effect: 'write',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_open', 'not_found'],
        errors: ['not_open', 'not_found'],
      },
      preview_entry: {
        effect: 'write',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      list_redirects: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      create_changeset: {
        effect: 'write',
        scopes: ['changesets:write'],
        outcomes: ['created'],
        errors: [],
      },
      get_changeset: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found', 'conflict'],
        errors: ['not_found', 'conflict'],
      },
      list_changesets: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      list_releases: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      get_release: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      rollback_release: {
        effect: 'write',
        scopes: ['content:publish'],
        outcomes: ['rolled_back', 'unchanged', 'not_found', 'conflict', 'taken'],
        errors: ['not_found', 'conflict', 'taken'],
      },
      rebase_changeset: {
        effect: 'edit',
        scopes: ['changesets:write'],
        outcomes: ['rebased', 'unchanged', 'conflicts', 'not_found', 'not_open', 'conflict'],
        errors: ['conflicts', 'not_found', 'not_open', 'conflict'],
      },
      port_change: {
        effect: 'edit',
        scopes: ['entries:write', 'changesets:write'],
        outcomes: ['ported', 'unchanged', 'not_found', 'not_open', 'conflict'],
        errors: ['not_found', 'not_open', 'conflict'],
      },
      resolve_item: {
        effect: 'edit',
        scopes: ['entries:write', 'changesets:write'],
        outcomes: ['resolved', 'unresolved', 'unchanged', 'conflict', 'not_found', 'not_open'],
        errors: ['unresolved', 'conflict', 'not_found', 'not_open'],
      },
      abandon_changeset: {
        effect: 'edit',
        scopes: ['changesets:write'],
        outcomes: ['abandoned', 'not_open', 'not_found'],
        errors: ['not_open', 'not_found'],
      },
      activate_changeset: {
        effect: 'write',
        scopes: ['content:publish'],
        outcomes: [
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
        errors: [
          'not_found',
          'not_open',
          'not_approved',
          'void',
          'blocked',
          'conflict',
          'taken',
          'unresolved',
        ],
      },
      list_revisions: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      get_revision: {
        effect: 'read',
        scopes: ['content:read'],
        outcomes: ['ok', 'not_found'],
        errors: ['not_found'],
      },
      restore_revision: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused', 'ambiguous'],
        errors: ['conflict', 'not_found', 'refused', 'ambiguous'],
      },
      make_webhook_secret: {
        effect: 'write',
        scopes: ['webhooks:manage'],
        outcomes: ['made', 'not_found', 'unavailable'],
        errors: ['not_found', 'unavailable'],
      },
      publish: {
        effect: 'write',
        scopes: ['entries:write'],
        outcomes: [
          'published',
          'scheduled',
          'blocked',
          'needs_acknowledgement',
          'pending_review',
          'conflict',
          'not_found',
        ],
        errors: ['blocked', 'conflict', 'not_found'],
      },
      request_changes: {
        effect: 'edit',
        scopes: ['content:publish'],
        outcomes: ['changes_requested', 'not_pending', 'not_found'],
        errors: ['not_pending', 'not_found'],
      },
      record_evidence: {
        effect: 'write',
        scopes: ['review:comment'],
        outcomes: ['recorded', 'stale', 'not_found', 'not_open', 'not_covered'],
        errors: ['stale', 'not_found', 'not_open', 'not_covered'],
      },
      reject_review: {
        effect: 'edit',
        scopes: ['content:publish'],
        outcomes: ['rejected', 'not_pending', 'not_found'],
        errors: ['not_pending', 'not_found'],
      },
      request_review: {
        effect: 'write',
        scopes: ['entries:write'],
        outcomes: [
          'pending_review',
          'blocked',
          'needs_acknowledgement',
          'conflict',
          'not_found',
          'unresolved',
        ],
        errors: ['blocked', 'conflict', 'not_found', 'unresolved'],
      },
      restore_entry: {
        effect: 'write',
        scopes: ['entries:write'],
        outcomes: ['restored', 'not_trashed', 'parent_in_trash', 'not_found'],
        errors: ['not_trashed', 'parent_in_trash', 'not_found'],
      },
      restore_site: {
        effect: 'write',
        scopes: ['site:owner'],
        outcomes: ['restored', 'not_found'],
        errors: ['not_found'],
      },
      revoke_grant: {
        effect: 'edit',
        scopes: ['content:read'],
        outcomes: ['revoked', 'ended', 'not_found'],
        errors: ['not_found'],
      },
      search: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
      set_collection: {
        effect: 'destructive',
        scopes: ['schema:admin'],
        outcomes: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict'],
        errors: ['invalid', 'conflict'],
      },
      unpublish: {
        effect: 'destructive',
        scopes: ['content:publish'],
        outcomes: ['unpublished', 'has_children', 'blocked', 'needs_acknowledgement', 'not_found'],
        errors: ['has_children', 'blocked', 'not_found'],
      },
      update_draft: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused', 'ambiguous'],
        errors: ['conflict', 'not_found', 'refused', 'ambiguous'],
      },
      update_fields: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
        errors: ['conflict', 'not_found', 'refused'],
      },
      update_section: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
        errors: ['conflict', 'not_found', 'refused'],
      },
      delete_section: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
        errors: ['conflict', 'not_found', 'refused'],
      },
      insert_section: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
        errors: ['conflict', 'not_found', 'refused'],
      },
      move_section: {
        effect: 'edit',
        scopes: ['entries:write'],
        outcomes: ['saved', 'unchanged', 'conflict', 'not_found', 'refused'],
        errors: ['conflict', 'not_found', 'refused'],
      },
      update_site: {
        effect: 'destructive',
        scopes: ['schema:admin'],
        outcomes: ['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict'],
        errors: ['invalid', 'conflict'],
      },
      validate: { effect: 'read', scopes: ['content:read'], outcomes: ['ok'], errors: [] },
    })
  })

  it('show agents a strict object as input and an object with its outcomes as output', () => {
    const shapes = OPERATIONS.map((operation) => {
      const input = jsonSchema(operation.input, 'input')
      const output = jsonSchema(operation.output, 'output')
      const properties = output['properties']
      const outcome =
        typeof properties === 'object' && properties !== null && 'outcome' in properties
          ? properties.outcome
          : undefined
      return {
        name: operation.name,
        input: [input['type'], input['additionalProperties']],
        output: [output['type'], output['required']],
        outcome,
      }
    })
    expect(shapes).toEqual(
      OPERATIONS.map((operation) => ({
        name: operation.name,
        input: ['object', false],
        output: ['object', expect.arrayContaining(['outcome'])],
        outcome: { type: 'string', enum: Object.keys(operation.outcomes) },
      })),
    )
  })

  it('take an optional idempotencyKey and answer a receipt when they change the site, and only then', () => {
    const receipts = OPERATIONS.map((operation) => {
      const input = jsonSchema(operation.input, 'input')
      const output = jsonSchema(operation.output, 'output')
      const has = (schema: Record<string, unknown>, field: string) =>
        Object.keys(Object(schema['properties'])).includes(field) &&
        !(Array.isArray(schema['required']) && schema['required'].includes(field))
      return [operation.name, has(input, 'idempotencyKey'), has(output, 'receipt')]
    })
    expect(receipts).toEqual(
      OPERATIONS.map((operation) => [
        operation.name,
        operation.effect !== 'read',
        operation.effect !== 'read',
      ]),
    )
    expect(receipts.filter(([, keyed]) => keyed)).toHaveLength(57)
  })

  it('take an idempotencyKey of 1 to 128 characters', () => {
    const keyed = (idempotencyKey: string) =>
      publish.input.safeParse({ id: ENTRY_ID, version: 3, idempotencyKey }).success

    expect([keyed(''), keyed('k'.repeat(128)), keyed('k'.repeat(129))]).toEqual([
      false,
      true,
      false,
    ])
  })

  it('take a where of one to five fields, each with a known operator, and an orderBy ascending by default', () => {
    const where = (filter: unknown) =>
      listEntries.input.safeParse({ collection: 'blog', published: true, where: filter }).success
    const six = Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((field) => [field, { exists: true }]),
    )

    expect([
      where({ price: { gte: 10, lt: 20 }, tags: { contains: 'edge' } }),
      where(Object.fromEntries(Object.entries(six).slice(0, 5))),
      where(six),
      where({ price: {} }),
      where({ price: { between: [1, 2] } }),
      where({ price: { lt: true } }),
      where({ price: { in: Array.from({ length: 100 }, (_, n) => n) } }),
      where({ price: { in: Array.from({ length: 101 }, (_, n) => n) } }),
      where({ price: { in: [] } }),
    ]).toEqual([true, true, false, false, false, false, true, false, false])
    expect(
      listEntries.input.parse({ collection: 'blog', orderBy: { field: 'date' } }).orderBy,
    ).toEqual({ field: 'date', direction: 'asc' })
  })

  it('have a title and a description for the agent', () => {
    for (const operation of OPERATIONS) {
      expect(operation.title.length, operation.name).toBeGreaterThan(5)
      expect(operation.description.length, operation.name).toBeGreaterThan(60)
    }
  })

  it('fill the input defaults and refuse fields they do not know', () => {
    expect(publish.input.parse({ id: ENTRY_ID, version: 3 })).toEqual({
      id: ENTRY_ID,
      version: 3,
      acknowledgeWarnings: [],
      group: [],
    })
    expect(getEntry.input.parse({ collection: 'blog', locale: 'en', slug: 'hello-world' })).toEqual(
      {
        collection: 'blog',
        locale: 'en',
        slug: 'hello-world',
        formats: ['markdown'],
        published: false,
        related: false,
        references: false,
        outline: false,
        layout: false,
      },
    )
    const misspelled = updateDraft.input.safeParse({
      id: ENTRY_ID,
      version: 1,
      markdown: '# Hi',
      versions: 2,
    })
    expect(misspelled.success).toBe(false)
    expect(misspelled.error?.issues.map((issue) => issue.code)).toEqual(['unrecognized_keys'])
  })

  it('make a missing or an unknown outcome a type error', () => {
    const output = z.object({ outcome: z.enum(['ok', 'gone']) })
    const base = {
      name: 'probe',
      title: 'A probe',
      description: 'A spec that exists only to be type-checked.',
      input: z.strictObject({}),
      output,
      scopes: [],
      effect: 'read',
    } as const
    const complete = defineOperation({
      ...base,
      outcomes: { ok: { isError: false }, gone: { isError: true } },
    })
    // @ts-expect-error -- `gone` has no entry in `outcomes`.
    defineOperation({ ...base, outcomes: { ok: { isError: false } } })
    defineOperation({
      ...base,
      // @ts-expect-error -- `lost` is no outcome of the output.
      outcomes: { ok: { isError: false }, gone: { isError: true }, lost: { isError: true } },
    })
    expect(Object.keys(complete.outcomes)).toEqual(['ok', 'gone'])
  })
})

it('keeps for who ran it, and an owner, the answer of each change that names a grant', () => {
  const answersGrant = OPERATIONS.filter(
    ({ input, output }) =>
      'idempotencyKey' in input.shape &&
      JSON.stringify(jsonSchema(output, 'output')).includes('"issuedBy"'),
  )

  expect(answersGrant.map(({ name }) => name)).toEqual(['revoke_grant'])
  expect(OPERATIONS.filter((spec) => Reflect.get(spec, 'ownAnswer') === true)).toEqual(answersGrant)
})
