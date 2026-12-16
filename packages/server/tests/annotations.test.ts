import { OPERATIONS } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { annotationsOf, EFFECT_ANNOTATIONS } from '../src/mcp/annotations.ts'

describe('MCP hints', () => {
  it('follow from the effect, closed-world', () => {
    expect(EFFECT_ANNOTATIONS).toEqual({
      read: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      edit: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      write: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      destructive: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    })
  })

  it('give the read operations read-only hints, and unpublish, the trash of an entry and the changes of structure destructive ones', () => {
    const hints = Object.fromEntries(
      OPERATIONS.map((operation) => [
        operation.name,
        EFFECT_ANNOTATIONS[operation.effect].readOnlyHint
          ? 'read-only'
          : EFFECT_ANNOTATIONS[operation.effect].destructiveHint
            ? 'destructive'
            : 'changes',
      ]),
    )
    expect(hints).toEqual({
      approve_review: 'changes',
      comment_review: 'changes',
      connect_analytics: 'changes',
      compare_content_versions: 'read-only',
      compare_translation: 'read-only',
      content_stats: 'read-only',
      create_draft: 'changes',
      create_site: 'changes',
      delete_entry: 'destructive',
      delete_site: 'destructive',
      describe_site: 'read-only',
      disconnect_analytics: 'changes',
      get_analytics: 'read-only',
      get_asset: 'read-only',
      update_asset: 'changes',
      enable_content_versions: 'changes',
      create_content_version: 'changes',
      update_content_version: 'changes',
      set_content_version_alias: 'destructive',
      delete_content_version: 'destructive',
      restore_content_version: 'changes',
      set_menu: 'changes',
      delete_menu: 'destructive',
      get_menu: 'read-only',
      set_recipe: 'changes',
      delete_recipe: 'destructive',
      get_recipe: 'read-only',
      set_layout: 'changes',
      set_block_type: 'changes',
      delete_block_type: 'destructive',
      get_block_type: 'read-only',
      migrate_blocks: 'changes',
      get_entry: 'read-only',
      get_operation: 'read-only',
      cancel_operation: 'destructive',
      get_review: 'read-only',
      get_revision: 'read-only',
      get_structure: 'read-only',
      get_translations: 'read-only',
      list_asset_usages: 'read-only',
      list_assets: 'read-only',
      list_backups: 'read-only',
      list_changesets: 'read-only',
      get_changeset: 'read-only',
      list_releases: 'read-only',
      get_release: 'read-only',
      rollback_release: 'changes',
      create_changeset: 'changes',
      abandon_changeset: 'changes',
      activate_changeset: 'changes',
      list_entries: 'read-only',
      list_evidence: 'read-only',
      list_operations: 'read-only',
      list_grants: 'read-only',
      revoke_grant: 'changes',
      list_redirects: 'read-only',
      list_reviews: 'read-only',
      list_revisions: 'read-only',
      make_webhook_secret: 'changes',
      move_entry: 'changes',
      preview_changeset: 'changes',
      preview_entry: 'changes',
      publish: 'changes',
      rebase_changeset: 'changes',
      record_evidence: 'changes',
      resolve_item: 'changes',
      port_change: 'changes',
      request_changes: 'changes',
      reject_review: 'changes',
      request_review: 'changes',
      restore_entry: 'changes',
      restore_revision: 'changes',
      restore_site: 'changes',
      schedule_unpublish: 'destructive',
      search: 'read-only',
      set_collection: 'destructive',
      unpublish: 'destructive',
      update_draft: 'changes',
      update_fields: 'changes',
      update_section: 'changes',
      delete_section: 'changes',
      insert_section: 'changes',
      move_section: 'changes',
      update_site: 'destructive',
      upload_asset: 'changes',
      request_upload: 'changes',
      complete_upload: 'changes',
      validate: 'read-only',
    })
  })

  it('are open-world for the tools that ask an analytics provider or download a url, and for no other', () => {
    const open = OPERATIONS.filter(
      (operation) => annotationsOf(operation.name, operation.effect).openWorldHint,
    ).map((operation) => operation.name)

    expect(open).toEqual(['connect_analytics', 'content_stats', 'upload_asset'])
    expect(annotationsOf('content_stats', 'read')).toEqual({
      ...EFFECT_ANNOTATIONS.read,
      openWorldHint: true,
    })
  })
})
