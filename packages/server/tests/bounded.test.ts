import { OPERATION_NAMES } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { BOUNDED_OPERATIONS } from '../src/boundary.ts'
import { pathIn, scrub } from '../src/bounded.ts'

const NAMES: readonly string[] = OPERATION_NAMES

const ALLOWED = [
  'abandon_changeset',
  'create_changeset',
  'create_draft',
  'delete_section',
  'describe_site',
  'get_changeset',
  'get_entry',
  'insert_section',
  'list_entries',
  'move_entry',
  'move_section',
  'request_review',
  'search',
  'update_draft',
  'update_fields',
  'update_section',
  'validate',
]

const DENIED = [
  'activate_changeset',
  'approve_review',
  'cancel_operation',
  'comment_review',
  'compare_content_versions',
  'compare_translation',
  'complete_upload',
  'connect_analytics',
  'content_stats',
  'create_content_version',
  'create_site',
  'delete_block_type',
  'delete_content_version',
  'delete_entry',
  'delete_menu',
  'delete_recipe',
  'delete_site',
  'disconnect_analytics',
  'enable_content_versions',
  'get_analytics',
  'get_asset',
  'get_block_type',
  'get_menu',
  'get_operation',
  'get_recipe',
  'get_release',
  'get_review',
  'get_revision',
  'get_structure',
  'get_translations',
  'list_asset_usages',
  'list_assets',
  'list_backups',
  'list_changesets',
  'list_evidence',
  'list_grants',
  'list_operations',
  'list_redirects',
  'list_releases',
  'list_reviews',
  'list_revisions',
  'make_webhook_secret',
  'migrate_blocks',
  'port_change',
  'preview_changeset',
  'preview_entry',
  'publish',
  'rebase_changeset',
  'record_evidence',
  'reject_review',
  'request_changes',
  'request_upload',
  'resolve_item',
  'restore_content_version',
  'restore_entry',
  'restore_revision',
  'restore_site',
  'revoke_grant',
  'rollback_release',
  'schedule_unpublish',
  'set_block_type',
  'set_collection',
  'set_content_version_alias',
  'set_layout',
  'set_menu',
  'set_recipe',
  'unpublish',
  'update_asset',
  'update_content_version',
  'update_site',
  'upload_asset',
]

const BOUNDS = { collections: ['guides'], paths: ['handbook'], changeset: null }

const entry = (collection: string, slugPath: string) => ({
  id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
  collection,
  slugPath,
})

describe('the operations of a bounded token', () => {
  it('allows the operations pinned here and denies every other one by name', () => {
    expect([...BOUNDED_OPERATIONS].toSorted()).toEqual(ALLOWED)
    expect(NAMES.filter((name) => ALLOWED.includes(name) === DENIED.includes(name))).toEqual([])
    expect(DENIED.filter((name) => !NAMES.includes(name))).toEqual([])
  })
})

describe('the bounds of a token', () => {
  it('reach a path and every path under it, and no path that only starts like it', () => {
    expect(
      ['handbook', 'handbook/setup', 'handbook-2', 'other/handbook', ''].map((path) =>
        pathIn(BOUNDS, path),
      ),
    ).toEqual([true, true, false, false, false])
  })

  it('leave out of a list what lies outside, by itself or as the entry of an item', () => {
    expect(
      scrub(BOUNDS, {
        entries: [
          entry('guides', 'handbook/a'),
          entry('guides', 'other'),
          entry('blog', 'handbook'),
        ],
        results: [{ entry: entry('guides', 'handbook') }, { entry: entry('guides@2', 'secret') }],
      }),
    ).toEqual({
      entries: [entry('guides', 'handbook/a')],
      results: [{ entry: entry('guides', 'handbook') }],
    })
  })

  it('refuse an answer that names an entry outside them anywhere else', () => {
    expect(() =>
      scrub(BOUNDS, { outcome: 'ok', port: { from: { entry: entry('guides', 'other') } } }),
    ).toThrow(
      'This token reaches only entries of guides under handbook, by the operations made for it.',
    )
  })
})
