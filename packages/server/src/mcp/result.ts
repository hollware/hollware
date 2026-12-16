import { HollwareError, type Operation, type OperationName } from '@hollware/core'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { OUTPUT_CAP_BYTES } from '../limits.ts'

export interface Answer {
  readonly output: Record<string, unknown>
  readonly outcome: string
  readonly isError: boolean
}

export function answerOf(spec: Operation, output: Record<string, unknown>): Answer {
  const outcome = String(output['outcome'])
  const isError = Object.entries(spec.outcomes).some(
    ([name, info]) => name === outcome && info.isError,
  )
  return { output, outcome, isError }
}

export function readAnswer(spec: Operation, value: unknown): Answer {
  const parsed = spec.output.safeParse(value)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    throw new TypeError(
      `${spec.name} answered something that is not an output of its spec: ${issues.join('; ')}`,
    )
  }
  return answerOf(spec, parsed.data)
}

const encoder = new TextEncoder()

const OUTPUT_TOO_LARGE_FIX = {
  approve_review:
    'The operation ran and its change may have been applied: read the review with list_reviews before you repeat it.',
  comment_review:
    'The operation ran and its comment may have been added: read the review with list_reviews before you repeat it.',
  content_stats: 'Ask for less: pass a smaller limit.',
  create_draft:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  describe_site:
    'The description of the site does not fit in one answer. Document fewer collections, components and contracts, or shorten their descriptions.',
  get_entry:
    'Ask for one format at a time with formats: markdown, document or html, instead of several together.',
  get_translations:
    'The translations do not fit in one answer. Read each one with get_entry instead.',
  list_entries:
    'Ask for less: pass a smaller limit, or narrow the list with locale, tag or status.',
  list_reviews: 'Ask for less: pass a smaller limit.',
  list_assets: 'Ask for less: pass a smaller limit.',
  get_asset: 'Nothing to ask for less of: the answer is one asset. Try again.',
  update_asset: 'Nothing to ask for less of: the answer is one asset. Try again.',
  schedule_unpublish:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  list_backups: 'Nothing to ask for less of: the answer is a list of dates. Try again.',
  create_changeset:
    'The operation ran and the ChangeSet may have been opened: list them with list_changesets before you repeat it.',
  get_changeset:
    'Ask for less: pass a smaller limit and the nextCursor of a page for the next, or one entry at a time with item.',
  list_changesets: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  abandon_changeset:
    'The operation ran and the ChangeSet may have been abandoned: read it with get_changeset before you repeat it.',
  port_change:
    'The operation ran and the change may have been carried: read the ChangeSet with get_changeset before you repeat it.',
  compare_content_versions:
    'Ask for less: pass a smaller limit, a locale or only, and the nextCursor of a page for the next.',
  compare_translation:
    'The sections of the source are too many to list: read the outline of the source with get_entry instead.',
  list_releases: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  get_release: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  get_operation:
    'What the operation answered does not fit in one answer: read what it changed with the read operations instead.',
  cancel_operation:
    'The answer of the cancellation does not fit in one answer: read the operation with get_operation instead.',
  list_operations: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  list_grants:
    'Ask for the active grants only, with state active, or revoke the grants no one uses.',
  revoke_grant: 'The grant is revoked: read it with list_grants.',
  record_evidence:
    'The evidence may have been recorded: read it with list_evidence before you repeat it, or repeat it with the same idempotencyKey.',
  list_evidence: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  rollback_release:
    'The operation ran and the site may have gone back: read list_releases before you repeat it, or repeat it with the same idempotencyKey.',
  rebase_changeset:
    'The operation ran and the ChangeSet may have been rebased: read it with get_changeset and conflicts before you repeat it, or repeat it with the same idempotencyKey.',
  resolve_item:
    'The operation ran and the entry may have been resolved: read it with get_changeset and item before you repeat it, or repeat it with the same idempotencyKey.',
  activate_changeset:
    'The operation ran and the ChangeSet may have gone live: read it with get_changeset before you repeat it, or repeat it with the same idempotencyKey.',
  preview_changeset: 'Nothing to ask for less of: the answer is one link. Ask for it again.',
  preview_entry: 'Nothing to ask for less of: the answer is one link. Ask for it again.',
  move_entry:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  list_redirects: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  list_revisions: 'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  get_review:
    'The review does not fit in one answer: ask for one of its entries at a time with entryId.',
  get_revision:
    'The revision is larger than one answer holds: read the entry with get_entry, or its Markdown from an export.',
  restore_revision:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  upload_asset:
    'The operation ran and the image may have been kept: list the images with list_assets before you upload it again.',
  request_upload:
    'The operation ran and the upload may have started: repeat it with the same idempotencyKey, or request another.',
  complete_upload:
    'The operation ran and the file may have been kept: list the images with list_assets before you complete it again.',
  publish:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  request_changes:
    'The operation ran and its change may have been applied: read the review with list_reviews before you repeat it.',
  reject_review:
    'The operation ran and its change may have been applied: read the review with list_reviews before you repeat it.',
  request_review:
    'The operation ran and its review may have been asked: read it with list_reviews before you repeat it.',
  search: 'Ask for less: pass a smaller limit.',
  unpublish:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  update_draft:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  update_section:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  insert_section:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  move_section:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  delete_section:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  update_fields:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  create_site:
    'The site was made and holds little: read it with get_structure from a token of that site.',
  delete_site: 'Nothing to ask for less of: the answer is a count. Try again.',
  delete_entry:
    'The operation ran and its change may have been applied: list the trash with list_entries and trashed before you repeat it.',
  restore_entry:
    'The operation ran and its change may have been applied: read the entry with get_entry before you repeat it.',
  make_webhook_secret: 'Nothing to ask for less of: the answer is one secret. Try again.',
  get_analytics: 'Nothing to ask for less of: the answer is one connection. Try again.',
  connect_analytics: 'Nothing to ask for less of: the answer is an outcome. Try again.',
  disconnect_analytics: 'Nothing to ask for less of: the answer is an outcome. Try again.',
  get_structure:
    'The structure does not fit in one answer: read the collections with describe_site instead, and change them one at a time with set_collection.',
  restore_site: 'Nothing to ask for less of: the answer is an outcome. Try again.',
  enable_content_versions:
    'Too many problems for one answer: fix the first ones and enable the versions again.',
  create_content_version:
    'Too many problems for one answer: fix the first ones and add the version again.',
  update_content_version:
    'Too many problems for one answer: fix the first ones and change the version again.',
  delete_content_version:
    'Too many problems for one answer: fix the first ones and delete the version again.',
  restore_content_version:
    'The operation ran and the version may have gone back: read its entries before you repeat it, or repeat it with the same idempotencyKey.',
  set_content_version_alias:
    'Too many problems for one answer: fix the first ones and point the alias again.',
  set_menu: 'Too many problems for one answer: fix the first ones and set the menu again.',
  delete_menu: 'Nothing to ask for less of: the answer is an outcome. Try again.',
  set_recipe: 'Too many problems for one answer: fix the first ones and set the recipe again.',
  delete_recipe:
    'Too many entries name the recipe for one answer: name another recipe in some first.',
  get_recipe: 'The recipe does not fit in one answer: keep fewer nodes.',
  set_layout: 'Too many problems for one answer: fix the first ones and set the layout again.',
  set_block_type:
    'Too many problems or entries for one answer: fix the first problems, or migrate the first entries, and set the block type again.',
  delete_block_type:
    'Too many entries hold its blocks for one answer: take the block out of some first.',
  get_block_type: 'The block type does not fit in one answer: keep a smaller schema.',
  migrate_blocks: 'Too many conflicts for one answer: migrate fewer entries at a time.',
  list_asset_usages:
    'Ask for less: pass a smaller limit, and the nextCursor of a page for the next.',
  get_menu: 'The menu does not fit in one answer: read it in another locale, or keep fewer items.',
  set_collection:
    'Too many problems for one answer: fix the first ones and send the collection again.',
  update_site:
    'Too many problems for one answer: fix the first ones, or change one collection at a time with set_collection.',
  validate:
    'The verdict lists more problems than fit in one answer. Fix the first ones and validate again.',
} as const satisfies Record<OperationName, string>

export function answerResult(spec: Operation, answer: Answer): CallToolResult {
  const text = JSON.stringify(answer.output)
  const bytes = encoder.encode(text).length
  if (bytes > OUTPUT_CAP_BYTES) {
    throw new HollwareError(
      'output_too_large',
      `The answer of ${spec.name} is ${bytes} bytes, over the cap of ${OUTPUT_CAP_BYTES} bytes.`,
      OUTPUT_TOO_LARGE_FIX[spec.name],
    )
  }
  return {
    content: [{ type: 'text', text }],
    structuredContent: answer.output,
    isError: answer.isError,
  }
}

export function errorResult(error: HollwareError): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ code: error.code, message: error.message, fix: error.fix }),
      },
    ],
    isError: true,
  }
}
