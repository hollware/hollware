import { describe, expect, it } from 'vite-plus/test'

import { OPERATIONS } from '../../packages/core/src/operations/index.ts'
import { IMPLIED, SCOPES } from '../../packages/core/src/scopes.ts'
import { checkScopes, type ScopeCategory, type ScopesInput } from '../guards/scopes.ts'
import { describeViolations } from '../guards/types.ts'

const CATEGORIES: Readonly<Record<string, ScopeCategory>> = {
  'content:read': { kind: 'broad' },
  'content:write': { kind: 'broad' },
  'schema:admin': { kind: 'broad' },
  'content:publish': { kind: 'standalone' },
  'site:owner': { kind: 'standalone' },
  'review:read': { kind: 'fine', of: 'content:read' },
  'review:comment': { kind: 'fine', of: 'content:write' },
  'entries:write': { kind: 'fine', of: 'content:write' },
  'changesets:write': { kind: 'fine', of: 'content:write' },
  'menus:manage': { kind: 'fine', of: 'content:write' },
  'layouts:manage': { kind: 'fine', of: 'content:write' },
  'media:write': { kind: 'fine', of: 'content:write' },
  'versions:manage': { kind: 'fine', of: 'schema:admin' },
  'analytics:manage': { kind: 'fine', of: 'schema:admin' },
  'webhooks:manage': { kind: 'fine', of: 'schema:admin' },
}

const PINNED: Readonly<Record<string, readonly string[]>> = {
  abandon_changeset: ['changesets:write'],
  activate_changeset: ['content:publish'],
  approve_review: ['content:publish'],
  comment_review: ['review:comment'],
  compare_content_versions: ['content:read'],
  compare_translation: ['content:read'],
  complete_upload: ['media:write'],
  connect_analytics: ['analytics:manage'],
  content_stats: ['content:read'],
  create_changeset: ['changesets:write'],
  create_content_version: ['versions:manage'],
  create_draft: ['entries:write'],
  create_site: ['site:owner'],
  delete_block_type: ['layouts:manage'],
  delete_content_version: ['versions:manage'],
  delete_entry: ['entries:write'],
  delete_menu: ['menus:manage'],
  delete_recipe: ['layouts:manage'],
  delete_section: ['entries:write'],
  delete_site: ['site:owner'],
  describe_site: ['content:read'],
  disconnect_analytics: ['analytics:manage'],
  enable_content_versions: ['schema:admin'],
  get_analytics: ['analytics:manage'],
  get_asset: ['content:read'],
  get_block_type: ['content:read'],
  get_changeset: ['content:read'],
  get_entry: ['content:read'],
  get_menu: ['content:read'],
  get_operation: ['content:read'],
  cancel_operation: ['content:read'],
  get_recipe: ['content:read'],
  get_release: ['content:read'],
  get_review: ['review:read'],
  get_revision: ['content:read'],
  get_structure: ['content:read'],
  get_translations: ['content:read'],
  insert_section: ['entries:write'],
  list_asset_usages: ['content:read'],
  list_assets: ['content:read'],
  list_backups: ['site:owner'],
  list_changesets: ['content:read'],
  list_entries: ['content:read'],
  list_operations: ['content:read'],
  list_evidence: ['review:read'],
  list_grants: ['content:read'],
  revoke_grant: ['content:read'],
  list_redirects: ['content:read'],
  list_releases: ['content:read'],
  list_reviews: ['review:read'],
  list_revisions: ['content:read'],
  make_webhook_secret: ['webhooks:manage'],
  migrate_blocks: ['layouts:manage', 'entries:write'],
  move_entry: ['entries:write'],
  move_section: ['entries:write'],
  port_change: ['entries:write', 'changesets:write'],
  preview_changeset: ['content:read'],
  preview_entry: ['content:read'],
  publish: ['entries:write'],
  rebase_changeset: ['changesets:write'],
  record_evidence: ['review:comment'],
  reject_review: ['content:publish'],
  request_changes: ['content:publish'],
  request_review: ['entries:write'],
  request_upload: ['media:write'],
  resolve_item: ['entries:write', 'changesets:write'],
  restore_content_version: ['content:publish'],
  restore_entry: ['entries:write'],
  restore_revision: ['entries:write'],
  restore_site: ['site:owner'],
  rollback_release: ['content:publish'],
  schedule_unpublish: ['content:publish'],
  search: ['content:read'],
  set_block_type: ['layouts:manage'],
  set_collection: ['schema:admin'],
  set_content_version_alias: ['versions:manage'],
  set_layout: ['layouts:manage'],
  set_menu: ['menus:manage'],
  set_recipe: ['layouts:manage'],
  unpublish: ['content:publish'],
  update_asset: ['media:write'],
  update_content_version: ['versions:manage'],
  update_draft: ['entries:write'],
  update_fields: ['entries:write'],
  update_section: ['entries:write'],
  update_site: ['schema:admin'],
  upload_asset: ['media:write'],
  validate: ['content:read'],
}

const RELEASED: readonly (readonly [string, string])[] = [
  ['content:read', 'review:read'],
  ['content:write', 'review:comment'],
]

describe('scopes', () => {
  it('give each operation its pinned scopes, and imply only along the categories', () => {
    const violations = checkScopes({
      specsPath: 'packages/core/src/operations/specs.ts',
      scopesPath: 'packages/core/src/scopes.ts',
      scopes: SCOPES,
      categories: CATEGORIES,
      specs: OPERATIONS.map(({ name, scopes }) => ({ name, scopes })),
      pinned: PINNED,
      implied: IMPLIED,
      released: RELEASED,
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const base: ScopesInput = {
      specsPath: 'specs.ts',
      scopesPath: 'scopes.ts',
      scopes: ['content:read', 'content:write', 'content:publish', 'menus:manage', 'media:write'],
      categories: {
        'content:read': { kind: 'broad' },
        'content:write': { kind: 'broad' },
        'content:publish': { kind: 'standalone' },
        'menus:manage': { kind: 'fine', of: 'content:write' },
        'media:write': { kind: 'fine', of: 'content:write' },
      },
      specs: [
        { name: 'set_menu', scopes: ['menus:manage'] },
        { name: 'unpublish', scopes: ['content:publish'] },
        { name: 'get_menu', scopes: ['content:read'] },
      ],
      pinned: {
        set_menu: ['menus:manage'],
        unpublish: ['content:publish'],
        get_menu: ['content:read'],
      },
      implied: { 'content:write': ['menus:manage', 'media:write'] },
      released: [['content:write', 'menus:manage']],
    }
    const check = (change: Partial<ScopesInput>) =>
      describeViolations(checkScopes({ ...base, ...change }))

    it('accepts operations that ask for their pinned scopes, and implications along the categories', () => {
      expect(check({})).toEqual([])
    })

    it('reports a scope with no category, a category of no scope, and a fine scope of no broad one', () => {
      expect(
        check({
          scopes: [...base.scopes, 'webhooks:manage'],
          categories: {
            ...base.categories,
            'media:write': { kind: 'fine', of: 'content:publish' },
            'site:owner': { kind: 'standalone' },
          },
        }),
      ).toEqual([
        'scopes.ts: [scopes/uncategorized] webhooks:manage has no category: name it broad, standalone, or fine with the broad scope it belongs to.',
        'scopes.ts: [scopes/parent] media:write belongs to content:publish, which is no broad scope.',
        'scopes.ts: [scopes/gone] site:owner has a category, but SCOPES lacks it.',
        'scopes.ts: [scopes/cross-primitive] content:write implies media:write, which belongs to content:publish.',
        'scopes.ts: [scopes/orphan] media:write is not implied by content:publish: a token made before it could not do what it did.',
      ])
    })

    it('reports an operation, a read too, whose scopes differ from its pin, have none, or name no scope', () => {
      expect(
        check({
          specs: [
            { name: 'set_menu', scopes: ['content:write'] },
            { name: 'unpublish', scopes: ['content:publish', 'menus:manage'] },
            { name: 'get_menu', scopes: [] },
            { name: 'delete_menu', scopes: ['menus:manage', 'menus:admin'] },
          ],
          pinned: { ...base.pinned, gone: ['content:read'] },
        }),
      ).toEqual([
        'specs.ts: [scopes/scopes] set_menu asks for content:write, but its pinned scopes are menus:manage.',
        'specs.ts: [scopes/scopes] unpublish asks for content:publish, menus:manage, but its pinned scopes are content:publish.',
        'specs.ts: [scopes/scopes] get_menu asks for nothing, but its pinned scopes are content:read.',
        'specs.ts: [scopes/unknown-scope] delete_menu asks for menus:admin, which is no scope.',
        'specs.ts: [scopes/unpinned] delete_menu has no pinned scopes: pin the exact scopes it asks for.',
        'specs.ts: [scopes/pinned-gone] gone is pinned, but no operation has that name.',
      ])
    })

    it('reports a broad scope asked beside a fine scope it implies, even when pinned', () => {
      expect(
        check({
          specs: [{ name: 'set_menu', scopes: ['content:write', 'menus:manage'] }],
          pinned: { set_menu: ['content:write', 'menus:manage'] },
        }),
      ).toEqual([
        'specs.ts: [scopes/broad] set_menu asks for content:write beside menus:manage: ask only for menus:manage, which content:write implies.',
      ])
    })

    it('reports an implication from a fine scope, to a broad one, of an unknown scope, or round', () => {
      expect(
        check({
          implied: {
            'content:write': ['menus:manage', 'media:write', 'content:read', 'menus:admin'],
            'menus:manage': ['content:write', 'media:write'],
          },
        }),
      ).toEqual([
        'scopes.ts: [scopes/direction] content:write implies content:read: only a broad scope implies, and only a fine scope is implied.',
        'scopes.ts: [scopes/unknown-endpoint] content:write implies menus:admin: menus:admin has no category.',
        'scopes.ts: [scopes/direction] menus:manage implies content:write: only a broad scope implies, and only a fine scope is implied.',
        'scopes.ts: [scopes/direction] menus:manage implies media:write: only a broad scope implies, and only a fine scope is implied.',
        'scopes.ts: [scopes/cycle] content:write → menus:manage → content:write: an implication goes round.',
      ])
    })

    it('reports a released implication removed, and a fine scope its broad scope no longer implies', () => {
      expect(check({ implied: { 'content:write': ['media:write'] } })).toEqual([
        'scopes.ts: [scopes/orphan] menus:manage is not implied by content:write: a token made before it could not do what it did.',
        'scopes.ts: [scopes/implication-removed] content:write no longer implies menus:manage, which a released version did: a token holding content:write would lose it. Put it back.',
      ])
    })
  })
})
