import { AUTOMATIC_KINDS } from '../config/automatic.ts'
import * as z from 'zod'

export const collectionName = z
  .string()
  .min(1)
  .describe('A collection of the site, as describe_site lists it.')

export const contentVersion = z
  .string()
  .min(1)
  .optional()
  .describe('A version of the content: its key, or on a read an alias; stable when absent.')

export const servedVersion = z.string().optional()

export const locale = z.string().min(1).describe('A locale of the site, as describe_site lists it.')

export const slug = z
  .string()
  .max(200)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .describe(
    "The entry's path segment: lowercase letters and digits joined by hyphens, such as edge-caching-guide.",
  )

export const entryId = z
  .string()
  .regex(/^ent_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of an entry (ent_…), as the other operations return it.')

export const revisionId = z
  .string()
  .regex(/^rev_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a revision (rev_…).')

export const version = z
  .number()
  .int()
  .min(1)
  .describe(
    'The version of the entry you read. A change against an older version answers conflict.',
  )

export const markdown = z
  .string()
  .describe(
    'The whole Markdown file: the YAML frontmatter between two --- lines, then the body. The collection schema in describe_site says what the frontmatter needs.',
  )

export const entryStatus = z.enum(['draft', 'scheduled', 'published'])

export const severity = z.enum(['error', 'warning'])

export const phase = z.enum(['write', 'publish'])

export const violation = z.object({
  contract: z.string().describe('The id of the contract.'),
  severity,
  path: z
    .string()
    .describe(
      'A JSON Pointer into { frontmatter, body }: /frontmatter/title, or /body with a line.',
    ),
  message: z.string(),
  fix: z.string().describe('What to change so that the problem goes away.'),
  line: z.number().int().min(1).optional(),
  code: z
    .string()
    .optional()
    .describe('Which problem of its contract this is, when the contract finds more than one kind.'),
  params: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .optional()
    .describe('The values the message names, for a client that says it in another language.'),
})

export const verdict = z.object({
  ok: z
    .boolean()
    .describe('Whether there are no errors. Warnings do not count, but publish asks about them.'),
  phase,
  errors: z.array(violation),
  warnings: z.array(violation),
  contractsHash: z.string().describe('A hash of the rules the content was checked against.'),
})

export const acknowledgedWarning = z.object({
  contract: z.string(),
  path: z.string(),
})

export const entrySummary = z.object({
  id: entryId,
  collection: z.string(),
  contentVersion: servedVersion,
  locale: z.string(),
  slug: z.string(),
  parent: z
    .string()
    .nullable()
    .describe('In a nested collection, the slug of its parent; null for an entry at the root.'),
  slugPath: z
    .string()
    .describe(
      "The slugs of its ancestors and its own, joined by /: what takes the place of :slug in the collection's route. Its slug alone in a flat collection.",
    ),
  position: z
    .number()
    .int()
    .nullable()
    .describe('In a nested collection, its place among its siblings, from 0; null in a flat one.'),
  path: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Where reads give it: its public path by the collection's route in its locale (the slugs of its ancestors and its own in place of :slug, or the fixed path of a singleton), for a sitemap or hreflang links; null when the collection has no route for its locale.",
    ),
  translationGroup: z.string().nullable(),
  status: entryStatus,
  version: z.number().int().min(1),
  frontmatter: z.record(z.string(), z.unknown()),
  tags: z.array(z.string()),
  hasUnpublishedChanges: z
    .boolean()
    .describe('Whether the latest revision differs from the published one.'),
  publishedAt: z.string().nullable().describe('When the entry was first published, or null.'),
  scheduledAt: z
    .string()
    .nullable()
    .describe('When a scheduled entry will be published, or null for one that is not scheduled.'),
  deletedAt: z
    .string()
    .nullable()
    .describe('When the entry went to the trash, or null for one that is not in the trash.'),
  updatedAt: z.string(),
  translationOutdated: z
    .boolean()
    .optional()
    .describe(
      "For a translation (an entry in a group, in another locale than the site's default) that records its source: whether a section or a field of what the source publishes, will publish once scheduled, or would publish with the ChangeSet read, differs from the revision of the source it was made from. A draft of the source counts for nothing until it is published, and so does a source that had no revision when the translation was written, until the translation is saved again. compare_translation says what changed; save the translation with translatedFrom naming the source's revision to bring it up to date. Absent for any other entry.",
    ),
  images: z
    .record(
      z.string(),
      z.object({
        width: z.number().int().nullable(),
        height: z.number().int().nullable(),
        srcset: z.string().nullable(),
        alt: z
          .string()
          .optional()
          .describe(
            'What the image shows, as it was uploaded; absent from a Hollware before 1.0.0-rc.5.',
          ),
      }),
    )
    .optional()
    .describe(
      'Where asset: references are read as URLs (a site over RPC or the read API, or the published view): the images its frontmatter names, by URL, with their size and srcset, to lay out a cover. Absent when it names none.',
    ),
})

export const publication = z.object({
  revision: revisionId,
  verdict: verdict.describe('The verdict of the publish phase.'),
  acknowledged: z.array(acknowledgedWarning).describe('The warnings acknowledged to publish.'),
  at: z.string(),
})

export const document = z.object({
  nodes: z.array(z.unknown()),
  frontmatter: z.record(z.string(), z.unknown()),
  meta: z.record(z.string(), z.unknown()),
})

export const sectionId = z.string().describe('The id of a section of the body, such as sec_….')

export const unitHash = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe('The SHA-256 of a section or a field, in hex, as get_entry gave it.')

export const sectionUnit = z.object({
  id: sectionId,
  heading: z
    .string()
    .nullable()
    .describe('The text of its heading; null for what comes before the first heading.'),
  level: z
    .number()
    .int()
    .min(0)
    .max(6)
    .describe('The level of its heading; 0 for what comes before the first heading.'),
  anchor: z
    .string()
    .nullable()
    .describe(
      'The id of its heading in the document and the html, what a link names after #; null for what comes before the first heading.',
    ),
  hash: unitHash.describe('The SHA-256 of its Markdown, which a change of the section names.'),
})

export const entry = entrySummary.extend({
  revision: revisionId.describe('The revision this view shows.'),
  automatic: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "The values of the fields Hollware fills (the collection's automaticFields) for this revision, as a site reads them in its frontmatter. Absent when the collection names none.",
    ),
  unpublishAt: z
    .string()
    .nullable()
    .describe('When a published entry is to be taken off the site, or null (schedule_unpublish).'),
  verdict: verdict.describe('The verdict of the contracts when this revision was written.'),
  lastPublication: publication.nullable(),
  markdown: z.string().optional(),
  document: document.optional(),
  html: z.string().optional(),
  schemaVersion: z
    .string()
    .optional()
    .describe(
      'The version of the schema of its collection when this revision was written. Absent for a revision Hollware has not sectioned yet.',
    ),
  fieldHashes: z
    .record(z.string(), unitHash)
    .optional()
    .describe(
      'The SHA-256 of each field of its frontmatter, which update_fields names. Absent in what a site reads.',
    ),
  sections: z
    .array(sectionUnit)
    .optional()
    .describe(
      'The sections of its body, split at its headings, in order and without their Markdown: what update_section, insert_section, move_section and delete_section name; with sections, the ones asked for. A site reads them with outline or sections only. Absent for a revision Hollware has not sectioned yet.',
    ),
})

export const changesetId = z
  .string()
  .regex(/^chs_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a ChangeSet (chs_…), as create_changeset and list_changesets return it.')

export const changesetStatus = z.enum(['open', 'abandoned', 'activated'])

export const changeset = z.object({
  id: changesetId,
  title: z.string().describe('What it is for, as whoever opened it said.'),
  status: changesetStatus.describe(
    'open while it takes changes; abandoned once someone dropped it, and nothing of it reached the site; activated once it went live.',
  ),
  createdBy: z.string().describe('The user who opened it, or whose token or app their agent used.'),
  createdAt: z.string(),
  updatedAt: z.string(),
  abandonedAt: z.string().nullable(),
  activatedAt: z.string().nullable().describe('When it went live, or null.'),
  releaseId: z.string().nullable().describe('The release it went live as, or null.'),
  generation: z
    .number()
    .int()
    .min(0)
    .describe('Its generation: 0 when opened, and one more with each change made in it.'),
})

export const reviewId = z
  .string()
  .regex(/^rvw_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a review (rvw_…), as publish and list_reviews return it.')

export const reviewStatus = z.enum([
  'pending',
  'approved',
  'changes_requested',
  'rejected',
  'cancelled',
])

export const review = z.object({
  id: reviewId,
  entryId,
  revision: revisionId.describe('The revision asked for.'),
  status: reviewStatus.describe(
    'pending until someone decides; cancelled when a new revision of the entry is saved.',
  ),
  requestedBy: z.string().describe('The user who asked.'),
  requestedByName: z
    .string()
    .nullable()
    .describe('The name of the user who asked, if they gave one.'),
  requestedAt: z.string(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  note: z.string().nullable().describe('What the reviewer asked to change, or null.'),
})

export const activationBase = z.object({
  releaseId: z
    .string()
    .nullable()
    .describe('The release the site publishes, or null before its first activation.'),
  activationSeq: z
    .number()
    .int()
    .min(0)
    .describe(
      'How many times what the site publishes has changed. It only rises, and drafts and ChangeSets never move it, so an approval that names it is void once it moves.',
    ),
})

export const changesetReview = z.object({
  id: reviewId,
  changeset: changesetId,
  status: reviewStatus,
  generation: z.number().int().min(0),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  requestedBy: z.string(),
  requestedAt: z.string(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decision: z.number().int().min(1).nullable().describe('1 for the first decision, then 2, 3…'),
  base: activationBase.nullable(),
  note: z.string().nullable(),
})

export const revisionSummary = z.object({
  id: revisionId,
  entryId,
  createdAt: z.string(),
  author: z.string().describe('The user who wrote it, or whose token or app their agent used.'),
  authorName: z.string().nullable(),
  via: z
    .enum(['user', 'token', 'oauth_client'])
    .describe('How it was written: by a person in the admin, a personal token, or an app.'),
  client: z
    .string()
    .nullable()
    .describe('The MCP client that wrote it, as it named itself, and its model when it said.'),
  title: z.string().nullable().describe('The title of its frontmatter, when it has one.'),
  wordCount: z.number().int(),
  errors: z.number().int().describe('How many errors the contracts reported when it was saved.'),
  warnings: z.number().int(),
  head: z.boolean().describe('Whether it is the latest revision of the entry.'),
  live: z.boolean().describe('Whether it is the revision the site shows now.'),
  published: z.boolean().describe('Whether it was ever published.'),
})

export const reviewComment = z.object({
  id: z.string(),
  author: z.string().describe('The user who wrote it, or whose token their agent used.'),
  authorName: z.string().nullable(),
  authorKind: z
    .enum(['person', 'agent'])
    .describe('Whether a person wrote it, or an agent member of the site.'),
  client: z
    .string()
    .nullable()
    .describe('The name the client gave, such as hollware-agents for the agents; null for none.'),
  body: z.string(),
  at: z.string(),
  entryId: entryId
    .nullable()
    .describe('The entry of the review the comment is about, or null for the whole review.'),
  lines: z
    .object({ from: z.number().int().min(1), to: z.number().int().min(1) })
    .nullable()
    .describe('The lines of the proposed Markdown of that entry it is about, or null.'),
})

export const reviewAgent = z.object({
  name: z.string().describe('The agent, as the site declares it.'),
  status: z
    .enum(['queued', 'commented', 'failed'])
    .describe(
      'queued until it comments on the review, commented once it did, failed when its delivery was given up.',
    ),
  required: z.boolean().describe('Whether approve_review waits for its comment, as the site asks.'),
})

export const reviewAction = z
  .enum(['publish', 'unpublish'])
  .describe('What approving the review does to the entry.')

export const conflict = z.object({
  currentVersion: z.number().int().min(1),
  headRevision: revisionId,
  stale: z
    .array(z.string())
    .optional()
    .describe(
      'With a change of sections or fields: the ids of the sections and the names of the fields whose hash is no longer the one given, or that are gone.',
    ),
})

export const sectionChanges = z
  .object({
    kept: z.array(sectionId).describe('The sections that keep the id they had.'),
    created: z.array(sectionId).describe('The sections that are new, with their new ids.'),
    deleted: z.array(sectionId).describe('The ids of the sections that are gone.'),
    ambiguous: z
      .array(
        z.object({
          index: z.number().int().min(0).describe('The section of the new body, counted from 0.'),
          id: sectionId.describe('The id it was given.'),
          rivalIds: z.array(sectionId).describe('The other ids it was as close to.'),
          rivalIndexes: z
            .array(z.number().int().min(0))
            .describe('The other sections of the new body as close to that id.'),
        }),
      )
      .describe('Where an id went to the nearest of sections that were about as alike.'),
  })
  .describe(
    'How the sections of the body, split at its headings, kept their ids from the revision before.',
  )

export const format = z.enum(['markdown', 'document', 'html'])

export const searchMode = z.enum(['fulltext', 'semantic', 'hybrid'])

export const componentDescription = z.object({
  name: z.string(),
  description: z.string().nullable(),
  example: z.string().nullable(),
  props: z.record(z.string(), z.unknown()).describe('The JSON Schema of the props.'),
})

export const contractDescription = z.object({
  id: z.string(),
  severity,
  phases: z.array(phase),
  description: z.string(),
})

export const collectionDescription = z.object({
  name: z.string(),
  schema: z.record(z.string(), z.unknown()).describe('The JSON Schema of the frontmatter.'),
  routes: z
    .record(z.string(), z.string())
    .describe(
      'The public path of an entry, per locale: with :slug, or a fixed path for a singleton, which may have none.',
    ),
  singleton: z
    .boolean()
    .optional()
    .describe(
      'Whether the collection holds one entry per locale at most (a home page, the settings of the site). Create it once per locale, then change it with update_draft.',
    ),
  translationGroupField: z
    .string()
    .nullable()
    .describe('The frontmatter field that the translations of an entry share, or null.'),
  tagsField: z.string().nullable().describe('The frontmatter field with the tags, or null.'),
  sortByField: z
    .string()
    .nullable()
    .describe(
      'The frontmatter field, a date, that orders published listings, newest first; null when they follow the date of first publication.',
    ),
  automaticFields: z
    .record(z.string(), z.enum(AUTOMATIC_KINDS))
    .optional()
    .describe(
      'The fields Hollware fills itself, by name, and how: firstPublished, lastModified, readingTime or wordCount. Do not write them: a site reads them filled.',
    ),
  components: z.array(componentDescription),
  contracts: z
    .array(contractDescription)
    .describe(
      "The collection's own contracts, checked besides the contracts of the site that every collection has.",
    ),
  maxMarkdownBytes: z.number().int(),
  styleGuide: z.string().nullable(),
  navigation: z
    .object({
      groupBy: z.string().nullable(),
      groups: z.array(z.string()).nullable(),
      orderBy: z.string().nullable(),
    })
    .optional()
    .describe(
      'How getNavigation arranges the published entries: the field that groups them, the groups in their order, and the number field that orders each group before the title. Absent when they are listed by title.',
    ),
  nesting: z
    .object({ maxDepth: z.number().int() })
    .optional()
    .describe(
      "Nested entries: create_draft takes a parent's slug, move_entry moves an entry under another or among its siblings, and an entry's path holds the slugs of its ancestors, at most maxDepth levels. Slugs stay unique in a collection and locale. Absent when entries are flat.",
    ),
  contentVersions: z
    .object({
      urlStrategy: z.string(),
      versions: z.array(
        z.object({
          key: z.string(),
          label: z.record(z.string(), z.string()),
          order: z.number(),
          copiedFrom: z.string().nullable(),
          maintenance: z.string(),
          visibility: z.string(),
          indexing: z.string(),
          state: z.string(),
        }),
      ),
      aliases: z.record(z.string(), z.string()),
    })
    .optional()
    .describe('Its versions and aliases, when it has them.'),
})

export const siteDescription = z.object({
  key: z.string(),
  locales: z.array(z.string()),
  defaultLocale: z.string(),
  localeFallbacks: z
    .record(z.string(), z.array(z.string()))
    .optional()
    .describe(
      'For a locale, the locales a reader of it gets an entry of when it has none, first one first.',
    ),
  url: z
    .string()
    .nullable()
    .describe('The public origin of the site, which starts the URL of each entry, or null.'),
  styleGuide: z.string().nullable(),
  contracts: z
    .array(contractDescription)
    .describe('The contracts every collection is checked against, before its own.'),
  collections: z.array(collectionDescription),
  menus: z.array(z.string()).optional().describe('The names of its menus, which get_menu reads.'),
  recipes: z
    .array(z.string())
    .optional()
    .describe('The names of its recipes, which get_recipe reads.'),
  blocks: z
    .array(z.string())
    .optional()
    .describe('The names of its block types, which get_block_type reads.'),
  layouts: z
    .record(
      z.string(),
      z.object({
        revision: z.number().int(),
        default: z.string().nullable(),
        field: z.string().nullable(),
      }),
    )
    .optional()
    .describe(
      'The recipe of each collection that has one: its default, the field that names another, and the revision set_layout takes.',
    ),
})

export const frontmatterFields = z
  .array(z.string().min(1))
  .min(1)
  .max(50)
  .optional()
  .describe(
    'Answer only these fields of the frontmatter of each entry, to read less; every field when not given. A field an entry has not is left out.',
  )

export const referrers = z
  .array(z.object({ entry: entrySummary, verdict }))
  .describe(
    'The published entries that would be left with a link or a reference to an entry this takes off the site, with what breaks in each: an error blocks, a warning has to be acknowledged. Fix them, or take them off too.',
  )

export const operationId = z
  .string()
  .regex(/^opn_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of an operation (opn_…), as the receipt of a change gives it.')

export const idempotencyKey = z
  .string()
  .min(1)
  .max(128)
  .optional()
  .describe(
    'Names this change: a retry with the same key and input answers what the first answered, replayed, and runs nothing again; with another input, conflict.',
  )

export const operationReceipt = z
  .object({
    id: operationId,
    key: z.string().describe('The idempotencyKey it ran under, given or made.'),
    replayed: z
      .boolean()
      .describe('true when the key had run it already: this is the answer it gave then.'),
  })
  .describe('The receipt the site keeps of this change, which get_operation reads.')
  .optional()

export const runId = z
  .string()
  .regex(/^\w[\w.:-]{0,127}$/)
  .describe('A run, as its client named it: up to 128 letters, digits and . _ : -.')

export const claim = z.object({
  type: z.enum(['model']),
  name: z.string(),
  version: z.string(),
  issuer: z
    .string()
    .describe(
      'Who asserted it: the token (token:tok_…), the app (oauth:<client id>) or the grant (grant:agt_…) of the call.',
    ),
})

export const grantId = z
  .string()
  .regex(/^agt_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a grant (agt_…), as list_grants gives it.')

const grantCount = (unit: string) =>
  z.object({
    used: z.number().int().min(0).describe(`The ${unit} it used.`),
    limit: z
      .number()
      .int()
      .min(1)
      .nullable()
      .describe(`The ${unit} it may use; null for no limit.`),
  })

export const grantSummary = z.object({
  id: grantId,
  kind: z
    .enum(['delegation', 'event', 'changeset_review'])
    .describe(
      'delegation: a person issued it; event: the delivery of an event made it; changeset_review: a person issued it to record evidence on one ChangeSet.',
    ),
  changeset: z
    .string()
    .optional()
    .describe('With changeset_review: the ChangeSet it records evidence on.'),
  agent: z.string().describe('The name of the agent member it is for.'),
  agentId: z.string().describe('The user id of that agent member.'),
  issuedBy: z.string().nullable().describe('The person who issued it; null for an event grant.'),
  intent: z.string().nullable().describe('What the person issued it for.'),
  scopes: z.array(z.string()).describe('The scopes it held when it was issued.'),
  collections: z.array(z.string()).nullable().describe('The collections it writes; null for any.'),
  paths: z
    .array(z.string())
    .nullable()
    .describe('The path prefixes it writes, a whole segment at a time; null for any.'),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
  state: z.enum(['active', 'expired', 'revoked']),
  usage: z.object({
    operations: grantCount('changes'),
    revisions: grantCount('revisions'),
    bytes: grantCount('UTF-8 bytes of Markdown'),
  }),
  createdAt: z.string(),
})

export const operationSummary = z.object({
  id: operationId,
  key: z.string(),
  name: z.string().describe('The operation it ran, such as publish.'),
  state: z
    .enum(['running', 'succeeded', 'refused', 'failed'])
    .describe(
      'A retry with its key repeats a succeeded one and runs a refused or failed one again.',
    ),
  outcome: z
    .string()
    .nullable()
    .describe('The outcome it answered, or the code of its error; null while running.'),
  actor: z.string().describe('The user who ran it, or whose token or app their agent used.'),
  agent: z
    .string()
    .nullable()
    .describe("The agent of the site, token or app that ran it; null for the admin's person."),
  onBehalfOf: z
    .string()
    .nullable()
    .describe('The person it was run for, as its client declared; the issuer of its grant.'),
  grant: z
    .string()
    .nullable()
    .describe('The grant (agt_…) it ran under, from a person or an event; null for none.'),
  run: z.string().nullable().describe('The run its client declared it part of.'),
  parent: z.string().nullable().describe('The operation its client declared it came from.'),
  claims: z
    .array(claim)
    .describe(
      'What its client claimed, such as its model, with who asserted it: recorded, never checked, never an authority.',
    ),
  inputDigest: z
    .string()
    .nullable()
    .describe(
      'v1: and the SHA-256 of its name and input in canonical JSON, its secrets left out; null on a receipt older than the digests.',
    ),
  resultDigest: z
    .string()
    .nullable()
    .describe(
      'v1: and the SHA-256 of its answer in canonical JSON, without what it showed once; null while running.',
    ),
  createdAt: z.string(),
  updatedAt: z.string(),
})
