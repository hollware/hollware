import { describe, expect, it } from 'vite-plus/test'

import { OPERATIONS } from '../../packages/core/src/operations/index.ts'
import { IMPLIED } from '../../packages/core/src/scopes.ts'
import { checkScopes, type ScopesInput } from '../guards/scopes.ts'
import { describeViolations } from '../guards/types.ts'

const PRIMITIVE_OF: Readonly<Record<string, string | null>> = {
  abandon_changeset: 'changesets:write',
  activate_changeset: null,
  approve_review: null,
  comment_review: null,
  complete_upload: 'media:write',
  connect_analytics: 'analytics:manage',
  create_changeset: 'changesets:write',
  create_content_version: 'versions:manage',
  create_draft: 'entries:write',
  create_site: null,
  delete_content_version: 'versions:manage',
  delete_entry: 'entries:write',
  delete_menu: 'menus:manage',
  delete_section: 'entries:write',
  delete_site: null,
  disconnect_analytics: 'analytics:manage',
  enable_content_versions: 'versions:manage',
  get_analytics: 'analytics:manage',
  insert_section: 'entries:write',
  make_webhook_secret: 'webhooks:manage',
  move_entry: 'entries:write',
  move_section: 'entries:write',
  port_change: 'changesets:write',
  preview_changeset: null,
  preview_entry: null,
  publish: 'entries:write',
  rebase_changeset: 'changesets:write',
  reject_review: null,
  request_changes: null,
  request_review: 'entries:write',
  request_upload: 'media:write',
  resolve_item: 'changesets:write',
  restore_content_version: null,
  restore_entry: 'entries:write',
  restore_revision: 'entries:write',
  restore_site: null,
  rollback_release: null,
  schedule_unpublish: null,
  set_collection: null,
  set_content_version_alias: 'versions:manage',
  set_menu: 'menus:manage',
  unpublish: null,
  update_asset: 'media:write',
  update_content_version: 'versions:manage',
  update_draft: 'entries:write',
  update_fields: 'entries:write',
  update_section: 'entries:write',
  update_site: null,
  upload_asset: 'media:write',
}

const IMPLICATIONS: readonly (readonly [string, string])[] = [
  ['content:read', 'review:read'],
  ['content:write', 'review:comment'],
  ['content:write', 'entries:write'],
  ['content:write', 'changesets:write'],
  ['content:write', 'menus:manage'],
  ['content:write', 'media:write'],
  ['schema:admin', 'versions:manage'],
  ['schema:admin', 'analytics:manage'],
  ['schema:admin', 'webhooks:manage'],
]

describe('scopes', () => {
  it('give each write the fine scope of its primitive, and only add implications', () => {
    const violations = checkScopes({
      specsPath: 'packages/core/src/operations/specs.ts',
      scopesPath: 'packages/core/src/scopes.ts',
      specs: OPERATIONS.map(({ name, effect, scopes }) => ({ name, effect, scopes })),
      implied: IMPLIED,
      primitiveOf: PRIMITIVE_OF,
      implications: IMPLICATIONS,
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const base: ScopesInput = {
      specsPath: 'specs.ts',
      scopesPath: 'scopes.ts',
      specs: [
        { name: 'set_menu', effect: 'write', scopes: ['menus:manage'] },
        { name: 'update_site', effect: 'destructive', scopes: ['schema:admin'] },
        { name: 'get_menu', effect: 'read', scopes: ['content:read'] },
      ],
      implied: { 'content:write': ['menus:manage'] },
      primitiveOf: { set_menu: 'menus:manage', update_site: null },
      implications: [['content:write', 'menus:manage']],
    }
    const check = (change: Partial<ScopesInput>) =>
      describeViolations(checkScopes({ ...base, ...change }))

    it('accepts writes that name their primitive, and reads that name none', () => {
      expect(check({})).toEqual([])
    })

    it('reports a write with no primitive, the broad scope instead of the fine one, or two fine ones', () => {
      expect(
        check({
          specs: [
            { name: 'set_menu', effect: 'write', scopes: ['content:write'] },
            { name: 'delete_menu', effect: 'destructive', scopes: ['content:write'] },
            { name: 'update_site', effect: 'destructive', scopes: ['menus:manage', 'media:write'] },
          ],
          primitiveOf: { set_menu: 'menus:manage', update_site: null, x: 'media:write' },
          implied: { 'content:write': ['menus:manage', 'media:write'] },
          implications: [
            ['content:write', 'menus:manage'],
            ['content:write', 'media:write'],
          ],
        }),
      ).toEqual([
        'specs.ts: [scopes/primitive] set_menu asks for content:write, not menus:manage, the fine scope of its primitive.',
        'specs.ts: [scopes/unclassified] delete_menu writes and names no primitive: give it the fine scope of its primitive, or null.',
        'specs.ts: [scopes/one-primitive] update_site asks for menus:manage, media:write: an operation asks for one fine scope.',
        'specs.ts: [scopes/primitive] update_site asks for menus:manage, media:write, but it belongs to no primitive.',
      ])
      expect(
        check({
          specs: [{ name: 'set_menu', effect: 'write', scopes: ['content:write', 'menus:manage'] }],
        }),
      ).toEqual([
        'specs.ts: [scopes/broad] set_menu asks for content:write beside menus:manage: ask only for menus:manage, which content:write implies.',
      ])
    })

    it('reports an implication removed or unrecorded, and a fine scope no broad scope implies', () => {
      expect(
        check({
          implied: { 'content:write': ['review:comment'] },
          implications: [['content:write', 'menus:manage']],
        }),
      ).toEqual([
        'scopes.ts: [scopes/orphan] menus:manage is implied by no broad scope: a token made before it could not do what it did.',
        'scopes.ts: [scopes/implication-removed] content:write no longer implies menus:manage: a token holding content:write would lose it. Put it back.',
        'scopes.ts: [scopes/implication-unrecorded] content:write implies review:comment, which the recorded implications lack: record it.',
      ])
    })
  })
})
