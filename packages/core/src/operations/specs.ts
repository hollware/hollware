import * as z from 'zod'
import {
  acknowledgedWarning,
  activationBase,
  changeset,
  changesetId,
  changesetReview,
  changesetStatus,
  collectionName,
  conflict,
  contentVersion,
  sectionChanges,
  sectionId,
  servedVersion,
  unitHash,
  entryId,
  entryStatus,
  entrySummary,
  referrers,
  idempotencyKey,
  grantId,
  grantSummary,
  operationReceipt,
  operationSummary,
  operationId,
  runId,
  locale,
  markdown,
  review,
  reviewAction,
  reviewAgent,
  reviewId,
  revisionId,
  revisionSummary,
  reviewComment,
  reviewStatus,
  slug,
  verdict,
  version,
} from './schemas.ts'
import { isSiteKey } from '../config/site-key.ts'
import { ASSET_FORMATS, MAX_ASSET_BYTES } from '../media/index.ts'
import { collectionDefinitionData, siteDefinitionData } from '../structure/definition.ts'
import {
  describeSite,
  getEntry,
  getTranslations,
  listEntries,
  listRedirects,
  redirect,
  search,
} from './reads.ts'
import { changesetEvidence, listEvidence, recordEvidence } from './evidence.ts'
import { defineOperation } from './types.ts'
import { menuName } from '../menus/name.ts'
import { MENU_LIMITS, menuItemId, menuLabel, storedMenuItem } from '../menus/stored.ts'
import { recipeName } from '../recipes.ts'
import {
  BLOCK_LIMITS,
  blockAllowedIn,
  blockLabel,
  blockMigration,
  blockProps,
  blockSlot,
  blockSlotName,
  blockTypeName,
} from '../blocks/stored.ts'
import {
  RECIPE_LIMITS,
  recipeBind,
  recipeLabel,
  recipeNodeId,
  recipeNodeKind,
  storedRecipeNode,
} from '../recipes/stored.ts'

export { describeSite, getEntry, getTranslations, listEntries, listRedirects, search }
export { listEvidence, recordEvidence }

const translatedFrom = z
  .strictObject({
    locale: locale.describe('The locale of the entry of its translation group it translates.'),
    revision: revisionId
      .optional()
      .describe(
        'The revision of that entry it translates, as get_entry gives it; its latest revision when left out.',
      ),
  })
  .optional()

/**
 * The operations of v0.1, specified once. The outcomes and the effect of each one are
 * the table of the v0.1 plan; `tests/operations.test.ts` holds it literally. Inputs are strict
 * objects, so a misspelled field is an error instead of being ignored.
 */

export const createDraft = defineOperation({
  name: 'create_draft',
  title: 'Create a draft',
  description:
    'Creates an entry from a Markdown file and saves it as a draft at version 1. A singleton collection holds one entry per locale: a second one in a locale is refused, so change the one it has with update_draft. Contract errors do not stop the draft: it is saved, and the verdict says what to fix before publishing. It is refused only when it cannot be stored: the file is too large, its frontmatter or syntax does not parse, or the slug or translation is taken. An entry in the trash keeps its slug and translation: the answer is in_trash with that entry, and restore_entry brings it back. Hollware stores the canonical Markdown of Comark, which means what you wrote: keep editing from the markdown of the answer.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    contentVersion,
    locale,
    slug,
    markdown,
    parent: slug
      .optional()
      .describe(
        'In a nested collection, the slug of the entry of the same collection and locale to create it under, as its last child. Refused when that entry does not exist or the new one would be deeper than nesting.maxDepth.',
      ),
    changeset: changesetId
      .optional()
      .describe(
        'Create the entry inside this open ChangeSet: the site does not see it until the ChangeSet goes live, and its contracts read the site as the ChangeSet has it. It goes at the root of a nested collection.',
      ),
    translatedFrom: translatedFrom.describe(
      "For a translation: the entry of its translation group it translates, by locale, and the revision of it. When left out, a translation translates the latest revision of the entry in the site's default locale. compare_translation and translationOutdated tell what changed in that entry since.",
    ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['saved', 'refused', 'in_trash']),
    entry: entrySummary
      .optional()
      .describe('With saved, the new draft; with in_trash, the entry in the trash that holds it.'),
    markdown: markdown
      .optional()
      .describe('With saved, the Markdown stored: the canonical form of the file that was sent.'),
    verdict: verdict.optional(),
    sections: sectionChanges.optional().describe('With saved, the ids of its sections.'),
  }),
  scopes: ['entries:write'],
  effect: 'write',
  outcomes: { saved: { isError: false }, refused: { isError: true }, in_trash: { isError: true } },
})

export const updateDraft = defineOperation({
  name: 'update_draft',
  title: 'Update a draft',
  description:
    'Saves a new revision of an entry from the whole Markdown file, if the entry is still at the version you read; otherwise it answers conflict with the current version, and nothing is saved. A file whose canonical form is the latest revision answers unchanged. Contract errors do not stop the save; the verdict says what to fix. Each section of the body keeps its id when it is the same section, moved, renamed or edited: sections says which kept theirs. Hollware stores the canonical Markdown of Comark, which means what you wrote: keep editing from the markdown of the answer.',
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    version,
    markdown,
    strictSections: z
      .boolean()
      .optional()
      .describe(
        'Save nothing when a section is about as like two of the sections before as either: the answer is ambiguous, with them in sections.',
      ),
    changeset: changesetId
      .optional()
      .describe(
        'Save the revision inside this open ChangeSet, at the version get_entry with changeset gave: the site keeps what it has until the ChangeSet goes live.',
      ),
    translatedFrom: translatedFrom.describe(
      'For a translation: the revision of the entry of its translation group it now translates, such as the one compare_translation compared against once the changes are carried over. A file the same as the latest revision is saved again when translatedFrom names another revision. When left out, the new revision translates what the one before did.',
    ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['saved', 'unchanged', 'conflict', 'not_found', 'refused', 'ambiguous']),
    entry: entrySummary.optional(),
    markdown: markdown
      .optional()
      .describe(
        'With saved or unchanged, the Markdown stored: the canonical form of the file that was sent.',
      ),
    verdict: verdict.optional(),
    conflict: conflict.optional(),
    sections: sectionChanges
      .optional()
      .describe('With saved, the ids of its sections; with ambiguous, only what was ambiguous.'),
  }),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: {
    saved: { isError: false },
    unchanged: { isError: false },
    conflict: { isError: true },
    not_found: { isError: true },
    refused: { isError: true },
    ambiguous: { isError: true },
  },
})

export const listRevisions = defineOperation({
  name: 'list_revisions',
  title: 'List the revisions of an entry',
  description:
    'Lists every revision of an entry, newest first: who wrote it and how, when, its title, what the contracts said, and whether it is the latest, the one the site shows, or was ever published. Read one with get_revision; go back to one with restore_revision. Pass the nextCursor of an answer as cursor to get the next page.',
  input: z.strictObject({
    id: entryId,
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    revisions: z.array(revisionSummary).optional(),
    nextCursor: z.string().nullable().optional().describe('The cursor of the next page, or null.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const getRevision = defineOperation({
  name: 'get_revision',
  title: 'Get a revision of an entry',
  description:
    'Gets one revision of an entry by its id, as list_revisions names it: the whole Markdown file it held, and who wrote it and when. Compare it with the latest revision of get_entry to see what changed.',
  input: z.strictObject({ id: revisionId }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    revision: revisionSummary.extend({ markdown }).optional(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const restoreRevision = defineOperation({
  name: 'restore_revision',
  title: 'Go back to a revision',
  description:
    "Saves an earlier revision's Markdown as a new revision of the entry, if the entry is still at the version you read: nothing is deleted, and the history keeps every revision, the restored one included. It is a draft until it is published, as any change. Answers as update_draft does; unchanged when the latest revision already holds that Markdown.",
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    version,
    revision: revisionId.describe('The revision to go back to, of this entry.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['saved', 'unchanged', 'conflict', 'not_found', 'refused', 'ambiguous']),
    entry: entrySummary.optional(),
    verdict: verdict.optional(),
    conflict: conflict.optional(),
    sections: sectionChanges.optional().describe('With saved, the ids of its sections.'),
  }),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: {
    saved: { isError: false },
    unchanged: { isError: false },
    conflict: { isError: true },
    not_found: { isError: true },
    refused: { isError: true },
    ambiguous: { isError: true },
  },
})

export const validate = defineOperation({
  name: 'validate',
  title: 'Validate a Markdown file',
  description:
    'Checks a Markdown file against every contract of the collection, as publish would, without saving anything: the verdict lists each problem with its fix. Without id the file is checked as a new entry, so a slug or a translation group another entry holds is an error; with id, as a change to that entry.',
  input: z.strictObject({
    collection: collectionName,
    contentVersion,
    locale,
    slug,
    markdown,
    id: entryId
      .optional()
      .describe(
        'The entry the file would change, as update_draft would: its own slug and translation group are not taken. Leave it out for a file create_draft would make.',
      ),
    changeset: changesetId
      .optional()
      .describe(
        'Check it on the site as this ChangeSet has it: the entries it creates or changes count as published, since they go live with it.',
      ),
  }),
  output: z.object({ outcome: z.enum(['ok']), verdict }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const publish = defineOperation({
  name: 'publish',
  title: 'Publish an entry',
  description:
    'Publishes the latest revision of an entry, if the entry is still at the version you read, and with group, other entries in the same step. It is blocked while the contracts report errors. Warnings have to be acknowledged: an answer of needs_acknowledgement lists them, and publish again with them in acknowledgeWarnings. Publish entries that link to each other as one group. Without content:publish, the same checks run and the answer is pending_review: a person who may publish approves the revision, with its group, or asks for changes, and a new revision of any of them cancels the request. A review is for now: never with publishAt. With publishAt, the entry and its group are checked now and published together at that time.',
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    version,
    acknowledgeWarnings: z
      .array(acknowledgedWarning)
      .default([])
      .describe('The warnings you accept, as needs_acknowledgement listed them.'),
    group: z
      .array(z.strictObject({ id: entryId, version }))
      .max(99)
      .default([])
      .describe(
        'Other entries to publish in the same step, each with the version you read: all of them are published, or none. A link between two of them counts as published, and an acknowledged warning holds for every entry that reports it.',
      ),
    publishAt: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        'Publish at this time instead of now, as an ISO 8601 date and time: the entry is checked now and waits as scheduled, and it is published within a minute of the time, if nobody changes it before. With group, every entry of it waits as scheduled and they are published in one step at that time, all of them or none: the translations of a page go live together. An entry already published cannot be scheduled.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
      'published',
      'scheduled',
      'blocked',
      'needs_acknowledgement',
      'pending_review',
      'conflict',
      'not_found',
    ]),
    entry: entrySummary.optional(),
    verdict: verdict.optional(),
    conflict: conflict.optional(),
    review: review
      .optional()
      .describe('With pending_review: the request, as list_reviews shows it.'),
    failedEntry: entryId
      .optional()
      .describe(
        'In a group, the entry that kept the group from being published: blocked, stale, missing, or with a warning to acknowledge.',
      ),
  }),
  scopes: ['entries:write'],
  effect: 'write',
  outcomes: {
    published: { isError: false },
    scheduled: { isError: false },
    blocked: { isError: true },
    needs_acknowledgement: { isError: false },
    pending_review: { isError: false },
    conflict: { isError: true },
    not_found: { isError: true },
  },
})

const linkingMenus = z
  .array(z.object({ name: menuName, item: menuItemId }))
  .optional()
  .describe(
    'With blocked: the items of the menus the site has that link to the entry. Set those menus without the link with set_menu in a ChangeSet, and put it live, first.',
  )

export const unpublish = defineOperation({
  name: 'unpublish',
  title: 'Unpublish an entry',
  description:
    'Takes an entry off the public site and keeps it, with its revisions, as a draft. An entry that is not published stays as it is. When published entries link to it or name it in a reference, their contracts run again as if it were gone: an error answers blocked and a warning needs_acknowledgement, with them in referrers; unpublish again with the warnings in acknowledgeWarnings. An entry a menu of the site links to stays published: blocked, with those items in menus.',
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    acknowledgeWarnings: z
      .array(acknowledgedWarning)
      .default([])
      .describe('The warnings of referrers you accept, as needs_acknowledgement listed them.'),
    changeset: changesetId
      .optional()
      .describe(
        'Unpublish it when this open ChangeSet goes live, not now: inside the ChangeSet it is a draft, and has_children counts the children the ChangeSet has.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
      'unpublished',
      'has_children',
      'blocked',
      'needs_acknowledgement',
      'not_found',
    ]),
    entry: entrySummary.optional(),
    children: z
      .array(entrySummary)
      .optional()
      .describe('With has_children, its published children: unpublish them first.'),
    referrers: referrers.optional(),
    menus: linkingMenus,
  }),
  scopes: ['content:publish'],
  effect: 'destructive',
  outcomes: {
    unpublished: { isError: false },
    has_children: { isError: true },
    blocked: { isError: true },
    needs_acknowledgement: { isError: false },
    not_found: { isError: true },
  },
})

export const moveEntry = defineOperation({
  name: 'move_entry',
  title: 'Move an entry',
  description:
    "Gives an entry another slug, another parent or another place among its siblings, and so another path on the site, if the entry is still at the version you read; it keeps its revisions and its translations, and its children move with it. An entry that was ever published keeps its old slug as a redirect (list_redirects), and a site answers any old path of it or of its descendants with a 301 to the new one. Moving a published entry, its place among siblings included, takes content:publish; the site's pages of it are purged. A slug another entry of the collection and locale holds answers taken, as does moving a published page to a path another route of the site answers; a parent that cannot take it answers invalid_parent, with the reason. A new slug for a published entry that published entries name in a reference by slug, as an error, answers blocked, with them in referrers: a link by path follows the redirect, a reference by slug does not.",
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    version,
    slug: slug.optional().describe('The new slug.'),
    parent: slug
      .nullable()
      .optional()
      .describe(
        'In a nested collection, the slug of its new parent, of the same collection and locale; null moves it to the root.',
      ),
    index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'In a nested collection, its place among the children of its parent, from 0; past the end, it goes last. Without it, an entry that changes parent goes last.',
      ),
    changeset: changesetId
      .optional()
      .describe(
        'Move it inside this open ChangeSet, at the version get_entry with changeset gave: the site keeps its path until the ChangeSet goes live, and the redirect comes then. In a ChangeSet an entry moves without children and without index, and the move takes content:write.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
      'moved',
      'unchanged',
      'taken',
      'invalid_parent',
      'blocked',
      'conflict',
      'not_found',
    ]),
    entry: entrySummary.optional(),
    referrers: referrers.optional(),
    redirect: redirect.optional().describe('With moved, for an entry that was ever published.'),
    reason: z
      .enum(['not_nested', 'missing', 'cycle', 'too_deep', 'unpublished'])
      .optional()
      .describe(
        'With invalid_parent: the collection is flat, the parent does not exist, it is the entry or one of its descendants, the entry and its descendants would be deeper than nesting.maxDepth, or a published entry would go under one that is not published.',
      ),
    conflict: conflict.optional(),
  }),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: {
    moved: { isError: false },
    unchanged: { isError: false },
    taken: { isError: true },
    invalid_parent: { isError: true },
    blocked: { isError: true },
    conflict: { isError: true },
    not_found: { isError: true },
  },
})

export const listBackups = defineOperation({
  name: 'list_backups',
  title: 'List the backups of the site',
  description:
    "Lists the daily backups of the site, newest first: one JSON file a day, made by the cron after 03:00 UTC and kept 30 days in the deployment's R2 bucket BACKUPS, or MEDIA without it, with the definition of the site, the Markdown of every entry, its redirects and the list of its images. Download one at GET /v1/backups/<date> with a token of an owner, or with hollware backup get, which writes it as files, the images included, that hollware import takes back. unavailable without a bucket.",
  input: z.strictObject({}),
  output: z.object({
    outcome: z.enum(['ok', 'unavailable']),
    backups: z
      .array(
        z.object({ date: z.string().describe('YYYY-MM-DD, in UTC.'), bytes: z.number().int() }),
      )
      .optional(),
  }),
  scopes: ['site:owner'],
  effect: 'read',
  outcomes: { ok: { isError: false }, unavailable: { isError: true } },
})

export const scheduleUnpublish = defineOperation({
  name: 'schedule_unpublish',
  title: 'Unpublish an entry at a time',
  description:
    'Takes a published entry off the site at a time, as an ISO 8601 date and time: for an offer, an event or a notice that ends. It stays published until then, and the cron unpublishes it within a minute of the time, in your name, if you may still publish. A time that has passed unpublishes it now; an entry with published children answers has_children and stays published. When published entries link to it or name it in a reference, their contracts run again as if it were gone, now and at its time: an error answers blocked, with them in referrers, and keeps it published; a warning is accepted. An entry a menu of the site links to answers blocked too, with those items in menus. Scheduling again moves the time; unpublishAt null cancels it. get_entry says when, as unpublishAt.',
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    unpublishAt: z.iso
      .datetime({ offset: true })
      .nullable()
      .describe('When to unpublish it, or null to cancel the unpublication it has.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
      'scheduled',
      'unpublished',
      'cancelled',
      'has_children',
      'blocked',
      'not_published',
      'not_found',
    ]),
    entry: entrySummary.optional(),
    children: z
      .array(entrySummary)
      .optional()
      .describe('With has_children, its published children: unpublish them first.'),
    referrers: referrers.optional(),
    menus: linkingMenus,
    unpublishAt: z.string().nullable().optional().describe('With scheduled: the time, in UTC.'),
  }),
  scopes: ['content:publish'],
  effect: 'destructive',
  outcomes: {
    scheduled: { isError: false },
    unpublished: { isError: false },
    cancelled: { isError: false },
    has_children: { isError: true },
    blocked: { isError: true },
    not_published: { isError: true },
    not_found: { isError: true },
  },
})

export const deleteEntry = defineOperation({
  name: 'delete_entry',
  title: 'Move an entry to the trash',
  description:
    'Moves a draft to the trash, if it is still at the version you read: every operation treats it as gone, its pending review is cancelled, and nothing is deleted. It keeps its slug and translation, and restore_entry brings it back as the draft it was. A published or scheduled entry answers published: unpublish it first. An entry with children answers has_children: move them or trash them first.',
  input: z.strictObject({ id: entryId, version, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['trashed', 'published', 'has_children', 'conflict', 'not_found']),
    entry: entrySummary.optional(),
    children: z.array(entrySummary).optional().describe('With has_children, the children it has.'),
    conflict: conflict.optional(),
  }),
  scopes: ['entries:write'],
  effect: 'destructive',
  outcomes: {
    trashed: { isError: false },
    published: { isError: true },
    has_children: { isError: true },
    conflict: { isError: true },
    not_found: { isError: true },
  },
})

export const restoreEntry = defineOperation({
  name: 'restore_entry',
  title: 'Bring an entry back from the trash',
  description:
    'Brings an entry back from the trash as the draft it was, with its revisions, at the next version. An entry that is not in the trash answers not_trashed; one whose parent is in the trash answers parent_in_trash: restore the parent first.',
  input: z.strictObject({ id: entryId, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['restored', 'not_trashed', 'parent_in_trash', 'not_found']),
    entry: entrySummary.optional(),
  }),
  scopes: ['entries:write'],
  effect: 'write',
  outcomes: {
    restored: { isError: false },
    not_trashed: { isError: true },
    parent_in_trash: { isError: true },
    not_found: { isError: true },
  },
})

export const getReview = defineOperation({
  name: 'get_review',
  title: 'Read a review',
  description:
    'Reads one review with every entry it changes: for each, what is published, what is proposed and the unified diff between them, and the comments, those about an entry or its lines included.',
  input: z.strictObject({
    id: reviewId,
    entryId: entryId
      .optional()
      .describe('Only this entry of the review: for a review too large for one answer.'),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    review: review
      .extend({
        comments: z.array(reviewComment).describe('What was said about it, oldest first.'),
        agents: z
          .array(reviewAgent)
          .describe('The agents that review it, as the site declares them, and how far each got.'),
      })
      .optional(),
    items: z
      .array(
        z.object({
          entry: entrySummary,
          action: reviewAction,
          excluded: z.boolean().describe('Whether the approval left this entry as it was.'),
          published: markdown
            .nullable()
            .describe('The Markdown published when the review was asked, or null.'),
          proposed: markdown
            .nullable()
            .describe('The Markdown the review publishes, or null when it unpublishes.'),
          diff: z
            .string()
            .describe('The unified diff from published to proposed, with three lines of context.'),
        }),
      )
      .optional(),
  }),
  scopes: ['review:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const listReviews = defineOperation({
  name: 'list_reviews',
  title: 'List the reviews',
  description:
    'Lists the requests to publish, newest first, with the entry each one is for: the pending ones unless you name another status, and those of one entry when you name it.',
  input: z.strictObject({
    status: reviewStatus.default('pending'),
    limit: z.number().int().min(1).max(100).default(50),
    entryId: entryId.optional().describe('Only the requests for this entry.'),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    reviews: z.array(
      review.extend({
        entry: entrySummary,
        items: z
          .number()
          .int()
          .min(0)
          .describe('How many entries the review changes: get_review shows each one.'),
        comments: z.array(reviewComment).describe('What was said about it, oldest first.'),
        agents: z
          .array(reviewAgent)
          .describe('The agents that review it, as the site declares them, and how far each got.'),
      }),
    ),
  }),
  scopes: ['review:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

const layoutWarnings = z
  .array(
    z.object({
      entry: entryId,
      collection: z.string(),
      contentVersion: servedVersion,
      recipe: z.string(),
      field: z
        .string()
        .nullable()
        .describe('The field the recipe binds that the collection lacks; null: no such recipe.'),
    }),
  )
  .max(20)
  .describe(
    'Entries the site already published whose layout field names a recipe their collection cannot lay out: the change leaves them as they were, and readers get the default recipe of the collection, or no layout. Name another recipe in each.',
  )

const layoutWarningsTruncated = z
  .literal(true)
  .optional()
  .describe('With layoutWarnings: more than the 20 listed.')

const menuLinks = z
  .array(z.object({ menu: menuName, item: menuItemId, entry: entryId }))
  .describe(
    'With blocked: the items of the menus the site would have that link to an entry the ChangeSet or the review does not publish. Set those menus again, or keep the entry published.',
  )

export const approveReview = defineOperation({
  name: 'approve_review',
  title: 'Approve a review',
  description:
    'Publishes what a review asked for, in your name, after the contracts run again as publish runs them: every entry of the review in one step, all or none, but those you exclude. The warnings the request acknowledged count as acknowledged; a new one answers needs_acknowledgement, and you approve again with it in acknowledgeWarnings. An entry it unpublishes that a menu of the site links to answers blocked, with those items in menuLinks. A review of a ChangeSet is approved, not published, for the generation, hash and base you saw: it answers conflict when the ChangeSet or what the site publishes moved since.',
  input: z.strictObject({
    idempotencyKey,
    id: reviewId,
    acknowledgeWarnings: z
      .array(acknowledgedWarning)
      .default([])
      .describe('Warnings you accept besides those the request acknowledged.'),
    exclude: z
      .array(entryId)
      .max(100)
      .default([])
      .describe(
        'Entries of the review to leave as they are: the rest is published or unpublished, and the review is closed for all of them.',
      ),
    override: z
      .boolean()
      .default(false)
      .describe(
        'Approve without the comments of the required agents, which agents_pending asked for. Only an owner (schema:admin) may, and the activity log keeps it.',
      ),
    seen: z
      .strictObject({
        generation: z.number().int().min(0),
        hash: z.string().regex(/^[0-9a-f]{64}$/),
        base: activationBase,
      })
      .optional()
      .describe(
        'For a review of a ChangeSet, and only then: the generation, hash and base get_changeset showed you. The approval names exactly those, and answers conflict once any of them moved.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
      'published',
      'approved',
      'blocked',
      'needs_acknowledgement',
      'agents_pending',
      'conflict',
      'not_pending',
      'not_found',
    ]),
    changesetReview: changesetReview.optional(),
    agents: z
      .array(reviewAgent)
      .optional()
      .describe('With agents_pending: the required agents that have not commented yet.'),
    review: review.optional(),
    entry: entrySummary.optional(),
    verdict: verdict.optional(),
    conflict: conflict.optional(),
    failedEntry: entryId
      .optional()
      .describe(
        'In a review of several entries, the entry that kept it from being approved: blocked, moved since the request, missing, or with a warning to acknowledge.',
      ),
    menuLinks: menuLinks.optional(),
  }),
  scopes: ['content:publish'],
  effect: 'write',
  outcomes: {
    published: { isError: false },
    approved: { isError: false },
    blocked: { isError: true },
    needs_acknowledgement: { isError: false },
    agents_pending: { isError: true },
    conflict: { isError: true },
    not_pending: { isError: true },
    not_found: { isError: true },
  },
})

export const requestReview = defineOperation({
  name: 'request_review',
  title: 'Ask for a review',
  description:
    'Asks a person who may publish to review the latest revision of an entry, after the same checks publish makes, if the entry is still at the version you read. With group and unpublish, one review holds every change, which the reviewer approves as one step. With changeset instead of id and version, it asks for the review of a ChangeSet at its generation. It never publishes, whatever your scopes: the answer is pending_review, or why not (blocked by the contracts or by a menu that would link to an entry the ChangeSet or the review does not publish, warnings to acknowledge, a conflict, such as a menu of the ChangeSet that moved since, a port of the ChangeSet that waits for resolve_item). A new revision of any of its entries cancels the request.',
  input: z.strictObject({
    idempotencyKey,
    id: entryId.optional(),
    version: version.optional(),
    changeset: changesetId.optional().describe('Instead of id and version.'),
    acknowledgeWarnings: z
      .array(acknowledgedWarning)
      .default([])
      .describe('The warnings you accept, as needs_acknowledgement listed them.'),
    group: z
      .array(z.strictObject({ id: entryId, version }))
      .max(99)
      .default([])
      .describe(
        'Other entries to publish in the same review, each with the version you read: the review publishes all of them, or none.',
      ),
    unpublish: z
      .array(z.strictObject({ id: entryId, version }))
      .max(99)
      .default([])
      .describe(
        'Published entries the same review takes off the site, each with the version you read.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
      'pending_review',
      'blocked',
      'needs_acknowledgement',
      'conflict',
      'not_found',
      'unresolved',
    ]),
    entry: entrySummary.optional(),
    verdict: verdict.optional(),
    conflict: conflict.optional(),
    review: review
      .optional()
      .describe(
        'With pending_review: the request, as list_reviews shows it. With conflict: the pending review that already holds failedEntry, when one does.',
      ),
    changesetReview: changesetReview.optional(),
    failedEntry: entryId
      .optional()
      .describe(
        'The entry that kept the review from being asked: blocked, stale, missing, not published, in another pending review, with a warning to acknowledge, or with a port that waits (unresolved).',
      ),
    menuLinks: menuLinks.optional(),
    layoutWarnings: layoutWarnings.optional(),
    layoutWarningsTruncated,
  }),
  scopes: ['entries:write'],
  effect: 'write',
  outcomes: {
    pending_review: { isError: false },
    blocked: { isError: true },
    needs_acknowledgement: { isError: false },
    conflict: { isError: true },
    not_found: { isError: true },
    unresolved: { isError: true },
  },
})

export const commentReview = defineOperation({
  name: 'comment_review',
  title: 'Comment on a review',
  description:
    'Adds a comment to a pending review, for the person who decides it and for the author: what to change, what reads well, what the contracts cannot check. It neither approves nor closes the review.',
  input: z.strictObject({
    idempotencyKey,
    id: reviewId,
    body: z.string().trim().min(1).max(4000).describe('The comment, in Markdown.'),
    entryId: entryId
      .optional()
      .describe('The entry of the review the comment is about; the whole review without it.'),
    lines: z
      .strictObject({ from: z.number().int().min(1), to: z.number().int().min(1) })
      .optional()
      .describe(
        'With entryId, the lines of its proposed Markdown the comment is about, as get_review numbers them.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['commented', 'not_pending', 'not_found']),
    comment: reviewComment.optional(),
  }),
  scopes: ['review:comment'],
  effect: 'write',
  outcomes: {
    commented: { isError: false },
    not_pending: { isError: true },
    not_found: { isError: true },
  },
})

export const requestChanges = defineOperation({
  name: 'request_changes',
  title: 'Ask for changes',
  description:
    'Closes a pending review without publishing, with a note that says what to change. The author saves a new revision and asks again.',
  input: z.strictObject({
    idempotencyKey,
    id: reviewId,
    note: z.string().trim().min(1).max(4000).describe('What to change, for the author.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['changes_requested', 'not_pending', 'not_found']),
    review: review.optional(),
    changesetReview: changesetReview.optional(),
  }),
  scopes: ['content:publish'],
  effect: 'edit',
  outcomes: {
    changes_requested: { isError: false },
    not_pending: { isError: true },
    not_found: { isError: true },
  },
})

export const rejectReview = defineOperation({
  name: 'reject_review',
  title: 'Reject a review',
  description:
    'Closes a pending review without publishing, saying why this change is not to be published at all: unlike request_changes, it does not ask the author for another try. The entry stays as it is, published or not.',
  input: z.strictObject({
    idempotencyKey,
    id: reviewId,
    reason: z.string().trim().min(1).max(4000).describe('Why it is rejected, for the author.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['rejected', 'not_pending', 'not_found']),
    review: review.optional(),
    changesetReview: changesetReview.optional(),
  }),
  scopes: ['content:publish'],
  effect: 'edit',
  outcomes: {
    rejected: { isError: false },
    not_pending: { isError: true },
    not_found: { isError: true },
  },
})

/** The analytics a site can read its page views from: the site's own, never Hollware's. */
export const ANALYTICS_PROVIDERS = ['cloudflare', 'ga4', 'plausible', 'posthog'] as const

/** One of `ANALYTICS_PROVIDERS`. */
export type AnalyticsProvider = (typeof ANALYTICS_PROVIDERS)[number]

const analyticsProvider = z
  .enum(ANALYTICS_PROVIDERS)
  .describe(
    'Where the site measures its readers: cloudflare (Web Analytics), posthog, plausible or ga4.',
  )

/** What a connection to analytics keeps besides its credential: nothing in it is a secret. */
export const analyticsSettings = z.strictObject({
  hosts: z
    .array(
      z
        .string()
        .max(253)
        .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, {
          message: 'Not a host name, such as www.example.com.',
        }),
    )
    .max(10)
    .optional()
    .describe(
      "Hosts whose views count for the site, such as www.example.com. The host of the site's url always counts.",
    ),
  accountId: z
    .string()
    .regex(/^[0-9a-f]{32}$/, { message: 'Not a Cloudflare account id: 32 hexadecimal digits.' })
    .optional()
    .describe(
      'cloudflare: the account, the 32 characters after dash.cloudflare.com/ in the address of the dashboard. Required for cloudflare.',
    ),
  host: z
    .string()
    .max(200)
    .regex(/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/, {
      message: 'Not an https origin, such as https://plausible.example.com.',
    })
    .optional()
    .describe(
      'posthog or plausible: the https origin of the instance. PostHog Cloud (US or EU) is found from the key; plausible.io when not given.',
    ),
  projectId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('posthog: the project. Found from the key when not given.'),
  siteId: z
    .string()
    .min(1)
    .max(253)
    .optional()
    .describe("plausible: the site id, its domain. The host of the site's url when not given."),
  propertyId: z
    .string()
    .regex(/^\d{1,20}$/, { message: 'Not a GA4 property id: digits only.' })
    .optional()
    .describe('ga4: the property id, digits only. Required for ga4.'),
})

/** The settings of a connection, as `analyticsSettings` parses them. */
export type AnalyticsSettings = z.output<typeof analyticsSettings>

export const getAnalytics = defineOperation({
  name: 'get_analytics',
  title: 'Read the analytics connection',
  description:
    'The analytics the site reads its page views from, without its credential: the provider, its settings and when it was last checked. not_connected when there is none.',
  input: z.strictObject({}),
  output: z.object({
    outcome: z.enum(['connected', 'not_connected']),
    provider: analyticsProvider.optional(),
    settings: analyticsSettings.optional(),
    connectedAt: z.string().optional().describe('When the connection was made, in ISO 8601.'),
    checkedAt: z
      .string()
      .optional()
      .describe('When the provider last answered with views, in ISO 8601.'),
  }),
  scopes: ['analytics:manage'],
  effect: 'read',
  outcomes: { connected: { isError: false }, not_connected: { isError: false } },
})

export const connectAnalytics = defineOperation({
  name: 'connect_analytics',
  title: 'Connect the analytics of the site',
  description:
    'Connects the site to the analytics it already has, so content_stats can say what readers read: Cloudflare Web Analytics, PostHog, Plausible or GA4. It asks the provider for the last 7 days with the credential first, and saves nothing unless the provider answers; the credential is then kept sealed and never shown again. A new connection replaces the old one. Prefer the admin (Site, Analytics) or `hollware analytics connect`, so the credential does not pass through an agent. Answers connected once it is saved; refused when the provider turned the credential down, with the permission to give it; unreachable when it did not answer; unavailable when the deployment has no HOLLWARE_SECRET to seal it with.',
  input: z.strictObject({
    idempotencyKey,
    provider: analyticsProvider,
    credential: z
      .string()
      .min(1)
      .max(16_384)
      .describe(
        'A read-only credential: cloudflare, an API token with Account Analytics Read; posthog, a personal API key with Query read; plausible, a Stats API key; ga4, the JSON key of a service account that can view the property.',
      ),
    settings: analyticsSettings.optional(),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['connected', 'refused', 'unreachable', 'invalid', 'unavailable']),
    settings: analyticsSettings
      .optional()
      .describe('With connected: the settings as saved, with what was found from the credential.'),
    views: z.number().optional().describe('With connected: the views of the last 7 days.'),
    paths: z.number().optional().describe('With connected: how many paths had views.'),
    message: z.string().optional().describe('Without connected: what the provider said.'),
    fix: z.string().optional().describe('Without connected: what to do next.'),
  }),
  scopes: ['analytics:manage'],
  effect: 'write',
  secrets: ['credential'],
  outcomes: {
    connected: { isError: false },
    refused: { isError: true },
    unreachable: { isError: true },
    invalid: { isError: true },
    unavailable: { isError: true },
  },
})

export const disconnectAnalytics = defineOperation({
  name: 'disconnect_analytics',
  title: 'Disconnect the analytics of the site',
  description:
    'Forgets the analytics connection of the site and its credential. content_stats is unavailable until another is connected.',
  input: z.strictObject({ idempotencyKey }),
  output: z.object({
    outcome: z.enum(['disconnected', 'not_connected']),
    receipt: operationReceipt,
  }),
  scopes: ['analytics:manage'],
  effect: 'write',
  outcomes: { disconnected: { isError: false }, not_connected: { isError: true } },
})

export const contentStats = defineOperation({
  name: 'content_stats',
  title: 'Read what readers read',
  description:
    'The most read pages of the sites that read this one, over the last days, most read first, each with the published entry it shows when it shows one, from the analytics the site connected. Use it to pick what to update. unavailable when the site has connected none.',
  input: z.strictObject({
    days: z.number().int().min(1).max(90).default(30).describe('How many days back to count.'),
    limit: z.number().int().min(1).max(50).default(10),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'unavailable']),
    since: z.string().optional().describe('The start of the count, in ISO 8601.'),
    source: analyticsProvider
      .optional()
      .describe('With ok: the analytics the views come from. cloudflare samples them.'),
    pages: z
      .array(
        z.object({
          path: z.string(),
          views: z.number().describe('Page views, sampling accounted for.'),
          entry: entrySummary.nullable().describe('The published entry at that path, or null.'),
        }),
      )
      .optional(),
    fix: z.string().optional().describe('With unavailable: what to do next.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, unavailable: { isError: true } },
})

const siteKey = z
  .string()
  .refine(isSiteKey, {
    message: 'Not a site key: lowercase words joined by hyphens, such as my-site.',
  })
  .describe('The key of a site: lowercase letters and digits joined by hyphens, such as my-site.')

const structureVersion = z
  .number()
  .int()
  .min(0)
  .describe(
    'The version of the structure you read with get_structure. Another one answers conflict.',
  )

const confirm = z
  .boolean()
  .default(false)
  .describe(
    'true to go ahead when needs_confirmation listed what the change does to existing entries.',
  )

const problem = z.object({
  path: z.string().describe('Where, from the root: sites.<key>.collections.<name>.schema.'),
  message: z.string(),
  fix: z.string(),
})

const impact = z.object({
  removedCollections: z
    .array(z.object({ name: z.string(), entries: z.number().int() }))
    .describe('Collections the change removes, with how many entries each holds.'),
  removedLocales: z
    .array(z.object({ locale: z.string(), entries: z.number().int() }))
    .describe('Locales the change removes, with how many entries each holds.'),
  refused: z
    .array(
      z.object({
        collection: z.string(),
        contentVersion: servedVersion,
        entries: z
          .number()
          .int()
          .describe('Entries whose latest frontmatter the new schema refuses.'),
        examples: z.array(z.string()).describe('A few of their slugs.'),
      }),
    )
    .describe(
      'Collections whose new schema refuses entries they hold; they stay, and their next write is checked against it.',
    ),
})

const structureChange = z.object({
  receipt: operationReceipt,
  outcome: z.enum(['updated', 'unchanged', 'invalid', 'needs_confirmation', 'conflict']),
  version: z.number().int().optional().describe('The version of the structure now.'),
  problems: z.array(problem).optional().describe('With invalid: every problem, each with its fix.'),
  impact: impact.optional().describe('With needs_confirmation: what the change would do.'),
  currentVersion: z.number().int().optional().describe('With conflict: the version to read again.'),
  message: z.string().optional().describe('With conflict: what happened.'),
  fix: z.string().optional().describe('With conflict: what to do next.'),
  layoutWarnings: layoutWarnings.optional(),
  layoutWarningsTruncated,
})

const STRUCTURE_OUTCOMES = {
  updated: { isError: false },
  unchanged: { isError: false },
  invalid: { isError: true },
  needs_confirmation: { isError: false },
  conflict: { isError: true },
} as const

export const getStructure = defineOperation({
  name: 'get_structure',
  title: 'Get the structure of the site',
  description:
    'Gets the definition of the site as update_site and set_collection take it: its locales, URL, CORS origins, events, style guide, and each collection with the JSON Schema of its frontmatter, its routes, components and rules; with its version, and the catalog of rules a collection may use, each with the JSON Schema of its parameters.',
  input: z.strictObject({}),
  output: z.object({
    outcome: z.enum(['ok']),
    site: z.string(),
    version: z.number().int(),
    definition: siteDefinitionData,
    catalog: z.array(
      z.object({
        name: z.string(),
        description: z.string(),
        params: z.record(z.string(), z.unknown()).describe('The JSON Schema of its parameters.'),
      }),
    ),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const updateSite = defineOperation({
  name: 'update_site',
  title: 'Change the structure of the site',
  description:
    'Replaces the definition of the site with another, at once and with no deploy: read it with get_structure, change it, and send it with the version you read. Every problem is answered at its path with its fix, and nothing changes. A change that removes a collection or a locale with entries, or a schema that refuses entries the site holds, answers needs_confirmation with what it would do; send it again with confirm to go ahead. Entries are never deleted: a removed collection keeps them out of reach until it comes back.',
  input: z.strictObject({
    version: structureVersion,
    definition: siteDefinitionData,
    confirm,
    idempotencyKey,
  }),
  output: structureChange.describe('What became of the definition.'),
  scopes: ['schema:admin'],
  effect: 'destructive',
  outcomes: STRUCTURE_OUTCOMES,
})

export const setCollection = defineOperation({
  name: 'set_collection',
  title: 'Add, change or remove a collection',
  description:
    'Adds the collection name to the site, replaces it, or removes it with collection null, leaving the rest of the definition as it is; with the version of the structure you read. Answers as update_site does.',
  input: z.strictObject({
    idempotencyKey,
    version: structureVersion,
    name: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .describe('The name of the collection: lowercase letters, digits and hyphens, such as blog.'),
    collection: collectionDefinitionData
      .nullable()
      .describe('The collection, or null to remove it.'),
    confirm,
  }),
  output: structureChange.describe('What became of the collection.'),
  scopes: ['schema:admin'],
  effect: 'destructive',
  outcomes: STRUCTURE_OUTCOMES,
})

const versionKey = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]{0,31}$/)
  .describe('The key of a version, as its paths and contentVersion name it, such as 1.x.')

export const enableContentVersions = defineOperation({
  name: 'enable_content_versions',
  title: 'Give a collection versions of its content',
  description:
    'Makes the collection the first version of its content, under key, which the alias stable names; reads then answer contentVersion, and writes to it name it. Its URLs stay as they are: each route gets :contentVersion/ before :slug, for the paths of the other versions, unless routes says where it goes. Answers as update_site does.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    key: versionKey,
    label: z
      .record(z.string(), z.string().min(1))
      .optional()
      .describe('What a reader calls the version, per locale; its key when not given.'),
    routes: z
      .record(z.string(), z.string())
      .optional()
      .describe('The routes of the collection, per locale, each with :contentVersion once.'),
    urlStrategy: z
      .enum(['clean', 'prefixed'])
      .default('clean')
      .describe('prefixed puts the key in the paths of the default version too.'),
  }),
  output: structureChange.describe('What became of the definition.'),
  scopes: ['schema:admin'],
  effect: 'write',
  outcomes: STRUCTURE_OUTCOMES,
})

const versionLabel = z
  .record(z.string(), z.string().min(1))
  .describe('What a reader calls the version, per locale; its key when not given.')

const versionOrder = z
  .number()
  .int()
  .describe('Where the version goes among the others, lowest first.')

const versionVisibility = z
  .enum(['public', 'unlisted', 'private'])
  .describe('unlisted is read by its path only; private only in a preview.')

export const createContentVersion = defineOperation({
  name: 'create_content_version',
  title: 'Add a version of the content of a collection',
  description:
    'Adds a version to a collection with versions, under key, with the definition of the version from (stable when not given): its schema, routes, components and rules. mode empty starts it with no entries; published and drafts copy the entries of from and answer preparing: the version stays out of every read until the copy ends, and get_operation with the id of the receipt shows how far it went, then its answer. It starts in prerelease, with the visibility of from when it copies and public when empty, unless visibility says; no alias names it until set_content_version_alias does. Without schema:admin it makes only a private version, in mode empty or drafts. Answers as update_site does.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    key: versionKey,
    label: versionLabel.optional(),
    order: versionOrder
      .optional()
      .describe('Where the version goes; after the others when not given.'),
    from: versionKey.optional().describe('The key of the version whose definition it takes.'),
    mode: z
      .enum(['empty', 'published', 'drafts'])
      .default('empty')
      .describe(
        'empty: no entries; published: what from publishes, published, with its pageKey and section ids; drafts: the last version of each entry of from, as drafts.',
      ),
    visibility: versionVisibility.optional(),
  }),
  output: structureChange
    .extend({
      outcome: z.enum([
        'updated',
        'unchanged',
        'invalid',
        'needs_confirmation',
        'conflict',
        'preparing',
      ]),
    })
    .describe('What became of the definition.'),
  scopes: ['versions:manage'],
  effect: 'write',
  outcomes: { ...STRUCTURE_OUTCOMES, preparing: { isError: false, pending: true } },
})

const inChangeset = changesetId
  .optional()
  .describe('An open ChangeSet to record the change in, to go live with it; now when not given.')

const recordedChange = () =>
  structureChange
    .extend({
      outcome: z.enum([
        'updated',
        'unchanged',
        'invalid',
        'needs_confirmation',
        'conflict',
        'recorded',
      ]),
    })
    .describe('What became of the definition, or recorded: the ChangeSet holds the change.')

const RECORDED_OUTCOMES = { ...STRUCTURE_OUTCOMES, recorded: { isError: false } } as const

export const updateContentVersion = defineOperation({
  name: 'update_content_version',
  title: 'Change a version of the content',
  description:
    'Changes the label, order, maintenance, visibility or indexing of a version, named by its key, never by an alias. An archived version is read and never written: every write to its entries answers archived. With changeset, the change waits in that ChangeSet and goes live with it, whole, and answers recorded. Without schema:admin, a change readers would see goes live only in a ChangeSet. Answers as update_site does.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    contentVersion: versionKey,
    changeset: inChangeset,
    label: versionLabel.optional(),
    order: versionOrder.optional(),
    maintenance: z
      .enum(['prerelease', 'supported', 'deprecated', 'archived'])
      .optional()
      .describe('archived refuses every write to its entries.'),
    visibility: versionVisibility.optional(),
    indexing: z
      .enum(['index', 'noindex'])
      .nullable()
      .optional()
      .describe('null lets the default version and a supported one be indexed, and no other.'),
  }),
  output: recordedChange(),
  scopes: ['versions:manage'],
  effect: 'write',
  outcomes: RECORDED_OUTCOMES,
})

export const setContentVersionAlias = defineOperation({
  name: 'set_content_version_alias',
  title: 'Point an alias at a version of the content',
  description:
    'Points alias, such as stable, latest or next, at the version with the key contentVersion, which must be ready; null removes the alias. stable names the default version, whose paths are the clean ones: it moves, and is never removed. With changeset, the move waits in that ChangeSet and goes live with it, whole, and answers recorded: once stable moves, the clean paths of the old default that the new one lacks, or has elsewhere, redirect. Without schema:admin, a change readers would see goes live only in a ChangeSet. Answers as update_site does.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    changeset: inChangeset,
    alias: versionKey.describe('The name of the alias, such as stable.'),
    contentVersion: versionKey
      .nullable()
      .describe('The key of the version it names, or null to remove it.'),
  }),
  output: recordedChange(),
  scopes: ['versions:manage'],
  effect: 'destructive',
  outcomes: RECORDED_OUTCOMES,
})

const comparedPage = z.object({
  id: entryId,
  slug: z.string(),
  path: z.string().nullable().describe('Its path on the site; null when its locale has no route.'),
})

const pageOf = z.object({
  pageKey: z.string().describe('What the page is in every version: the copy keeps it.'),
  locale,
})

export const compareContentVersions = defineOperation({
  name: 'compare_content_versions',
  title: 'Compare two versions of the content',
  description:
    'Compares the pages of two versions of a collection, from and to, keys or aliases, joined by pageKey and locale: onlyIn lists the pages one of them lacks; changed, the pages whose sections or fields differ, each section added, removed, changed or moved and each field that differs; identical, the pages the same in both, where a fix of one applies to the other as is. view published compares what each publishes, head the latest revision of each entry. Pass the nextCursor of an answer as cursor for the next page, by pageKey.',
  input: z.strictObject({
    collection: collectionName,
    from: versionKey.describe('The key or alias of the version to compare from.'),
    to: versionKey.describe('The key or alias of the version to compare to.'),
    locale: locale.optional().describe('Only the pages of this locale.'),
    view: z
      .enum(['published', 'head'])
      .default('published')
      .describe('published: what each version publishes; head: the latest revision of each.'),
    only: z
      .enum(['onlyIn', 'changed', 'identical'])
      .optional()
      .describe('Only the pages of one list.'),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    onlyIn: z.object({
      from: z.array(pageOf.extend(comparedPage.shape)),
      to: z.array(pageOf.extend(comparedPage.shape)),
    }),
    changed: z.array(
      pageOf.extend({
        from: comparedPage,
        to: comparedPage,
        sections: z.array(
          z.object({
            id: sectionId,
            heading: z.string().nullable(),
            change: z.enum(['added', 'removed', 'changed', 'moved']),
          }),
        ),
        fields: z.array(z.string()).describe('The fields whose value differs, or one lacks.'),
      }),
    ),
    identical: z.array(pageOf.extend({ from: comparedPage, to: comparedPage })),
    nextCursor: z.string().nullable(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const compareTranslation = defineOperation({
  name: 'compare_translation',
  title: 'Compare a translation with its source',
  description:
    'Tells what changed in the source of a translation since the revision the translation was made from: the entry of its translation group in the locale of translatedFrom, as it publishes it, or will once scheduled (against published) or its latest revision (against head). sections lists each section of the source added, removed, changed or moved, by the ids and headings get_entry gives; fields, each field that differs; aligned is true when nothing did. Read the sections that changed with get_entry and sections, carry them over to the translation, and save it with update_draft and translatedFrom naming the revision compared against. no_source answers for an entry in the default locale, an entry that records no source, or a source no longer there.',
  input: z.strictObject({
    id: entryId.describe('The translation.'),
    against: z
      .enum(['published', 'head'])
      .default('published')
      .describe(
        'published: what the source publishes, or will publish once scheduled, which is what translationOutdated compares; head: its latest revision, published or not.',
      ),
    changeset: changesetId
      .optional()
      .describe('Read the translation and its source as this open ChangeSet has them.'),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found', 'no_source']),
    translation: z
      .object({ id: entryId, locale, revision: revisionId })
      .optional()
      .describe('With ok and no_source: the translation and the revision of it compared.'),
    source: z
      .object({
        id: entryId,
        locale,
        from: revisionId
          .nullable()
          .describe(
            'The revision the translation was made from; null when the source had none yet.',
          ),
        against: revisionId
          .nullable()
          .describe(
            'The revision compared against; null when the source publishes none and none is scheduled.',
          ),
      })
      .optional()
      .describe('With ok: the entry the translation translates.'),
    aligned: z
      .boolean()
      .optional()
      .describe('With ok: whether no section and no field of the source changed since.'),
    sections: z
      .array(
        z.object({
          id: sectionId,
          heading: z.string().nullable(),
          change: z.enum(['added', 'removed', 'changed', 'moved']),
        }),
      )
      .optional()
      .describe('With ok: the sections of the source that changed since, in its order.'),
    fields: z
      .array(z.string())
      .optional()
      .describe('With ok: the fields of the source whose value changed since.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true }, no_source: { isError: true } },
})

export const deleteContentVersion = defineOperation({
  name: 'delete_content_version',
  title: 'Delete a version of the content',
  description:
    'Deletes the version with the key contentVersion, which stable must not name: its entries stay stored, but no read serves them and search leaves them out, and each path it published redirects (301), the ones of other versions that led to its pages too; a private version leaves no redirect that a reader can follow. With redirectTo a key, each page goes to the page of that version with the same pageKey, or at the same path; with a path, every page goes to the page there. A page left with nowhere to go answers invalid, naming it, and nothing changes. The other aliases that name it go. With changeset, the deletion waits in that ChangeSet and goes live with it, whole, and answers recorded; a rollback to the release before it brings the version and its paths back. Without schema:admin, a change readers would see goes live only in a ChangeSet. Answers as update_site does.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    contentVersion: versionKey,
    changeset: inChangeset,
    redirectTo: z
      .string()
      .regex(/^(?:\/|[a-z0-9][a-z0-9.-]{0,31}$)/)
      .describe(
        'The key of the version its pages redirect to, page by page, or a path of the site, such as /docs/, where all of them go.',
      ),
  }),
  output: recordedChange(),
  scopes: ['versions:manage'],
  effect: 'destructive',
  outcomes: RECORDED_OUTCOMES,
})

export const createSite = defineOperation({
  name: 'create_site',
  title: 'Create a site',
  description:
    'Creates a site in this deployment, with its definition, and makes you its owner. It is served at once; to work in it, get a token of that site (the admin switches to it).',
  input: z.strictObject({ key: siteKey, definition: siteDefinitionData, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['created', 'taken', 'invalid']),
    version: z.number().int().optional(),
    problems: z
      .array(problem)
      .optional()
      .describe('With invalid: every problem, each with its fix.'),
  }),
  scopes: ['site:owner'],
  effect: 'write',
  outcomes: { created: { isError: false }, taken: { isError: true }, invalid: { isError: true } },
})

export const deleteSite = defineOperation({
  name: 'delete_site',
  title: 'Put a site in the trash',
  description:
    'Puts a site you own in the trash: it is served no more, and its tokens stop working. Nothing is deleted; restore_site brings it back, from a token of another site you own. The first call answers needs_confirmation with how many entries the site holds; call again with confirm.',
  input: z.strictObject({ key: siteKey, confirm, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['trashed', 'needs_confirmation', 'not_found']),
    entries: z
      .number()
      .int()
      .optional()
      .describe('With needs_confirmation: the entries the site holds.'),
  }),
  scopes: ['site:owner'],
  effect: 'destructive',
  outcomes: {
    trashed: { isError: false },
    needs_confirmation: { isError: false },
    not_found: { isError: true },
  },
})

export const restoreSite = defineOperation({
  name: 'restore_site',
  title: 'Bring a site back from the trash',
  description:
    'Brings back a site you own from the trash, as it was: served again, with its entries and tokens.',
  input: z.strictObject({ key: siteKey, idempotencyKey }),
  output: z.object({
    outcome: z.enum(['restored', 'not_found']),
    receipt: operationReceipt,
  }),
  scopes: ['site:owner'],
  effect: 'write',
  outcomes: { restored: { isError: false }, not_found: { isError: true } },
})

export const makeWebhookSecret = defineOperation({
  name: 'make_webhook_secret',
  title: 'Make the secret of a webhook',
  description:
    "Makes a new secret for a webhook of the site, or for an agent of the site delivered by webhook, that names no Worker secret of its own, keeps it sealed, and answers the secret once: give it to the receiver, which checks each delivery's signature with it. A new one replaces the old at once. unavailable when the deployment has no HOLLWARE_SECRET to seal it with.",
  input: z.strictObject({
    idempotencyKey,
    webhook: z
      .string()
      .min(1)
      .describe('The name of the webhook, or of the agent, as the definition of the site has it.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['made', 'not_found', 'unavailable']),
    secret: z
      .string()
      .optional()
      .describe(
        'With made: the secret, shown this once: a repeat with the same idempotencyKey and get_operation answer without it.',
      ),
  }),
  scopes: ['webhooks:manage'],
  effect: 'write',
  outcomes: {
    made: { isError: false },
    not_found: { isError: true },
    unavailable: { isError: true },
  },
  shownOnce: ['secret'],
})

const assetId = z
  .string()
  .regex(/^ast_[0-9a-f]{26}$/)
  .describe('The id of an asset, such as ast_3f1c… (26 hexadecimal characters).')

const asset = z.object({
  id: assetId,
  reference: z
    .string()
    .describe(
      'What content writes to name it: img: asset:ast_… in the frontmatter, ![alt](asset:ast_…) in Markdown for an image, [text](asset:ast_…) for a link to a video or a PDF.',
    ),
  url: z.string().describe('Where the Worker serves it, to anyone, cached for a year.'),
  format: z.enum(ASSET_FORMATS).describe('What it is served as.'),
  width: z.number().int().nullable().describe('In pixels; null for an SVG, a video or a PDF.'),
  height: z.number().int().nullable(),
  bytes: z.number().int().describe('The size of the file served.'),
  widths: z
    .array(z.number().int())
    .optional()
    .describe(
      'The widths of its narrower copies, smallest first, each served at <url>/<width>: the media widths of the site narrower than the image, made when it was uploaded. Absent from a Hollware before 1.0.0-rc.3.',
    ),
  srcset: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Its copies and itself as the srcset of an img, such as "<url>/640 640w, <url> 1600w"; null when it has no copy.',
    ),
  originalFormat: z.enum(ASSET_FORMATS).describe('What it was sent as.'),
  originalBytes: z.number().int(),
  alt: z
    .string()
    .describe(
      'What it shows, for whoever cannot see it: in the default locale of the site, and in every locale alts does not name.',
    ),
  alts: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'Its alt in other locales of the site, by locale: an entry of such a locale reads it where the image has no alt of its own. update_asset with locale sets one.',
    ),
  sha256: z
    .string()
    .optional()
    .describe('The SHA-256 of the file as it was uploaded, in hexadecimal.'),
  filename: z.string().describe('The name it was sent with.'),
  createdAt: z.string(),
})

const MAX_BASE64 = Math.ceil(MAX_ASSET_BYTES / 3) * 4

export const uploadAsset = defineOperation({
  name: 'upload_asset',
  title: 'Upload an image, a video or a PDF',
  description:
    "Uploads a file to the site: an image (JPEG, PNG, WebP, AVIF, GIF or SVG, at most 10 MB), or a video (MP4, WebM) or a PDF, up to the site's media maxBytes (100 MB by default). Send it in base64 as data, at most about 3 MB over MCP, whose request carries 4 MiB at most, or name a public https url that Hollware downloads and streams to R2. A larger file goes up with request_upload, which answers a URL to PUT each part to, and complete_upload; from a computer with a personal token, PUT /v1/assets streams the request body, and POST /v1/uploads starts one in parts of 50 MiB. What it is comes from its bytes, never from its name. The site's media setting converts an image once (to WebP at 85 by default; PNG lossless; GIF with its frames; nothing wider than its maxWidth) and makes the narrower copies of its widths for srcset (640 and 1280 pixels by default), and an SVG is kept as it is when nothing in it can run, or refused with what to remove. A video or a PDF is kept as it came. The same file uploaded again answers exists with the same asset. Write its reference in content: img: asset:ast_… in the frontmatter, ![alt](asset:ast_…) in Markdown for an image, or [text](asset:ast_…) for a link to a video or a PDF.",
  input: z.strictObject({
    idempotencyKey,
    filename: z.string().min(1).max(200).describe('Its name, such as continuum.png.'),
    alt: z
      .string()
      .min(1)
      .max(500)
      .describe(
        'What the image shows, for whoever cannot see it, or what the video or the PDF holds: required.',
      ),
    data: z
      .string()
      .min(1)
      .max(MAX_BASE64)
      .optional()
      .describe(
        'The file, in base64: at most about 3 MB over MCP, whose request carries 4 MiB at most. A larger file goes up as the description of the tool says. Send data or url, not both.',
      ),
    url: z
      .string()
      .min(1)
      .max(2048)
      .optional()
      .describe(
        'A public https URL of the file, which Hollware downloads. Send data or url, not both.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['created', 'exists', 'refused', 'unavailable']),
    asset: asset.optional(),
    problem: z
      .object({ message: z.string(), fix: z.string() })
      .optional()
      .describe('With refused or unavailable: what is wrong, and what to do.'),
  }),
  scopes: ['media:write'],
  effect: 'write',
  outcomes: {
    created: { isError: false },
    exists: { isError: false },
    refused: { isError: true },
    unavailable: { isError: true },
  },
})

const uploadOutcomes = {
  created: { isError: false },
  exists: { isError: false },
  refused: { isError: true },
  unavailable: { isError: true },
} as const

const uploadProblem = z
  .object({ message: z.string(), fix: z.string() })
  .optional()
  .describe('With refused or unavailable: what is wrong, and what to do.')

const uploadId = z
  .string()
  .regex(/^upl_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of an upload (upl_…), as request_upload answers it.')

const sha256 = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe('The SHA-256 of the whole file, in lowercase hexadecimal.')

export const requestUpload = defineOperation({
  name: 'request_upload',
  title: 'Ask for the URLs to upload a file to',
  description:
    'Starts the upload of a file larger than a tool call carries, up to the media maxBytes of the site: answers ready with one URL per part, valid for 60 minutes and shown this once. PUT each part of the file, of the bytes its part names and in order of the file, to its URL, with no Authorization header: the URL is the permission. Then call complete_upload with the id. With sha256, a file the site has already answers exists with its asset, and complete_upload checks the bytes against it. A person has at most 10 uploads open in a site.',
  input: z.strictObject({
    idempotencyKey,
    filename: z.string().min(1).max(200).describe('Its name, such as launch.mp4.'),
    alt: z
      .string()
      .min(1)
      .max(500)
      .describe(
        'What the image shows, for whoever cannot see it, or what the video or the PDF holds: required.',
      ),
    bytes: z.number().int().positive().safe().describe('The size of the whole file, in bytes.'),
    sha256: sha256.optional(),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['ready', 'exists', 'refused', 'unavailable']),
    upload: z
      .object({
        id: uploadId.describe('What complete_upload takes.'),
        parts: z
          .array(z.object({ part: z.number().int(), bytes: z.number().int() }))
          .describe('Each part of the file, in order: the bytes to PUT to the URL of its part.'),
        expiresAt: z.string().describe('When its URLs stop taking parts.'),
      })
      .optional(),
    urls: z
      .array(z.string())
      .optional()
      .describe(
        'With ready: the URL of each part, in order, shown this once: a repeat with the same idempotencyKey and get_operation answer without them.',
      ),
    asset: asset.optional().describe('With exists: the asset of the same bytes.'),
    problem: uploadProblem,
  }),
  scopes: ['media:write'],
  effect: 'write',
  outcomes: {
    ready: { isError: false },
    exists: { isError: false },
    refused: { isError: true },
    unavailable: { isError: true },
  },
  shownOnce: ['urls'],
})

export const completeUpload = defineOperation({
  name: 'complete_upload',
  title: 'Complete the upload of a file',
  description:
    'Completes an upload that request_upload started, once every part was PUT to its URL: the file becomes an asset of the site, as upload_asset makes one, or answers exists with the asset of the same bytes. Refused while a part is missing, which it names, past expiresAt, for an upload another person started, and when the file is not the sha256 request_upload was given, which keeps nothing.',
  input: z.strictObject({
    idempotencyKey,
    id: uploadId.describe('The id of the upload, as request_upload answered it.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['created', 'exists', 'refused', 'unavailable']),
    asset: asset.optional(),
    problem: uploadProblem,
  }),
  scopes: ['media:write'],
  effect: 'write',
  outcomes: uploadOutcomes,
})

export const listAssets = defineOperation({
  name: 'list_assets',
  title: 'List the images, videos and PDFs of the site',
  description:
    'Lists the images, videos and PDFs of the site, newest first, with their reference, URL, size and alt. Pass the nextCursor of an answer as cursor to get the next page.',
  input: z.strictObject({
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    assets: z.array(asset),
    nextCursor: z.string().nullable().describe('The cursor of the next page, or null.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const getAsset = defineOperation({
  name: 'get_asset',
  title: 'Get an image',
  description:
    'Gets an image of the site by its id: its reference, URL, size and alt. The file as it was uploaded is at GET /v1/assets/<id>/original, with a personal token.',
  input: z.strictObject({ id: assetId }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    asset: asset.optional(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

const usageCounts = z.object({
  published: z.number().int().describe('Uses in what entries publish.'),
  draft: z.number().int().describe('Uses in drafts not yet published.'),
  changeset: z.number().int().describe('Uses in the items of open ChangeSets.'),
})

const assetUsage = z.object({
  entry: z.object({
    id: entryId,
    collection: z.string(),
    contentVersion: servedVersion,
    locale: z.string(),
    slug: z.string(),
    slugPath: z.string(),
    status: entryStatus,
    path: z
      .string()
      .nullable()
      .describe("Its public path by the collection's route; null when it has none."),
  }),
  state: z
    .enum(['published', 'draft', 'changeset'])
    .describe(
      'published: the revision the entry publishes; draft: a later one not yet published; changeset: the revision of an item of an open ChangeSet.',
    ),
  revision: revisionId,
  changeset: changesetId.nullable().describe('With changeset: the ChangeSet; null otherwise.'),
  path: z
    .string()
    .describe(
      'Where the reference sits, as a JSON pointer into what get_entry answers: /frontmatter/... or /document/nodes/...',
    ),
  kind: z
    .enum(['image', 'link', 'field'])
    .describe(
      'image: the src of an image of the body; link: the href of a link of the body; field: any other value, such as a frontmatter field.',
    ),
  section: z
    .object({ id: sectionId, heading: z.string().nullable() })
    .nullable()
    .describe('The section of the body that holds it; null in the frontmatter.'),
  ownAlt: z.string().nullable().describe('The alt the use gives itself; null when it gives none.'),
  alt: z.string().describe('The alt readers get: its own, or the alt of the asset.'),
})

export const listAssetUsages = defineOperation({
  name: 'list_asset_usages',
  title: 'List where an image is used',
  description:
    'Lists every use of an asset: each reference to it in what an entry publishes, in its later draft, and in the items of open ChangeSets, with the entry, where the reference sits, its section and the alt readers get. counts gives the uses by state. An entry in the trash and an abandoned or activated ChangeSet are left out. Pass the nextCursor of an answer as cursor to get the next page.',
  input: z.strictObject({
    id: assetId,
    locale: locale.optional().describe('Only the uses in entries of this locale.'),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    usages: z.array(assetUsage).optional(),
    counts: usageCounts.optional(),
    nextCursor: z.string().nullable().optional().describe('The cursor of the next page, or null.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const updateAsset = defineOperation({
  name: 'update_asset',
  title: 'Change the alt of an image',
  description:
    'Changes what an image shows for whoever cannot see it, its alt: every entry that shows it with no alt of its own reads the new one, at once, so it takes content:publish. With locale, the alt of that locale of the site: the entries of that locale read it, and the others keep theirs; the default locale is the alt itself. The file never changes: a new picture is a new upload.',
  input: z.strictObject({
    idempotencyKey,
    id: assetId,
    alt: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('What the image shows, for whoever cannot see it.'),
    locale: locale
      .optional()
      .describe(
        'A locale of the site, for the alt its entries read. Leave it out, or name the default locale, for the alt itself.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['updated', 'unchanged', 'not_found']),
    asset: asset.optional(),
    usages: usageCounts
      .optional()
      .describe(
        'With updated or unchanged: the uses that show its alt, having none of their own, by state: what the change reaches at once. list_asset_usages lists them.',
      ),
  }),
  scopes: ['media:write'],
  effect: 'edit',
  outcomes: {
    updated: { isError: false },
    unchanged: { isError: false },
    not_found: { isError: true },
  },
})

export const createChangeset = defineOperation({
  name: 'create_changeset',
  title: 'Open a ChangeSet',
  description:
    'Opens a ChangeSet: a group of changes to the site that are seen, approved and go live together. Its title says what it is for, such as "Summer campaign". Write in it with create_draft and update_draft and their changeset; get_entry with changeset reads an entry as it has it, get_changeset reads it with what it changes, list_changesets lists them and abandon_changeset drops it.',
  input: z.strictObject({
    idempotencyKey,
    title: z.string().trim().min(1).max(200).describe('What the ChangeSet is for.'),
  }),
  output: z.object({
    outcome: z.enum(['created']),
    changeset,
    receipt: operationReceipt,
  }),
  scopes: ['changesets:write'],
  effect: 'write',
  outcomes: { created: { isError: false } },
})

const scheduledActivation = z.object({ id: z.string(), runAt: z.string() })

const mergeSide = z.enum(['ours', 'theirs'])

const mergeConflict = z
  .object({
    kind: z
      .enum(['field', 'section', 'order', 'place', 'dependency'])
      .describe(
        'field: a field of the frontmatter; section: a section of the body; order: the order of the sections; place: the slug and parent of the entry; dependency: a link or reference to an entry the site moved or took off since.',
      ),
    field: z
      .string()
      .nullable()
      .optional()
      .describe('With field, its name; with dependency, the field that names the entry, or null.'),
    id: z
      .string()
      .optional()
      .describe('With section, its id; with dependency, the id to name it by in resolve_item.'),
    base: z
      .unknown()
      .optional()
      .describe(
        'What the site published when the ChangeSet took the entry, or for a port the revision before the change: a value, the Markdown of a section (null when it had none), the ids of the sections in order, or the place. Absent for a field it did not have.',
      ),
    ours: z.unknown().optional().describe('The same, as the ChangeSet has it.'),
    theirs: z
      .unknown()
      .optional()
      .describe('The same, as the site publishes it now, or for a port as the change made it.'),
    reason: z
      .enum(['moved', 'unpublished'])
      .optional()
      .describe('With dependency: whether the entry it names moved or was taken off the site.'),
    target: z
      .object({ collection: collectionName, contentVersion: servedVersion, locale, slug })
      .optional()
      .describe('With dependency: the entry it names.'),
    section: z
      .string()
      .nullable()
      .optional()
      .describe('With dependency: the section whose link names the entry, or null.'),
    path: z
      .string()
      .nullable()
      .optional()
      .describe('With dependency and moved: the path the entry has now.'),
  })
  .describe('One unit that does not merge on its own.')

const versionChange = z.object({
  collection: z.string().describe('The collection with versions.'),
  contentVersion: z
    .string()
    .nullable()
    .describe('The version it changes, or the one the alias will name; null when the alias goes.'),
  alias: z.string().optional().describe('With a move of an alias: its name.'),
  field: z
    .enum(['label', 'order', 'maintenance', 'visibility', 'indexing', 'state', 'redirectTo'])
    .optional()
    .describe('With a change of a version: what it changes.'),
  value: z.unknown().optional().describe('With field: what it becomes.'),
  was: z
    .unknown()
    .describe('What the site has now: the version the alias names, or null, or the field.'),
})

const definitionChange = z.object({
  name: z.string(),
  change: z.enum(['created', 'changed', 'deleted']),
  revision: z.number().int().nullable().describe('The revision it holds; null deleted.'),
  liveRevision: z.number().int().nullable().describe('The revision live; null if none.'),
  stale: z.boolean().describe('true when the live one moved since: set it again.'),
  valueBytes: z
    .number()
    .int()
    .min(0)
    .nullable()
    .describe('The bytes of what it becomes, as stored; null deleted.'),
  valueHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .describe('The SHA-256 of what it becomes, as stored; null deleted.'),
  wasBytes: z
    .number()
    .int()
    .min(0)
    .nullable()
    .describe('The bytes of what the site has live, as stored; null if none.'),
  wasHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .describe('The SHA-256 of what the site has live, as stored; null if none.'),
})

const definitionKind = z.enum(['blocks', 'recipes', 'layouts'])

const wholeDefinition = definitionChange.extend({
  kind: definitionKind,
  value: z.unknown().describe('What it becomes, as stored; null deleted.'),
  was: z.unknown().describe('What the site has live, as stored; null if none.'),
})

export const getChangeset = defineOperation({
  name: 'get_changeset',
  title: 'Read a ChangeSet',
  description:
    'Reads a ChangeSet of the site: its title, its status, who opened it and when, its generation and the hash of it, what the site publishes as it was read, and a page of the entries it changes, each with what it does to it and how many errors and warnings its contracts find now. Pass the nextCursor of an answer as cursor for the next page, and an entry id as item for that entry whole: what the site publishes, what the ChangeSet proposes, the diff between them and the verdict of its contracts.',
  input: z.strictObject({
    id: changesetId,
    item: entryId
      .optional()
      .describe(
        'Only this entry (ent_…), whole: its published and proposed Markdown, the diff and the verdict.',
      ),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'The nextCursor of an answer. Once the ChangeSet changed, the answer is conflict: read from the first page.',
      ),
    conflicts: z
      .boolean()
      .default(false)
      .describe('Also what rebase_changeset would find now in each stale entry of the page.'),
    definition: z
      .strictObject({
        kind: definitionKind,
        name: z.string().min(1).max(200),
        generation: z.number().int().min(0),
        hash: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .optional()
      .describe(
        'One definition, whole, as listed. Once the ChangeSet changed, the answer is conflict.',
      ),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found', 'conflict']),
    changeset: changeset.optional(),
    hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe(
        'With ok: the SHA-256 of what the ChangeSet does at its generation. The same changes give the same hash, and any other change gives another.',
      ),
    base: activationBase
      .optional()
      .describe('With ok: what the site publishes as the ChangeSet was read.'),
    digest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe(
        'With ok: the SHA-256 of what a review of the ChangeSet reads, its generation and hash, the draft under each entry it holds, what the site publishes and its definition. A grant for its review answers only while it is the one the grant was issued at.',
      ),
    review: changesetReview.nullable().optional().describe('With ok: the pending review.'),
    approval: z
      .object({
        review: reviewId,
        status: z.enum(['valid', 'void']),
        reason: z.enum(['changed', 'production_moved']).nullable(),
        generation: z.number().int().min(0),
        hash: z.string().regex(/^[0-9a-f]{64}$/),
        base: activationBase,
        decision: z.number().int().min(1),
        decidedBy: z.string(),
        decidedAt: z.string(),
        dropped: z
          .array(entryId)
          .optional()
          .describe(
            'Once the ChangeSet changed since the approval: the entries it approved that the ChangeSet no longer changes.',
          ),
      })
      .nullable()
      .optional()
      .describe(
        'With ok: the last decision when it approved, void once the ChangeSet (changed) or what the site publishes (production_moved) moves.',
      ),
    scheduled: scheduledActivation
      .nullable()
      .optional()
      .describe('With ok: the activation that waits for its time.'),
    referrers: referrers
      .optional()
      .describe(
        'With ok, on the first page: the published entries outside the ChangeSet that its unpublishes, or the slugs its moves give up, would leave with a broken link or reference. An error among them blocks its activation; a moved entry keeps its old path as a redirect, so only a reference by slug breaks when it moves. To a grant for its review each holds only what the site publishes: version 1, hasUnpublishedChanges false and updatedAt when its published revision was written.',
      ),
    items: z
      .array(
        z.object({
          entry: entrySummary.describe(
            'The entry as the ChangeSet has it: its version there and the frontmatter of its revision there.',
          ),
          revision: revisionId.describe('Its revision in the ChangeSet.'),
          born: z.boolean().describe('Whether the entry was created in the ChangeSet.'),
          changes: z
            .array(z.enum(['created', 'edited', 'moved', 'unpublished']))
            .describe(
              'What the ChangeSet does to it: creates it or edits its Markdown, moves it, takes it off the site.',
            ),
          movedFrom: z.string().nullable().describe('With moved: the path the site has it at now.'),
          stale: z
            .boolean()
            .describe(
              'Whether the site published another revision of it, or moved it, since the ChangeSet took it: rebase_changeset brings it up to date.',
            ),
          sinceApproval: z
            .enum(['same', 'changed', 'added'])
            .optional()
            .describe(
              'Once the ChangeSet changed since its approval: whether the entry is as approved, changed since, or added since.',
            ),
          approved: z
            .string()
            .nullable()
            .optional()
            .describe(
              'With item and changed since the approval: the Markdown the approval saw, or null when it kept the Markdown of the site.',
            ),
          conflicts: z
            .array(mergeConflict)
            .optional()
            .describe('With conflicts, for a stale entry: what keeps it from merging.'),
          port: z
            .object({
              from: z.object({
                entry: entryId,
                revision: revisionId,
                collection: z.string(),
                contentVersion: servedVersion,
              }),
              conflicts: z.array(mergeConflict),
            })
            .optional()
            .describe(
              'A change port_change carried here that waits: the revision it came from and the units that keep it from merging. resolve_item settles them; until then the ChangeSet is neither reviewed nor activated.',
            ),
          translations: z
            .array(
              z.object({
                entryId,
                locale,
                outdated: z
                  .boolean()
                  .describe(
                    'Whether a section or a field of the entry, as the ChangeSet would publish it, differs from the revision of it the translation was made from.',
                  ),
              }),
            )
            .optional()
            .describe(
              'For an entry of a translation group: its translations, as the ChangeSet would publish them, that translate it. One outdated once the ChangeSet goes live wants its translation brought up to date, in the ChangeSet or after: compare_translation with changeset says what changed.',
            ),
          checks: z
            .object({
              errors: z.number().int().min(0),
              warnings: z.number().int().min(0),
            })
            .nullable()
            .describe(
              'How many errors and warnings its contracts find now, on the site as the ChangeSet has it; null when it takes the entry off the site. An error blocks the activation.',
            ),
          published: z
            .string()
            .nullable()
            .optional()
            .describe(
              'With item: the Markdown the site publishes now, or null when it publishes none.',
            ),
          proposed: z
            .string()
            .nullable()
            .optional()
            .describe(
              'With item: the Markdown the ChangeSet gives it, or null when it keeps its own.',
            ),
          diff: z
            .string()
            .optional()
            .describe(
              'With item: the unified diff from published to proposed, with three lines of context; empty when the ChangeSet keeps the Markdown.',
            ),
          verdict: verdict
            .nullable()
            .optional()
            .describe(
              'With item: the contracts checked now, on the site as the ChangeSet has it, on the Markdown it would publish; null when it takes the entry off the site.',
            ),
        }),
      )
      .optional()
      .describe(
        'With ok: a page of the entries it changes, the latest change first; with item, that entry alone, or none when the ChangeSet does not change it.',
      ),
    menus: z
      .array(
        z.object({
          name: z.string(),
          change: z.enum(['created', 'changed', 'deleted']),
          revision: z.number().int().nullable().describe('The revision it holds; null deleted.'),
          liveRevision: z.number().int().nullable().describe('The revision live; null if none.'),
          stale: z.boolean().describe('true when the live menu moved since: set it again.'),
        }),
      )
      .optional()
      .describe('With ok: the menus it changes.'),
    definition: wholeDefinition
      .nullable()
      .optional()
      .describe(
        'With definition: that block type, recipe or layout whole, or null when the ChangeSet does not change it.',
      ),
    recipes: z.array(definitionChange).optional().describe('With ok: the recipes it changes.'),
    layouts: z
      .array(definitionChange)
      .optional()
      .describe('With ok: the collections whose layout it changes.'),
    blocks: z
      .array(definitionChange)
      .optional()
      .describe(
        'With ok: the block types it changes. Read one whole with definition, by kind and name.',
      ),
    versions: z
      .array(versionChange)
      .optional()
      .describe(
        'With ok: what it changes in the versions of the content, which goes live with its entries.',
      ),
    evidence: changesetEvidence.optional(),
    total: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('With ok: how many entries the ChangeSet changes.'),
    nextCursor: z
      .string()
      .nullable()
      .optional()
      .describe('With ok: the cursor of the next page, or null.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: {
    ok: { isError: false },
    not_found: { isError: true },
    conflict: { isError: true },
  },
})

export const listChangesets = defineOperation({
  name: 'list_changesets',
  title: 'List the ChangeSets',
  description:
    'Lists the ChangeSets of the site, newest first: the open ones unless you name another status. Pass the nextCursor of an answer as cursor for the next page.',
  input: z.strictObject({
    status: changesetStatus.default('open'),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    changesets: z.array(changeset),
    nextCursor: z.string().nullable(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const abandonChangeset = defineOperation({
  name: 'abandon_changeset',
  title: 'Abandon a ChangeSet',
  description:
    'Drops an open ChangeSet for good: nothing of it reaches the site, and it takes no more changes. A ChangeSet that is not open answers not_open.',
  input: z.strictObject({ id: changesetId, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['abandoned', 'not_open', 'not_found']),
    changeset: changeset.optional(),
  }),
  scopes: ['changesets:write'],
  effect: 'edit',
  outcomes: {
    abandoned: { isError: false },
    not_open: { isError: true },
    not_found: { isError: true },
  },
})

export const activateChangeset = defineOperation({
  name: 'activate_changeset',
  title: 'Activate a ChangeSet',
  description:
    'Puts an approved ChangeSet live, whole, in one step: its entries are published, moved or taken off the site as it has them, the versions of the content it changes change with them, and the site publishes a new release. Give the generation get_changeset gave and the approval was made at. Only a person signed in to the admin activates. It answers not_approved without a valid approval, void once the ChangeSet or what the site publishes moved since the approval, blocked when a contract fails now or a menu would link to an entry it does not publish (menuLinks), taken when a slug it creates is held by now, unresolved while a change port_change carried waits for resolve_item, and conflict when a menu it sets moved since, or the site or its definition changed while it was written: nothing of it is written then.',
  input: z.strictObject({
    id: changesetId,
    generation: z
      .number()
      .int()
      .min(0)
      .describe(
        'The generation it is activated at, as get_changeset gave it and the approval names.',
      ),
    idempotencyKey,
    publishAt: z.iso
      .datetime({ offset: true })
      .nullable()
      .optional()
      .describe(
        'Activate at this time instead of now: it is checked now, and within a minute of the time it is planned and checked again with the contracts of then, in your name; it fails if the ChangeSet or what the site publishes moves before, or a contract fails then. A time that has passed activates now; scheduling again moves it; null cancels the one scheduled for this generation.',
      ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum([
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
    ]),
    changeset: changeset.optional(),
    release: z
      .object({
        id: z.string(),
        seq: z.number().int().min(0),
        previousId: z.string().nullable(),
      })
      .optional()
      .describe('With activated: the release the site publishes now, and the one before it.'),
    replacedDrafts: z
      .array(entryId)
      .optional()
      .describe(
        'With activated: the entries whose newer draft on the site the ChangeSet replaced with its own revision.',
      ),
    job: scheduledActivation
      .nullable()
      .optional()
      .describe('With scheduled, the activation that waits; with cancelled, the one cancelled.'),
    reason: z
      .enum(['changed', 'production_moved'])
      .optional()
      .describe('With void: whether the ChangeSet or what the site publishes moved.'),
    failedEntry: entryId
      .optional()
      .describe(
        'With blocked: the entry whose contracts fail; with unresolved, one with a port that waits.',
      ),
    verdict: verdict.optional().describe('With blocked: the verdict of its contracts.'),
    menuLinks: menuLinks.optional(),
    layoutWarnings: layoutWarnings.optional(),
    layoutWarningsTruncated,
  }),
  scopes: ['content:publish'],
  effect: 'write',
  outcomes: {
    activated: { isError: false },
    scheduled: { isError: false },
    cancelled: { isError: false },
    not_found: { isError: true },
    not_open: { isError: true },
    not_approved: { isError: true },
    void: { isError: true },
    blocked: { isError: true },
    conflict: { isError: true },
    taken: { isError: true },
    unresolved: { isError: true },
  },
})

const releaseId = z
  .string()
  .regex(/^rel_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a release (rel_…), as list_releases returns it.')

const release = z.object({
  id: releaseId,
  kind: z
    .enum(['genesis', 'changeset', 'rollback'])
    .describe(
      'genesis: the site before its first ChangeSet went live; changeset: a ChangeSet went live; rollback: the site went back to another release.',
    ),
  seq: z
    .number()
    .int()
    .min(0)
    .describe('How many changes the site had published once it went live.'),
  previousId: releaseId.nullable().describe('The release the site published before it.'),
  changesetId: changesetId.nullable().describe('With changeset: the ChangeSet that went live.'),
  generation: z
    .number()
    .int()
    .nullable()
    .describe('With changeset: the generation of it that went live, the one approved.'),
  hash: z
    .string()
    .nullable()
    .describe('With changeset: the hash of that generation, the one its approval names.'),
  targetId: releaseId.nullable().describe('With rollback: the release the site went back to.'),
  createdBy: z.string().nullable().describe('The person who put it live; null for genesis.'),
  createdAt: z.string(),
  current: z.boolean().describe('Whether it is the release the site publishes now.'),
})

export const listReleases = defineOperation({
  name: 'list_releases',
  title: 'List the releases',
  description:
    'Lists the releases of the site, newest first, and which one it publishes now. Pass the nextCursor of an answer as cursor for the next page.',
  input: z.strictObject({
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^\d+$/).optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    releases: z.array(release),
    base: activationBase.describe(
      'What the site publishes now, as rollback_release takes it in seen.',
    ),
    nextCursor: z.string().nullable(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const getRelease = defineOperation({
  name: 'get_release',
  title: 'Read a release',
  description:
    'Reads a release of the site: its kind, what it came from, who put it live and when, and a page of the entries and redirects it changed. Pass the nextCursor of an answer as cursor for the next page.',
  input: z.strictObject({
    id: releaseId,
    limit: z.number().int().min(1).max(500).default(100),
    cursor: z.string().regex(/^\d+$/).optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    release: release.optional(),
    changes: z
      .array(
        z.object({
          subject: z.enum(['entry', 'redirect']),
          id: z.string().describe('The id of the entry or the redirect.'),
          entryId: entryId.describe('The entry it is, or the one the redirect points to.'),
          path: z
            .string()
            .nullable()
            .describe('Its last known slugs, or the old path of the redirect.'),
          entry: z
            .object({
              collection: z.string(),
              contentVersion: servedVersion,
              locale: z.string(),
              slugPath: z.string(),
              title: z.string().nullable(),
            })
            .nullable()
            .describe('That entry now; null once deleted for ever.'),
        }),
      )
      .optional()
      .describe('A page of what it changed on the site, in the order it changed it.'),
    total: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('With ok: how many entries and redirects it changed.'),
    nextCursor: z.string().nullable().optional().describe('The cursor of the next page, or null.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const rollbackRelease = defineOperation({
  name: 'rollback_release',
  title: 'Roll back to a release',
  description:
    'Brings what the site publishes back to a release, whole, in one step: every entry, redirect and alias or state of a content version a ChangeSet changed since, publishes outside a ChangeSet included, goes back, and the site publishes a release of kind rollback. Drafts stay. A later release is a target too. Only a person signed in to the admin rolls back. unchanged: nothing changed since; taken: a slug or place it gives back is held by an entry it does not move; conflict: the site changed meanwhile.',
  input: z.strictObject({
    id: releaseId,
    seen: activationBase.describe(
      'What the site publishes as list_releases showed it: the rollback undoes what you saw, and answers conflict once it moved.',
    ),
    idempotencyKey,
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['rolled_back', 'unchanged', 'not_found', 'conflict', 'taken']),
    release: release.optional().describe('With rolled_back: the release the site publishes now.'),
    restored: z
      .array(entryId)
      .optional()
      .describe('With rolled_back: the entries whose page went back to the release.'),
  }),
  scopes: ['content:publish'],
  effect: 'write',
  outcomes: {
    rolled_back: { isError: false },
    unchanged: { isError: false },
    not_found: { isError: true },
    conflict: { isError: true },
    taken: { isError: true },
  },
})

export const restoreContentVersion = defineOperation({
  name: 'restore_content_version',
  title: 'Restore a version of the content to a release',
  description:
    'Brings the entries of one version of a collection, and its redirects, back to how the site published them at a release: each page of it published, moved or taken off since goes back, and no other version or collection changes; it answers restored with the entries whose page went back. Drafts stay, and no release is published. Only a person signed in to the admin restores. An archived version answers archived; a deleted one is refused, as rollback_release to the release before its deletion brings it back. unchanged: nothing of it changed since; taken: a slug or place it gives back is held by an entry it does not move; conflict: the site changed meanwhile.',
  input: z.strictObject({
    idempotencyKey,
    collection: collectionName,
    contentVersion: versionKey,
    release: releaseId.describe(
      'The release to bring the version back to, as list_releases lists it.',
    ),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['restored', 'unchanged', 'not_found', 'conflict', 'taken']),
    restored: z
      .array(entryId)
      .optional()
      .describe('With restored: the entries whose page went back to the release.'),
  }),
  scopes: ['content:publish'],
  effect: 'write',
  outcomes: {
    restored: { isError: false },
    unchanged: { isError: false },
    not_found: { isError: true },
    conflict: { isError: true },
    taken: { isError: true },
  },
})

export const previewChangeset = defineOperation({
  name: 'preview_changeset',
  title: 'Preview a ChangeSet',
  description:
    "Makes a link to the site as it would be with an open ChangeSet: every page of it, the ChangeSet's changes over what the site publishes now. It answers the url of the link. Give the link to the person who will look: it opens once, in their browser, within 15 minutes, and what it opens lasts an hour or until the ChangeSet changes, then they need a new link. path is the page it opens at, / when absent. The site must have its url and read previews through its HOLLWARE_PREVIEW binding.",
  input: z.strictObject({
    idempotencyKey,
    id: changesetId,
    path: z
      .string()
      .startsWith('/')
      .max(2000)
      .default('/')
      .describe('The path of the page the link opens at, such as /blog/summer/.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['ok', 'not_open', 'not_found']),
    url: z
      .string()
      .optional()
      .describe('With ok: the link, on the url of the site. It opens once.'),
    expiresAt: z.iso
      .datetime()
      .optional()
      .describe('With ok: when the link stops opening, if it was not opened.'),
    changeset: changeset.optional(),
  }),
  scopes: ['content:read'],
  effect: 'write',
  outcomes: {
    ok: { isError: false },
    not_open: { isError: true },
    not_found: { isError: true },
  },
})

export const previewEntry = defineOperation({
  name: 'preview_entry',
  title: 'Preview the draft of an entry',
  description:
    "Makes a link to the entry's page on the site with its latest revision, its draft, over what the site publishes now: the rest of the site as it is. It answers the url of the link. Give the link to the person who will look: it opens once, in their browser, within 15 minutes, and what it opens lasts an hour or until the entry is deleted, showing each new revision of it. The site must have its url, the entry a page, and the site read previews through its HOLLWARE_PREVIEW binding.",
  input: z.strictObject({ id: entryId, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['ok', 'not_found']),
    url: z
      .string()
      .optional()
      .describe('With ok: the link to the page of the entry. It opens once.'),
    expiresAt: z.iso
      .datetime()
      .optional()
      .describe('With ok: when the link stops opening, if it was not opened.'),
  }),
  scopes: ['content:read'],
  effect: 'write',
  outcomes: {
    ok: { isError: false },
    not_found: { isError: true },
  },
})

const unitChangeset = changesetId
  .optional()
  .describe(
    'Change the entry inside this open ChangeSet, as get_entry with changeset gave it: the site keeps what it has until the ChangeSet goes live.',
  )

const sectionMarkdown = z
  .string()
  .min(1)
  .describe(
    'The Markdown of one section: its heading line first, at a level that starts a section, then its text, with no other heading at that level or above.',
  )

const sectionAnchor = sectionId
  .nullable()
  .describe(
    'The id of the section to put it after, or null to put it first, after any text above the first heading.',
  )

const unitOutput = () =>
  z.object({
    receipt: operationReceipt,
    outcome: z.enum(['saved', 'unchanged', 'conflict', 'not_found', 'refused']),
    entry: entrySummary.optional(),
    markdown: markdown
      .optional()
      .describe('With saved or unchanged, the whole Markdown stored, in its canonical form.'),
    verdict: verdict.optional(),
    conflict: conflict.optional(),
    sections: sectionChanges.optional().describe('With saved, the ids of its sections.'),
  })

const UNIT_OUTCOMES = {
  saved: { isError: false },
  unchanged: { isError: false },
  conflict: { isError: true },
  not_found: { isError: true },
  refused: { isError: true },
} as const

const UNIT_WRITE =
  'Hollware writes the whole file again from it, through the contracts, as update_draft does, at the version the entry has: another change of the entry elsewhere does not stand in the way, but a hash that is no longer the one given answers conflict, with the stale ones, and nothing is saved. Read the entry again with get_entry, then decide.'

export const updateSection = defineOperation({
  name: 'update_section',
  title: 'Update a section',
  description: `Replaces one section of the body of an entry, named by its id and the hash get_entry gave it, and the section keeps its id. ${UNIT_WRITE} Use it instead of update_draft to change one part of a long entry.`,
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    section: sectionId,
    hash: unitHash,
    markdown: sectionMarkdown,
    changeset: unitChangeset,
  }),
  output: unitOutput(),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: UNIT_OUTCOMES,
})

export const insertSection = defineOperation({
  name: 'insert_section',
  title: 'Insert a section',
  description: `Adds one section to the body of an entry, after the section named, and gives it a new id. ${UNIT_WRITE}`,
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    after: sectionAnchor,
    markdown: sectionMarkdown,
    changeset: unitChangeset,
  }),
  output: unitOutput(),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: UNIT_OUTCOMES,
})

export const moveSection = defineOperation({
  name: 'move_section',
  title: 'Move a section',
  description: `Moves one section of the body of an entry, named by its id and hash, after another, and it keeps its id. ${UNIT_WRITE}`,
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    section: sectionId,
    hash: unitHash,
    after: sectionAnchor,
    changeset: unitChangeset,
  }),
  output: unitOutput(),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: UNIT_OUTCOMES,
})

export const deleteSection = defineOperation({
  name: 'delete_section',
  title: 'Delete a section',
  description: `Takes one section, named by its id and hash, out of the body of an entry. ${UNIT_WRITE}`,
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    section: sectionId,
    hash: unitHash,
    changeset: unitChangeset,
  }),
  output: unitOutput(),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: UNIT_OUTCOMES,
})

export const updateFields = defineOperation({
  name: 'update_fields',
  title: 'Update fields',
  description: `Changes only the fields of the frontmatter of an entry that it names, each with the hash get_entry gave it in fieldHashes, or null for a field it does not have yet; the body and the other fields stay as they are. A field that Hollware fills (automatic) is refused. ${UNIT_WRITE}`,
  input: z.strictObject({
    idempotencyKey,
    id: entryId,
    fields: z
      .record(
        z.string().min(1),
        z.strictObject({
          hash: unitHash
            .nullable()
            .describe('Its hash in fieldHashes, or null when the entry does not have the field.'),
          value: z
            .unknown()
            .optional()
            .describe('Its new value, as JSON; leave it out to take the field away.'),
        }),
      )
      .describe('The fields to change, by name.'),
    changeset: unitChangeset,
  }),
  output: unitOutput(),
  scopes: ['entries:write'],
  effect: 'edit',
  outcomes: UNIT_OUTCOMES,
})

export const rebaseChangeset = defineOperation({
  name: 'rebase_changeset',
  title: 'Rebase a ChangeSet',
  description:
    'Brings a ChangeSet up to date with what the site publishes now. For each entry the site published again or moved since the ChangeSet took it, it merges three versions: what the site published then, what the ChangeSet has and what the site publishes now, field by field, section by section, the order of the sections and the place, by the merge rule of each field. When every entry merges, it writes the merged revisions in one step, and the ChangeSet takes a new generation, so its approval goes void and a person approves it again. When any does not, it writes nothing and answers conflicts, by entry and unit: settle each entry with resolve_item. unchanged when nothing the ChangeSet changes was published since.',
  input: z.strictObject({ id: changesetId, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['rebased', 'unchanged', 'conflicts', 'not_found', 'not_open', 'conflict']),
    changeset: changeset.optional(),
    rebased: z
      .array(entryId)
      .optional()
      .describe('With rebased: the entries brought up to date with what the site publishes.'),
    conflicts: z
      .array(z.object({ entry: entryId, conflicts: z.array(mergeConflict) }))
      .optional()
      .describe('With conflicts: the entries that do not merge, each with its units.'),
  }),
  scopes: ['changesets:write'],
  effect: 'edit',
  outcomes: {
    rebased: { isError: false },
    unchanged: { isError: false },
    conflicts: { isError: true },
    not_found: { isError: true },
    not_open: { isError: true },
    conflict: { isError: true },
  },
})

const resolution = z
  .strictObject({
    kind: z
      .enum(['field', 'section', 'order', 'place', 'dependency'])
      .describe('The kind of the unit, as the conflict names it.'),
    field: z.string().min(1).optional().describe('With field: its name.'),
    id: z.string().min(1).optional().describe('With section or dependency: its id.'),
    take: mergeSide
      .optional()
      .describe(
        'ours keeps what the ChangeSet has, theirs takes what the site publishes now, or for a port the change carried. A dependency takes ours only: the link or reference stays as it is.',
      ),
    value: z
      .unknown()
      .optional()
      .describe(
        'With field and no take: its value, as JSON; leave both out to take the field away.',
      ),
    markdown: z
      .string()
      .nullable()
      .optional()
      .describe(
        'With section and no take: its Markdown, its heading line first, or null to delete it.',
      ),
  })
  .describe('How one unit is settled.')

export const resolveItem = defineOperation({
  name: 'resolve_item',
  title: 'Resolve an entry of a ChangeSet',
  description:
    'Settles the conflicts of one stale entry of a ChangeSet, as rebase_changeset or get_changeset with conflicts named them, at the generation you read: each unit takes ours, theirs, or a value or Markdown of its own. A field or section that does not conflict may be given a value too, such as a section whose link names an entry that moved. When every unit is settled it writes the merged revision and brings the entry up to date with what the site publishes, and the ChangeSet takes a new generation; otherwise it writes nothing and answers unresolved with the units left. An entry with a port that waits settles the port first, theirs being the change carried.',
  input: z.strictObject({
    id: changesetId,
    item: entryId.describe('The entry of the ChangeSet to settle.'),
    generation: z
      .number()
      .int()
      .min(0)
      .describe('The generation of the ChangeSet you read the conflicts at.'),
    resolutions: z.array(resolution).max(500).default([]),
    idempotencyKey,
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['resolved', 'unresolved', 'unchanged', 'conflict', 'not_found', 'not_open']),
    changeset: changeset.optional(),
    entry: entrySummary
      .optional()
      .describe('With resolved: the entry as the ChangeSet has it now.'),
    markdown: markdown.optional().describe('With resolved: the Markdown written.'),
    verdict: verdict.optional().describe('With resolved: the contracts on what was written.'),
    conflicts: z
      .array(mergeConflict)
      .optional()
      .describe('With unresolved: the units no resolution settles.'),
  }),
  scopes: ['entries:write', 'changesets:write'],
  effect: 'edit',
  outcomes: {
    resolved: { isError: false },
    unresolved: { isError: true },
    unchanged: { isError: false },
    conflict: { isError: true },
    not_found: { isError: true },
    not_open: { isError: true },
  },
})

export const portChange = defineOperation({
  name: 'port_change',
  title: 'Port a change to other versions',
  description:
    'Carries the change a revision made to a page of one version of the content to the same page, by pageKey and locale, of other versions of its collection, in one ChangeSet. For each version of to it merges three versions: the revision before it, the revision, and the page of that version as the ChangeSet has it, else as the site publishes it, else its latest revision, field by field and section by section, by the fields of that version; the page keeps its place. A page that merges is written in the ChangeSet (ported). One where that version changed the same unit otherwise waits in the ChangeSet with its conflicts, unwritten: get_changeset shows it under port, resolve_item settles it, and until then the ChangeSet is neither reviewed nor activated. A version without the page is listed in missing, an archived one in archived, and unchanged lists the pages that have the change already.',
  input: z.strictObject({
    idempotencyKey,
    revision: revisionId.describe(
      'The revision whose change is carried, as list_revisions or get_entry gives it.',
    ),
    to: z
      .array(z.string().min(1))
      .min(1)
      .max(20)
      .describe('The keys of the versions to carry it to, as describe_site lists them.'),
    changeset: changesetId.describe('The open ChangeSet that takes the change.'),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['ported', 'unchanged', 'not_found', 'not_open', 'conflict']),
    changeset: changeset.optional(),
    ported: z
      .array(entrySummary)
      .optional()
      .describe('The pages the change merged into, as the ChangeSet has them now.'),
    conflicts: z
      .array(z.object({ entry: entrySummary, conflicts: z.array(mergeConflict) }))
      .optional()
      .describe('The pages where the change waits, each with the units to settle.'),
    unchanged: z
      .array(entrySummary)
      .optional()
      .describe('The pages that have the change already: nothing is written for them.'),
    missing: z.array(z.string()).optional().describe('The versions without the page, by key.'),
    archived: z
      .array(z.string())
      .optional()
      .describe('The archived versions, by key: they take no change.'),
  }),
  scopes: ['entries:write', 'changesets:write'],
  effect: 'edit',
  outcomes: {
    ported: { isError: false },
    unchanged: { isError: false },
    not_found: { isError: true },
    not_open: { isError: true },
    conflict: { isError: true },
  },
})

export const getOperation = defineOperation({
  name: 'get_operation',
  title: 'Read an operation',
  description:
    'Reads the receipt of a change, kept 90 days, by its id or its idempotencyKey: who ran which operation, its state and its answer, withheld from who may not read it. Not sure a change went through? Repeat it with its key.',
  input: z.strictObject({
    id: operationId.optional().describe('The id of the operation, as its receipt gave it.'),
    key: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe('The idempotencyKey it ran under; give id or key.'),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    operation: operationSummary
      .extend({
        answer: z
          .record(z.string(), z.unknown())
          .nullable()
          .describe(
            'Its output, or the code, message and fix of its error; null while running, and when withheld.',
          ),
        withheld: z
          .literal(true)
          .optional()
          .describe(
            'With an answer kept back: you did not run it, and you lack the scopes it needs, your grant is for one review, or the answer is only for who ran it and an owner.',
          ),
        progress: z
          .object({
            phase: z.enum(['entries', 'redirects', 'finish']),
            copied: z.number().int(),
            done: z.number().int().describe('The entries copied, as copied counts them.'),
            total: z.number().int().nullable(),
            job: z
              .enum(['running', 'done', 'failed', 'cancelled'])
              .describe('The steps: running until the last, then done, failed or cancelled.'),
            retries: z
              .number()
              .int()
              .describe('How many times in a row its current step failed; it fails at the fifth.'),
            cancelRequestedAt: z
              .string()
              .nullable()
              .describe('When cancel_operation asked to cancel it; its next step does.'),
          })
          .optional()
          .describe(
            'With a copy of create_content_version: its phase, and the entries copied of total.',
          ),
      })
      .optional(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const cancelOperation = defineOperation({
  name: 'cancel_operation',
  title: 'Cancel an operation',
  description:
    'Cancels an operation that runs in steps, such as the copy of create_content_version: its next step stops it, deletes the version it was preparing and fails its receipt. Only who ran it may, with the scopes it ran with, or someone with site:owner. Answers cancelling, or finished when it ended, or ends, anyway.',
  input: z.strictObject({
    id: operationId.describe('The id of the operation, as its receipt gave it.'),
    idempotencyKey,
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['cancelling', 'finished', 'not_cancellable', 'not_found']),
    state: z
      .enum(['running', 'succeeded', 'refused', 'failed'])
      .optional()
      .describe('The state of its receipt now; get_operation follows it.'),
  }),
  scopes: ['content:read'],
  effect: 'destructive',
  outcomes: {
    cancelling: { isError: false },
    finished: { isError: false },
    not_cancellable: { isError: true },
    not_found: { isError: true },
  },
})

export const listOperations = defineOperation({
  name: 'list_operations',
  title: 'List the operations',
  description:
    'Lists the receipts of the changes of the site, newest first, of one operation or run when named. Pass nextCursor as cursor for the next page.',
  input: z.strictObject({
    name: z
      .string()
      .min(1)
      .optional()
      .describe('Only the receipts of this operation, such as publish.'),
    run: runId.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: operationId.optional(),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    operations: z.array(operationSummary),
    nextCursor: z.string().nullable(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

const proposalRevision = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    'For a stale change: the revision the ChangeSet had as you read it, 0 for none; revision is then the live one.',
  )

const menuRevision = z
  .number()
  .int()
  .min(0)
  .describe('The revision of the menu you read with get_menu; 0 for a new menu.')

const menuChange = z.object({
  receipt: operationReceipt,
  outcome: z.enum(['recorded', 'unchanged', 'invalid', 'conflict']),
  revision: z.number().int().optional().describe('The revision the ChangeSet holds now.'),
  currentRevision: z.number().int().optional().describe('With conflict: the revision to read.'),
  problems: z.array(problem).optional().describe('With invalid: every problem, with its fix.'),
})

export const setMenu = defineOperation({
  name: 'set_menu',
  title: 'Set a menu',
  description:
    'Sets the menu name in an open ChangeSet, to go live with it: a flat list of items, each at a depth at most one below the item before it, with a label per locale and a link to an entry, a path or a URL, or none for a heading. Keep the id of each item you read; a new item has none. Answers recorded with the revision, or conflict when the menu moved since revision. A change get_changeset marks stale is made again over the live one at the live revision, with proposal.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: menuName,
    revision: menuRevision,
    proposal: proposalRevision,
    label: menuLabel.optional(),
    items: z
      .array(
        z.strictObject({
          id: menuItemId.optional(),
          depth: z.number().int().min(0).max(MENU_LIMITS.depth),
          label: menuLabel.optional().describe('Needed in the default locale but for an entry.'),
          link: z
            .union([
              z.strictObject({
                entry: entryId,
                contentVersion: z.string().min(1).optional().describe('Pins a version.'),
              }),
              z.strictObject({ path: z.string().describe('A path of the site, such as /about/.') }),
              z.strictObject({ url: z.string().describe('An http, https or mailto URL.') }),
            ])
            .nullable()
            .default(null),
        }),
      )
      .max(MENU_LIMITS.items),
  }),
  output: menuChange,
  scopes: ['menus:manage'],
  effect: 'write',
  outcomes: {
    recorded: { isError: false },
    unchanged: { isError: false },
    invalid: { isError: true },
    conflict: { isError: true },
  },
})

export const deleteMenu = defineOperation({
  name: 'delete_menu',
  title: 'Delete a menu',
  description:
    'Deletes the menu name in an open ChangeSet, to go live with it. Answers recorded, not_found, or conflict when the menu moved since revision. A change get_changeset marks stale is made again over the live one at the live revision, with proposal.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: menuName,
    revision: menuRevision,
    proposal: proposalRevision,
  }),
  output: menuChange.extend({ outcome: z.enum(['recorded', 'not_found', 'conflict']) }),
  scopes: ['menus:manage'],
  effect: 'destructive',
  outcomes: {
    recorded: { isError: false },
    not_found: { isError: true },
    conflict: { isError: true },
  },
})

export const getMenu = defineOperation({
  name: 'get_menu',
  title: 'Get a menu',
  description:
    'Gets the menu name as stored, to change it with set_menu, and resolved for a locale (the default one when not given): each item a reader follows, with its href, and the ids of the items left out, with why. With changeset, as that ChangeSet has it.',
  input: z.strictObject({
    name: menuName,
    changeset: changesetId.optional(),
    locale: locale.optional(),
    contentVersion,
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    menu: z
      .object({
        revision: z.number().int(),
        label: menuLabel,
        items: z.array(storedMenuItem),
      })
      .optional(),
    resolved: z
      .array(
        z.object({
          id: z.string(),
          depth: z.number().int(),
          label: z.string(),
          href: z.string().nullable(),
          external: z.boolean(),
          entry: z
            .object({
              id: z.string(),
              collection: z.string(),
              contentVersion: z.string().optional(),
              locale: z.string(),
              slugPath: z.string(),
            })
            .optional(),
        }),
      )
      .optional(),
    unresolved: z
      .array(z.object({ id: z.string(), reason: z.enum(['missing', 'version', 'route']) }))
      .optional(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

const recipeRevision = z
  .number()
  .int()
  .min(0)
  .describe('The revision of the recipe you read with get_recipe; 0 for a new recipe.')

const usedBy = z
  .object({
    collections: z.array(z.string()).describe('The collections whose layout default it is.'),
    entries: z
      .array(entryId)
      .describe(
        'Entries the ChangeSet would publish that name it in their layout field, up to 100.',
      ),
  })
  .optional()
  .describe('With blocked: what names the recipe.')

const recipeChange = z.object({
  receipt: operationReceipt,
  outcome: z.enum(['recorded', 'unchanged', 'invalid', 'conflict']),
  revision: z.number().int().optional().describe('The revision the ChangeSet holds now.'),
  currentRevision: z.number().int().optional().describe('With conflict: the revision to read.'),
  problems: z.array(problem).optional().describe('With invalid: every problem, with its fix.'),
})

export const setRecipe = defineOperation({
  name: 'set_recipe',
  title: 'Set a recipe',
  description:
    'Sets the recipe name in an open ChangeSet, to go live with it: the layout of a page as a flat list of nodes, each at a depth at most one below the node before it. A node is a stack, grid, heading, text, image, link, button, spacer or slot; its props are tokens only (gap, align, width, tone, padding, columns, collapse, level, size, ratio, fit, variant, name), never CSS. A heading or text binds a field or literal text, an image a field, a link or button a field or a url and holds text; a slot shows the body or one section of it by its heading, or is left for the site to fill. Keep the id of each node you read; a new node has none. Answers recorded with the revision, or conflict when the recipe moved since revision. A change get_changeset marks stale is made again over the live one at the live revision, with proposal.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: recipeName,
    revision: recipeRevision,
    proposal: proposalRevision,
    label: recipeLabel.optional(),
    nodes: z
      .array(
        z.strictObject({
          id: recipeNodeId.optional(),
          depth: z.number().int().min(0).max(RECIPE_LIMITS.depth),
          kind: recipeNodeKind,
          props: z
            .record(z.string(), z.union([z.string(), z.number()]))
            .optional()
            .describe('Its tokens: { "gap": "md", "tone": "muted" }.'),
          bind: recipeBind.optional(),
        }),
      )
      .min(1)
      .max(RECIPE_LIMITS.nodes),
  }),
  output: recipeChange,
  scopes: ['layouts:manage'],
  effect: 'write',
  outcomes: {
    recorded: { isError: false },
    unchanged: { isError: false },
    invalid: { isError: true },
    conflict: { isError: true },
  },
})

export const deleteRecipe = defineOperation({
  name: 'delete_recipe',
  title: 'Delete a recipe',
  description:
    'Deletes the recipe name in an open ChangeSet, to go live with it. Answers recorded, not_found, conflict when the recipe moved since revision, or blocked while a layout default or an entry the ChangeSet would publish names it (usedBy).',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: recipeName,
    revision: recipeRevision,
  }),
  output: recipeChange.extend({
    outcome: z.enum(['recorded', 'not_found', 'conflict', 'blocked']),
    usedBy,
  }),
  scopes: ['layouts:manage'],
  effect: 'destructive',
  outcomes: {
    recorded: { isError: false },
    not_found: { isError: true },
    conflict: { isError: true },
    blocked: { isError: true },
  },
})

export const getRecipe = defineOperation({
  name: 'get_recipe',
  title: 'Get a recipe',
  description:
    'Gets the recipe name as stored, to change it with set_recipe, and the collections whose layout default it is. With changeset, as that ChangeSet has it. get_entry with layout reads it resolved for an entry.',
  input: z.strictObject({ name: recipeName, changeset: changesetId.optional() }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    recipe: z
      .object({
        revision: z.number().int(),
        label: recipeLabel,
        nodes: z.array(storedRecipeNode),
      })
      .optional(),
    defaultFor: z
      .array(z.string())
      .optional()
      .describe('With ok: the collections whose layout default it is.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const setLayout = defineOperation({
  name: 'set_layout',
  title: 'Set the layout of a collection',
  description:
    'Sets which recipe lays out the entries of a collection, every version of it when it has versions, in an open ChangeSet, to go live with it: default, the recipe of an entry that names none, and field, the frontmatter field whose value names another recipe; null for none, and both null takes the layout away. describe_site gives the revision; 0 when the collection has none. Answers recorded with the revision, unchanged, invalid with the problems, or conflict when the layout moved since revision. A change get_changeset marks stale is made again over the live one at the live revision, with proposal.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    collection: z
      .string()
      .min(1)
      .describe('The collection, as describe_site names it; no contentVersion.'),
    revision: z
      .number()
      .int()
      .min(0)
      .describe('The revision of its layout describe_site gave; 0 for none.'),
    proposal: proposalRevision,
    default: recipeName.nullable().describe('The recipe of an entry that names none.'),
    field: z
      .string()
      .min(1)
      .nullable()
      .describe('The frontmatter field whose value names the recipe of an entry.'),
  }),
  output: recipeChange.extend({
    revision: z
      .number()
      .int()
      .optional()
      .describe('The revision of the layout the ChangeSet holds now; none once taken away.'),
  }),
  scopes: ['layouts:manage'],
  effect: 'write',
  outcomes: {
    recorded: { isError: false },
    unchanged: { isError: false },
    invalid: { isError: true },
    conflict: { isError: true },
  },
})

const blockRevision = z
  .number()
  .int()
  .min(0)
  .describe('The revision of the block type you read with get_block_type; 0 for a new one.')

const blockUse = z.object({
  entry: entryId,
  collection: z.string(),
  revision: z
    .string()
    .nullable()
    .describe('The revision it publishes with the blocks, to give migrate_blocks; null if none.'),
  draft: z.boolean().describe('true when a draft newer than what it publishes waits.'),
  pending: z.array(changesetId).describe('The other open ChangeSets that change it.'),
})

const blockAffected = z
  .object({
    entries: z
      .array(blockUse)
      .describe(
        'The entries whose blocks the change breaks, up to 100: migrate_blocks proposes the migration of what each publishes, in the ChangeSet.',
      ),
    incompatible: z
      .array(blockUse)
      .describe(
        'The entries whose draft or revision in another ChangeSet holds the blocks: nothing rewrites them, their authors do.',
      ),
    more: z.boolean().describe('true when more entries than these hold the blocks.'),
  })
  .describe('What holds blocks of the types the ChangeSet changes.')

const blockTypeChange = z.object({
  receipt: operationReceipt,
  outcome: z.enum(['recorded', 'unchanged', 'invalid', 'conflict', 'blocked']),
  revision: z.number().int().optional().describe('The revision the ChangeSet holds now.'),
  currentRevision: z.number().int().optional().describe('With conflict: the revision to read.'),
  problems: z.array(problem).optional().describe('With invalid: every problem, with its fix.'),
  affected: blockAffected
    .optional()
    .describe(
      'With recorded or blocked: the published entries the change breaks and the drafts that hold the blocks. A ChangeSet is put live only once each broken entry has its migration in it. blocked: more than 100 entries break, and nothing is recorded.',
    ),
})

const storedBlockTypeView = z.object({
  revision: z.number().int(),
  label: blockLabel,
  description: z.string().optional(),
  props: blockProps,
  slots: z.record(blockSlotName, blockSlot),
  allowedIn: blockAllowedIn,
})

export const setBlockType = defineOperation({
  name: 'set_block_type',
  title: 'Set a block type',
  description:
    'Sets the block type name in an open ChangeSet, to go live with it: a component written in the body as ::name{props} with #slots, whose props follow a JSON Schema of an object with additionalProperties false. slots says what each slot holds: default for the content outside any #slot, blocks the types it takes ("*" for any), markdown whether it holds text, min and max how many blocks. allowedIn names the collections and whether the block stands in the body itself or only in slots. A draft of the ChangeSet may use it at once. Hollware keeps an id for every block of an entry beside it; get_entry with blocks reads them. Answers recorded with the revision and what the change breaks (affected), unchanged, invalid, conflict when the type moved since revision, or blocked when it breaks more than 100 published entries. A change get_changeset marks stale is made again over the live one at the live revision, with proposal.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: blockTypeName,
    revision: blockRevision,
    proposal: proposalRevision,
    label: blockLabel.optional(),
    description: z.string().trim().min(1).max(1000).optional(),
    props: blockProps,
    slots: z.record(blockSlotName, blockSlot).optional(),
    allowedIn: blockAllowedIn,
  }),
  output: blockTypeChange,
  scopes: ['layouts:manage'],
  effect: 'write',
  outcomes: {
    recorded: { isError: false },
    unchanged: { isError: false },
    invalid: { isError: true },
    conflict: { isError: true },
    blocked: { isError: true },
  },
})

export const deleteBlockType = defineOperation({
  name: 'delete_block_type',
  title: 'Delete a block type',
  description:
    'Deletes the block type name in an open ChangeSet, to go live with it. Answers recorded, not_found, conflict when the type moved since revision, or blocked while an entry the site publishes, a draft or another ChangeSet holds one of its blocks (affected).',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: blockTypeName,
    revision: blockRevision,
  }),
  output: blockTypeChange.extend({
    outcome: z.enum(['recorded', 'not_found', 'conflict', 'blocked']),
  }),
  scopes: ['layouts:manage'],
  effect: 'destructive',
  outcomes: {
    recorded: { isError: false },
    not_found: { isError: true },
    conflict: { isError: true },
    blocked: { isError: true },
  },
})

export const getBlockType = defineOperation({
  name: 'get_block_type',
  title: 'Get a block type',
  description:
    'Gets the block type name as stored, to change it with set_block_type. With changeset, as that ChangeSet has it, with what holds its blocks and would break (affected).',
  input: z.strictObject({ name: blockTypeName, changeset: changesetId.optional() }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    blockType: storedBlockTypeView.optional(),
    affected: blockAffected.optional(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const migrateBlocks = defineOperation({
  name: 'migrate_blocks',
  title: 'Propose a block migration',
  description:
    'Proposes, in an open ChangeSet that changes the block type name, the migration of its blocks in the entries given: from the exact revision each publishes, every block of the type gets its props renamed, filled and dropped, and keeps its id, and a person approves the ChangeSet before it goes live. It never rewrites a draft, a revision of another ChangeSet or what the ChangeSet already holds: such an entry answers in conflicts, and its author changes it. All or none: migrated when every entry was migrated, conflicts otherwise, writing nothing. Give each entry with the revision affected named.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    name: blockTypeName,
    migration: blockMigration,
    entries: z
      .array(
        z.strictObject({
          id: entryId,
          revision: z.string().min(1).describe('The revision it publishes, as affected named it.'),
        }),
      )
      .min(1)
      .max(BLOCK_LIMITS.migrations),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['migrated', 'conflicts', 'not_open']),
    migrated: z.array(entryId).optional().describe('With migrated: the entries now in it.'),
    conflicts: z
      .array(
        z.object({
          entry: entryId,
          reason: z.enum(['drifted', 'draft', 'pending', 'in_changeset', 'unchanged', 'invalid']),
          problems: z.array(problem).optional(),
        }),
      )
      .optional()
      .describe(
        'With conflicts: why each entry cannot be migrated. drifted: it publishes another revision now; draft: a newer draft waits; pending: another ChangeSet changes it; in_changeset: this ChangeSet holds it already; unchanged: it holds no block the migration changes; invalid: once migrated it still fails its contracts.',
      ),
  }),
  scopes: ['layouts:manage', 'entries:write'],
  effect: 'write',
  outcomes: {
    migrated: { isError: false },
    conflicts: { isError: true },
    not_open: { isError: true },
  },
})

export const listGrants = defineOperation({
  name: 'list_grants',
  title: 'List the grants',
  description:
    'Lists the grants of the site with what each used: an owner reads every grant, a person the grants they issued, and a grant itself. A person issues a grant in the admin, never over MCP.',
  input: z.strictObject({
    state: z
      .enum(['active', 'all'])
      .default('active')
      .describe('active: the grants that still write; all: the expired and revoked ones too.'),
  }),
  output: z.object({ outcome: z.enum(['ok']), grants: z.array(grantSummary) }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const revokeGrant = defineOperation({
  name: 'revoke_grant',
  title: 'Revoke a grant',
  description:
    'Ends a grant now: no change it makes is written after this answers, one that was waiting included. An owner revokes any grant, a person the grants they issued. A grant already revoked or expired answers ended.',
  input: z.strictObject({ id: grantId, idempotencyKey }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['revoked', 'ended', 'not_found']),
    grant: grantSummary.optional(),
  }),
  scopes: ['content:read'],
  ownAnswer: true,
  effect: 'edit',
  outcomes: {
    revoked: { isError: false },
    ended: { isError: false },
    not_found: { isError: true },
  },
})

/** Every operation, sorted by name: the order of `tools/list`. */
export const OPERATIONS = [
  abandonChangeset,
  activateChangeset,
  approveReview,
  cancelOperation,
  commentReview,
  compareContentVersions,
  compareTranslation,
  completeUpload,
  connectAnalytics,
  contentStats,
  createChangeset,
  createContentVersion,
  createDraft,
  createSite,
  deleteBlockType,
  deleteContentVersion,
  deleteEntry,
  deleteMenu,
  deleteRecipe,
  deleteSection,
  deleteSite,
  describeSite,
  disconnectAnalytics,
  enableContentVersions,
  getAnalytics,
  getAsset,
  getBlockType,
  getChangeset,
  getEntry,
  getMenu,
  getOperation,
  getRecipe,
  getRelease,
  getReview,
  getRevision,
  getStructure,
  getTranslations,
  insertSection,
  listAssetUsages,
  listAssets,
  listBackups,
  listChangesets,
  listEntries,
  listEvidence,
  listGrants,
  listOperations,
  listRedirects,
  listReleases,
  listReviews,
  listRevisions,
  makeWebhookSecret,
  migrateBlocks,
  moveEntry,
  moveSection,
  portChange,
  previewChangeset,
  previewEntry,
  publish,
  rebaseChangeset,
  recordEvidence,
  rejectReview,
  requestChanges,
  requestReview,
  requestUpload,
  resolveItem,
  restoreContentVersion,
  restoreEntry,
  restoreRevision,
  restoreSite,
  revokeGrant,
  rollbackRelease,
  scheduleUnpublish,
  search,
  setBlockType,
  setCollection,
  setContentVersionAlias,
  setLayout,
  setMenu,
  setRecipe,
  unpublish,
  updateAsset,
  updateContentVersion,
  updateDraft,
  updateFields,
  updateSection,
  updateSite,
  uploadAsset,
  validate,
] as const

export type Operation = (typeof OPERATIONS)[number]

export type OperationName = Operation['name']

/** The spec of an operation, by its name. */
export type OperationByName<Name extends OperationName> = Extract<Operation, { name: Name }>
