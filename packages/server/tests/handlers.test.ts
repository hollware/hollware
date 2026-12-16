import { describe, expect, it } from 'vite-plus/test'

import { defineHandlers, type Handlers, type OperationHandler } from '../src/ops/types.ts'

const notYet = (): Promise<never> => Promise.reject(new Error('implemented in WP7'))

const handlers: Handlers = {
  activate_changeset: notYet,
  record_evidence: notYet,
  list_evidence: notYet,
  rebase_changeset: notYet,
  resolve_item: notYet,
  port_change: notYet,
  get_release: notYet,
  get_operation: notYet,
  cancel_operation: notYet,
  list_operations: notYet,
  list_grants: notYet,
  revoke_grant: notYet,
  list_releases: notYet,
  rollback_release: notYet,
  approve_review: notYet,
  preview_changeset: notYet,
  preview_entry: notYet,
  comment_review: notYet,
  connect_analytics: notYet,
  compare_content_versions: notYet,
  compare_translation: notYet,
  content_stats: notYet,
  disconnect_analytics: notYet,
  get_analytics: notYet,
  create_draft: notYet,
  create_site: notYet,
  delete_entry: notYet,
  delete_site: notYet,
  describe_site: notYet,
  get_entry: notYet,
  get_review: notYet,
  get_structure: notYet,
  get_translations: notYet,
  list_entries: notYet,
  search: notYet,
  list_reviews: notYet,
  make_webhook_secret: notYet,
  upload_asset: notYet,
  request_upload: notYet,
  complete_upload: notYet,
  list_asset_usages: notYet,
  list_assets: notYet,
  get_asset: notYet,
  update_asset: notYet,
  list_revisions: notYet,
  move_entry: notYet,
  list_backups: notYet,
  create_changeset: notYet,
  get_changeset: notYet,
  list_changesets: notYet,
  abandon_changeset: notYet,
  list_redirects: notYet,
  schedule_unpublish: notYet,
  get_revision: notYet,
  restore_revision: notYet,
  publish: notYet,
  request_changes: notYet,
  reject_review: notYet,
  request_review: notYet,
  restore_entry: notYet,
  restore_site: notYet,
  set_collection: notYet,
  enable_content_versions: notYet,
  create_content_version: notYet,
  update_content_version: notYet,
  set_content_version_alias: notYet,
  delete_content_version: notYet,
  restore_content_version: notYet,
  set_menu: notYet,
  delete_menu: notYet,
  get_menu: notYet,
  set_recipe: notYet,
  delete_recipe: notYet,
  get_recipe: notYet,
  set_layout: notYet,
  set_block_type: notYet,
  delete_block_type: notYet,
  get_block_type: notYet,
  migrate_blocks: notYet,
  unpublish: notYet,
  update_draft: notYet,
  update_section: notYet,
  insert_section: notYet,
  move_section: notYet,
  delete_section: notYet,
  update_fields: notYet,
  update_site: notYet,
  validate: notYet,
}

describe('the handler table', () => {
  it('pairs one handler with each operation, and nothing else', () => {
    expect(defineHandlers(handlers)).toBe(handlers)
    const { validate, ...missingOne } = handlers
    expect(validate).toBe(handlers.validate)
    // @ts-expect-error -- `validate` has no handler.
    defineHandlers(missingOne)
    // @ts-expect-error -- `purge_entry` is no operation.
    defineHandlers({ ...handlers, purge_entry: notYet })
  })

  it('types a handler with the input and output of its spec', () => {
    const describe: OperationHandler<'describe_site'> = async (input, context) => {
      expect(input).toEqual({})
      return {
        outcome: 'ok',
        site: {
          key: context.site.key,
          locales: [...context.site.locales],
          defaultLocale: context.site.defaultLocale,
          url: context.site.url,
          styleGuide: context.site.styleGuide,
          contracts: [],
          collections: [],
          menus: [],
        },
      }
    }
    expect(typeof describe).toBe('function')
  })
})
