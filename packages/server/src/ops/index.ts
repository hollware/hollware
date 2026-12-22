import { previewEntry } from './preview-entry.ts'
import { connectAnalytics, disconnectAnalytics, getAnalytics } from './analytics.ts'
import { listAssetUsages } from './asset-usages.ts'
import { getAsset, listAssets, updateAsset, uploadAsset } from './assets.ts'
import { completeUpload, requestUpload } from './uploads.ts'
import { cancelOperation } from './cancel.ts'
import { listBackups } from './backups.ts'
import { activateChangeset } from './changeset-activate.ts'
import { getRelease, listReleases, rollbackRelease } from './releases.ts'
import {
  abandonChangeset,
  createChangeset,
  getChangeset,
  listChangesets,
  previewChangeset,
} from './changesets.ts'
import { contentStats } from './content-stats.ts'
import { compareContentVersions } from './content-version-compare.ts'
import { compareTranslation } from './translation-compare.ts'
import { deleteContentVersion, restoreContentVersion } from './content-version-delete.ts'
import {
  createContentVersion,
  setContentVersionAlias,
  updateContentVersion,
} from './content-versions.ts'
import { createDraft } from './create-draft.ts'
import { describeSite } from './describe-site.ts'
import { getEntry } from './get-entry.ts'
import { getTranslations } from './get-translations.ts'
import { getRevision, listRevisions, restoreRevision } from './history.ts'
import { listEntries } from './list-entries.ts'
import { deleteMenu, getMenu, setMenu } from './menus.ts'
import { moveEntry } from './move.ts'
import { deleteRecipe, getRecipe, setLayout, setRecipe } from './recipes.ts'
import { deleteBlockType, getBlockType, setBlockType } from './block-types.ts'
import { migrateBlocks } from './block-migrations.ts'
import { getOperation, listOperations } from './operations.ts'
import { listEvidence, recordEvidence } from './evidence.ts'
import { listGrants, revokeGrant } from './grants.ts'
import { listRedirects } from './redirects.ts'
import { scheduleUnpublish } from './schedule-unpublish.ts'
import { search } from './search.ts'
import {
  createSite,
  deleteSite,
  enableContentVersions,
  getStructure,
  makeWebhookSecret,
  restoreSite,
  setCollection,
  updateSite,
} from './structure.ts'
import { publish } from './publish.ts'
import { portChange } from './port.ts'
import { rebaseChangeset } from './rebase.ts'
import { resolveItem } from './resolve-item.ts'
import {
  approveReview,
  commentReview,
  getReview,
  listReviews,
  rejectReview,
  requestChanges,
  requestReview,
} from './reviews.ts'
import { deleteEntry, restoreEntry } from './trash.ts'
import { unpublish } from './unpublish.ts'
import { updateDraft } from './update-draft.ts'
import { validate } from './validate.ts'
import { deleteSection, insertSection, moveSection, updateFields, updateSection } from './units.ts'
import { defineHandlers, type Handlers } from './types.ts'

export const allHandlers = (): Handlers =>
  defineHandlers({
    list_evidence: listEvidence,
    record_evidence: recordEvidence,
    rollback_release: rollbackRelease,
    list_releases: listReleases,
    get_release: getRelease,
    abandon_changeset: abandonChangeset,
    activate_changeset: activateChangeset,
    approve_review: approveReview,
    comment_review: commentReview,
    connect_analytics: connectAnalytics,
    content_stats: contentStats,
    create_changeset: createChangeset,
    create_draft: createDraft,
    create_site: createSite,
    delete_entry: deleteEntry,
    delete_menu: deleteMenu,
    delete_recipe: deleteRecipe,
    delete_section: deleteSection,
    delete_site: deleteSite,
    describe_site: describeSite,
    disconnect_analytics: disconnectAnalytics,
    get_analytics: getAnalytics,
    get_asset: getAsset,
    get_changeset: getChangeset,
    update_asset: updateAsset,
    get_entry: getEntry,
    get_menu: getMenu,
    get_recipe: getRecipe,
    get_block_type: getBlockType,
    get_operation: getOperation,
    cancel_operation: cancelOperation,
    get_review: getReview,
    get_revision: getRevision,
    get_structure: getStructure,
    enable_content_versions: enableContentVersions,
    create_content_version: createContentVersion,
    update_content_version: updateContentVersion,
    set_content_version_alias: setContentVersionAlias,
    delete_content_version: deleteContentVersion,
    compare_content_versions: compareContentVersions,
    compare_translation: compareTranslation,
    restore_content_version: restoreContentVersion,
    get_translations: getTranslations,
    insert_section: insertSection,
    list_asset_usages: listAssetUsages,
    list_assets: listAssets,
    list_backups: listBackups,
    list_changesets: listChangesets,
    list_entries: listEntries,
    list_operations: listOperations,
    list_grants: listGrants,
    revoke_grant: revokeGrant,
    list_redirects: listRedirects,
    schedule_unpublish: scheduleUnpublish,
    search,
    list_reviews: listReviews,
    list_revisions: listRevisions,
    make_webhook_secret: makeWebhookSecret,
    move_entry: moveEntry,
    move_section: moveSection,
    port_change: portChange,
    preview_changeset: previewChangeset,
    preview_entry: previewEntry,
    publish,
    rebase_changeset: rebaseChangeset,
    resolve_item: resolveItem,
    request_changes: requestChanges,
    reject_review: rejectReview,
    request_review: requestReview,
    restore_entry: restoreEntry,
    restore_revision: restoreRevision,
    restore_site: restoreSite,
    set_collection: setCollection,
    set_menu: setMenu,
    set_recipe: setRecipe,
    set_layout: setLayout,
    set_block_type: setBlockType,
    delete_block_type: deleteBlockType,
    migrate_blocks: migrateBlocks,
    unpublish,
    update_site: updateSite,
    update_draft: updateDraft,
    update_fields: updateFields,
    update_section: updateSection,
    upload_asset: uploadAsset,
    request_upload: requestUpload,
    complete_upload: completeUpload,
    validate,
  })
