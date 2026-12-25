import { HollwareError } from '@hollware/core'
import type { Conversion } from '@hollware/core'
import type {
  AcknowledgedWarning,
  AnalyticsProvider,
  AnalyticsSettings,
  EntryDocument,
  EntryLookup,
  EntryRef,
  PreviewTarget,
  ResolvedSite,
  Verdict,
} from '@hollware/core'

/**
 * What a ChangeSet would publish: the published site with its items over it. An item shows its own
 * revision, or the published one, or the latest one of an entry never published; at the place the
 * item moves it to. An entry the ChangeSet unpublishes is not there. With `entry`, the published
 * site with that entry's latest revision over it, as if it were the one item of a ChangeSet.
 */
export type CandidateView = { readonly changeset: string } | { readonly entry: string }

/**
 * Which revision a read returns: the latest one (MCP), the published one (RPC), or the one of a
 * ChangeSet's candidate (a preview).
 */
export type View = 'head' | 'published' | CandidateView

interface Staging {
  readonly changeset?: string | undefined
  readonly entry?: string | undefined
}

type ReferenceField = readonly [
  collection: string,
  field: unknown,
  target: string | null,
  locale: unknown,
]

/** What a client declares of the run an operation is part of: each `null` when it says nothing. */
export interface RunDeclaration {
  readonly run: string | null
  readonly parent: string | null
  readonly onBehalfOf: string | null
  /** The model the client says it runs, when it says. */
  readonly model?: { readonly name: string; readonly version: string }
}

/** What a client asserted about a call, with the principal that asserted it: never an authority. */
export interface Claim {
  readonly type: 'model'
  readonly name: string
  readonly version: string
  readonly issuer: string
}

/** Who ran an operation and for whom: what its client declared, and the agent its principal is. */
export interface RunIdentity {
  readonly run: string | null
  readonly parent: string | null
  readonly onBehalfOf: string | null
  readonly agent: string | null
  /** What its client claimed, with who asserted it; none when absent. */
  readonly claims?: readonly Claim[]
}

/** How many writes a principal may make: `false` once it made too many for now. */
export interface WriteLimiter {
  limit(key: string): Promise<boolean>
}

/** Whether a user is a person, not an agent, among the members of a site. */
export interface Members {
  isPerson(site: string, userId: string): Promise<boolean>
}

/** How much a grant may write: `null` for no limit. */
export interface GrantBudget {
  readonly operations: number | null
  readonly revisions: number | null
  readonly bytes: number | null
}

/** The review of one ChangeSet, at one generation and hash, that a grant is bound to. */
export interface GrantTarget {
  readonly changeset: string
  readonly review: string
  readonly generation: number
  readonly hash: string
  /** The drafts, what the site publishes and its definition the review read, as one digest. */
  readonly snapshot: string
}

/**
 * What a grant was issued as, which never changes: an event grant is made by the delivery of an
 * event, a delegation grant by a person for one agent member, a ChangeSet review grant by a
 * person for one agent to record evidence on one ChangeSet.
 */
export interface GrantRecord {
  readonly id: string
  readonly kind: 'event' | 'delegation' | 'changeset_review'
  readonly agentUserId: string
  readonly agent: string
  readonly issuedBy: string | null
  readonly intent: string | null
  readonly scopes: readonly string[]
  readonly expiresAt: string
  readonly budget: GrantBudget
  readonly issuedAt: string
  /** With `changeset_review`: the review it is bound to. */
  readonly target?: GrantTarget
}

/** A grant as its site keeps it: what it was issued as, whether it ended, and what it used. */
export interface StoredGrant extends GrantRecord {
  readonly revokedAt: string | null
  readonly used: {
    readonly operations: number
    readonly revisions: number
    readonly bytes: number
  }
}

/** Which grants of a site to read: `null` for any. */
export interface GrantQuery {
  readonly id: string | null
  readonly issuedBy: string | null
  readonly activeAt: string | null
}

/** The secrets of the grants, which end when a grant is revoked. */
export interface GrantSecrets {
  revoke(site: string, id: string, at: string): Promise<void>
}

/** What a ChangeSet and its site were when evidence was checked. */
export interface EvidenceSnapshot {
  readonly generation: number
  readonly hash: string
  readonly activationSeq: number
  readonly definitionVersion: number
  /**
   * The digest of the ChangeSet as a review reads it, its drafts and what the site publishes
   * included; `null` on evidence recorded before it was kept, which is never current.
   */
  readonly digest: string | null
}

/** The build of Hollware that took evidence. */
export interface EvidenceBuild {
  readonly hollware: string
  readonly pipeline: string
}

export interface EvidenceFinding {
  readonly severity: 'error' | 'warning' | 'info'
  readonly entry?: string
  readonly section?: string
  readonly path?: string
  readonly message: string
}

export interface CoveredItem {
  readonly entry: string
  readonly revision: string | null
}

export interface EvidenceWrite {
  readonly id: string
  readonly changeset: string
  readonly snapshot: EvidenceSnapshot
  readonly check: string
  readonly verdict: 'pass' | 'fail' | 'warn' | 'error'
  readonly findings: readonly EvidenceFinding[]
  readonly coverage: readonly CoveredItem[]
  readonly complete: boolean
  readonly tool: string | null
  readonly toolVersion: string | null
  readonly producerKind: 'person' | 'agent'
}

/** Evidence as its site keeps it, with who produced it as the stamp of its operation proved. */
export interface StoredEvidence extends Omit<EvidenceWrite, 'producerKind'> {
  /** The build of Hollware that recorded it, and whether that build still runs. */
  readonly build: EvidenceBuild
  readonly buildCurrent: boolean
  readonly claims: readonly unknown[] | null
  readonly producer: {
    readonly kind: 'person' | 'agent'
    readonly userId: string
    readonly tokenId: string | null
    readonly grantId: string | null
    readonly onBehalfOf: string | null
    readonly agent: string | null
  }
  readonly grantRevoked: boolean
  readonly recordedAt: string
}

export interface EvidenceQuery {
  readonly changeset: string
  readonly cursor: string | null
  readonly limit: number
  /** With a snapshot, only the evidence current at it, by the build that runs. */
  readonly current: EvidenceSnapshot | null
  /** Only the evidence recorded at this digest of the ChangeSet, as a review grant reads it. */
  readonly only?: string
}

/** One operation that changed a ChangeSet, and the credential that made it. */
export interface ChangesetContributor {
  readonly operation: string | null
  readonly actorKind: string | null
  readonly userId: string | null
  readonly tokenId: string | null
  readonly grantId: string | null
  readonly onBehalfOf: string | null
  readonly agent: string | null
}

export interface OperationStamp {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly argsHash: string
  readonly actor: Actor
  readonly identity: RunIdentity
  readonly at: string
  /** The grant its principal holds: every write is checked against it, and charged to it. */
  readonly grant?: GrantRecord
}

export type OperationState = 'running' | 'succeeded' | 'refused' | 'failed'

export interface SettledOperation extends OperationStamp {
  readonly state: Exclude<OperationState, 'running'>
  readonly outcome: string
  readonly result: Readonly<Record<string, unknown>>
  /** `v1:` and the SHA-256 of the result in canonical JSON; absent, none is kept. */
  readonly resultHash?: string
}

export interface OperationRecord {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly argsHash: string
  readonly state: OperationState
  readonly outcome: string | null
  readonly actorUserId: string
  readonly identity: RunIdentity
  /** The grant it ran under, or `null`. */
  readonly grant: string | null
  readonly resultHash: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface StoredOperation extends OperationRecord {
  readonly result: Readonly<Record<string, unknown>> | null
  /** Who ran it: a replay of its key answers only the same principal. */
  readonly actor: Actor
}

/** Who wrote a revision or a publication. */
export interface Actor {
  readonly kind: 'token' | 'user' | 'oauth_client'
  readonly userId: string
  readonly tokenId: string | null
  /** What the client said about itself (the MCP client and, when it says, the model). */
  readonly meta: Readonly<Record<string, unknown>> | null
}

/** An entry as the store holds it. */
export interface StoredEntry {
  readonly id: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  /** In a nested collection, the id of its parent, or `null` at the root. */
  readonly parentId: string | null
  /** The slug of its parent, the one before its own in `slugPath`; `null` at the root. */
  readonly parent: string | null
  /** In a nested collection, its place among its siblings, from 0; `null` in a flat one. */
  readonly position: number | null
  /** The slugs of its ancestors and its own, joined by `/`. */
  readonly slugPath: string
  readonly translationGroup: string | null
  /** The translation group readers see it in, or `null` when it is not published or has none. */
  readonly publishedGroup: string | null
  readonly status: 'draft' | 'scheduled' | 'published'
  /** Moves on every change of the entry; a write against an older one is a conflict. */
  readonly version: number
  readonly headRevision: string
  readonly publishedRevision: string | null
  /** When the entry was first published; republishing keeps it. */
  readonly publishedAt: string | null
  /** When a scheduled entry will be published, or `null`. */
  readonly scheduledAt: string | null
  /** When the entry went to the trash, or `null`. The reads leave a trashed entry out. */
  readonly deletedAt: string | null
  readonly updatedAt: string
}

/** The parent a new or moved entry goes under, as it was read: a write fails when its path moved. */
export interface EntryParent {
  readonly id: string
  readonly slugPath: string
}

/** A new entry: its address, its place in the tree and its first revision. */
export interface NewEntry extends EntryRef {
  readonly translationGroup: string | null
  readonly revision: NewRevision
  /** The tree of a nested collection: the entry gets a position, last among its siblings. */
  readonly tree?: TreeScope | null
  /** The entry it goes under; at the root when absent. */
  readonly parent?: EntryParent | null
}

/** The children of `parentId` in a collection and locale; the roots when it is `null`. */
export interface SiblingsRef {
  readonly collection: string
  readonly locale: string
  readonly parentId: string | null
}

/** A move of an entry, as its handler worked it out. */
export interface MoveWrite {
  readonly entryId: string
  readonly expectedVersion: number
  readonly slug: string
  readonly slugPath: string
  readonly parent: EntryParent | null
  readonly position: number | null
  /** The places of its siblings, old and new, the entry left out. */
  readonly positions: readonly { readonly id: string; readonly position: number }[]
  /** The path of slugs it had and has, when they differ: its descendants are rewritten. */
  readonly subtree: { readonly from: string; readonly to: string } | null
  readonly events: readonly { readonly entryId: string; readonly event: OutboxEvent }[]
  /** The published entries the move changes the path of, the entry included, with the paths they had. */
  readonly redirects: readonly {
    readonly entryId: string
    readonly fromSlug: string
    readonly fromPath: string
  }[]
  /** The ids and statuses of the descendants as the move read them: another write since is a retry. */
  readonly descendants: string
  /** The paths the entry and its descendants take: redirects from them are dropped. */
  readonly livePaths: readonly string[]
  readonly tree: TreeScope | null
  readonly basis?: DefinitionBasis
  /** The references of error severity to the slug it leaves, which none of the published entries of these locales may hold when it is written. */
  readonly naming?: {
    readonly fields: readonly ReferenceField[]
    readonly keys: readonly string[]
    readonly locales: readonly string[]
  }
}

/** An entry of a subtree, as a move rewrites its path. */
export type TreeNode = StoredEntry

/** A revision as the store holds it. */
export interface StoredRevision {
  readonly id: string
  readonly entryId: string
  /** The whole file, frontmatter included: the source of truth. */
  readonly markdown: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly document: EntryDocument
  readonly comarkVersion: string
  readonly pipelineVersion: string
  readonly wordCount: number
  /** The words of its code blocks, apart from `wordCount`. */
  readonly codeWords: number
  /** The verdict of the `write` phase when the revision was written. */
  readonly verdict: Verdict
  readonly tags: readonly string[]
  readonly actor: Actor
  /** The translation group it was written in, which its publication puts the entry in. */
  readonly translationGroup: string | null
  /** What it translates, or `null` for a revision that is no translation. */
  readonly translatedFrom: TranslationSource | null
  readonly createdAt: string
}

/** The revision of another locale of its translation group that a translation was made from. */
export interface TranslationSource {
  readonly locale: string
  /** `null` when the entry of that locale had no revision when the translation was written. */
  readonly revisionId: string | null
}

/** What a revision of a translation is to its source. */
export interface TranslationState {
  readonly locale: string
  readonly outdated: boolean
}

/** A revision in the history of an entry: who, when, what the contracts said; no Markdown. */
export interface HistoryRevision {
  readonly id: string
  readonly entryId: string
  readonly createdAt: string
  readonly actorKind: 'user' | 'token' | 'oauth_client'
  readonly actorUserId: string
  readonly actorMeta: Readonly<Record<string, unknown>> | null
  readonly authorName: string | null
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly wordCount: number
  readonly verdict: Verdict
  /** Whether a publication ever published it. */
  readonly published: boolean
}

/** An entry with the revision of the view that was asked for. */
export interface EntryView {
  readonly entry: StoredEntry
  readonly revision: StoredRevision
}

/**
 * What a listing needs of a revision: its frontmatter and tags, never the Markdown or the
 * document, which can weigh megabytes on a page of a hundred entries.
 */
export interface RevisionSummary {
  readonly id: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly tags: readonly string[]
  /** What the fields Hollware fills are made from (`automaticFields` of a collection). */
  readonly wordCount: number
  readonly codeWords: number
  readonly createdAt: string
}

/** An entry with the summary of the revision of the view that was asked for. */
export interface EntrySummaryView {
  readonly entry: StoredEntry
  readonly revision: RevisionSummary
}

/** A publish or an unpublish, as `publications` keeps it. */
export interface StoredPublication {
  readonly id: string
  readonly entryId: string
  readonly action: 'publish' | 'unpublish'
  readonly revisionId: string | null
  readonly verdict: Verdict | null
  readonly acknowledged: readonly AcknowledgedWarning[]
  readonly actor: Actor
  readonly createdAt: string
}

/** A section of the body of a revision, as Hollware stores it beside the revision. */
export interface StoredSection {
  /** Its id, kept from the revision before when it is the same section. */
  readonly id: string
  /** The text of its heading; `null` for what comes before the first heading. */
  readonly heading: string | null
  /** The level of its heading; 0 for what comes before the first heading. */
  readonly level: number
  /** The SHA-256 of its Markdown. */
  readonly hash: string
  /** Where its Markdown starts and ends in the file, in UTF-16 code units. */
  readonly mdStart: number
  readonly mdEnd: number
  /** The nodes of the document it spans, from `nodeStart` up to `nodeEnd`. */
  readonly nodeStart: number
  readonly nodeEnd: number
}

/** A block of the body of a revision, with the id Hollware holds for it beside the revision. */
export interface StoredBlock {
  /** Its id, kept from the revision before when it is the same block. */
  readonly id: string
  /** Its type. */
  readonly name: string
  /** The id of the block it is in, or `null` in the body itself. */
  readonly parent: string | null
  /** The slot of that block, `default` outside any `#slot`; `null` in the body itself. */
  readonly slot: string | null
  /** The SHA-256 of its name, props and content. */
  readonly hash: string
  /** The line of the file it starts at, or `null`. */
  readonly line: number | null
  /** The indexes that lead to its node in the document. */
  readonly path: readonly number[]
}

/** An entry whose published revision holds blocks of the types asked for. */
export interface BlockUse {
  readonly entryId: string
  readonly collection: string
  /** The revision it publishes, when that revision holds those blocks; `null` otherwise. */
  readonly revisionId: string | null
  /** Whether it has a draft newer than what it publishes, or publishes nothing. */
  readonly draft: boolean
  /** The other open ChangeSets that change the entry. */
  readonly pending: readonly string[]
}

/** A revision a block migration proposes for an entry, made from what it publishes. */
export interface BlockMigrationItem {
  readonly entryId: string
  /** The revision it publishes, which the proposal was made from: written only while it still is. */
  readonly published: string
  readonly revision: NewRevision
  readonly translationGroup: string | null
}

/** The release a site publishes, or `null` before its first activation, and the schema version of a revision, or `null` while it is not sectioned. */
export interface PublishedStamp {
  readonly release: string | null
  readonly schemaVersion: string | null
}

/** What Hollware stores beside a revision, so that a change can name one of its parts. */
export interface RevisionUnits {
  readonly schemaVersion: string
  readonly fieldHashes: Readonly<Record<string, string>>
  readonly sections: readonly StoredSection[]
}

/** A revision to append. The store adds its id and time. */
export interface NewRevision {
  readonly markdown: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly document: EntryDocument
  readonly comarkVersion: string
  readonly pipelineVersion: string
  readonly wordCount: number
  readonly codeWords: number
  readonly verdict: Verdict
  readonly tags: readonly string[]
  readonly actor: Actor
  /** The version of the schema of its collection when it was written. */
  readonly schemaVersion: string
  /** The SHA-256 of the canonical JSON of each field of its frontmatter. */
  readonly fieldHashes: Readonly<Record<string, string>>
  readonly sections: readonly StoredSection[]
  /** Its blocks in the order they are written; none when its collection has no block types. */
  readonly blocks?: readonly StoredBlock[]
  /** What it translates, or `null` for a revision that is no translation. */
  readonly translatedFrom: TranslationSource | null
}

/** The collections a redirect may leave, those it may reach, and the locales of both. */
export interface RedirectPlaces {
  readonly from: readonly string[]
  readonly to: readonly string[]
  readonly locales: readonly string[]
}

export interface ListQuery {
  readonly collection: string
  readonly locale?: string
  /** Without `locale`, the only locales listed. */
  readonly locales?: readonly string[]
  readonly tag?: string
  readonly status?: StoredEntry['status']
  /** The entries in the trash instead of the others; the published view has none. */
  readonly trashed?: boolean
  readonly changedSince?: string
  readonly view: View
  /**
   * The field of the frontmatter that orders the collection (`sortBy`), or `null`: a candidate
   * orders a revision of its own by it, as a publication would.
   */
  readonly sortField?: string | null
  readonly limit: number
  /** The `nextCursor` of the previous page. */
  readonly cursor?: string
  /**
   * Outside the head view, what each indexed field must match, all at once: in the published view
   * by the index, in a candidate by the frontmatter of the revision it shows.
   */
  readonly where?: readonly FieldMatch[]
  /** Outside the head view, the indexed field to order by, in place of the sort key. */
  readonly orderBy?: FieldOrder
  /**
   * The locales listed after `locale`, in order, in one page with it: an entry of one is left out
   * when an earlier locale has its translation, by its translation group, or else by its path.
   */
  readonly fallbacks?: readonly string[]
}

/** The column of the index of fields a field is kept in: its strings, or its numbers and booleans. */
export type IndexColumn = 'text' | 'number'

/** A comparison of the values a field has in the index; `in` takes a list. */
export interface FieldComparison {
  readonly op: 'eq' | 'ne' | 'in' | 'lt' | 'lte' | 'gt' | 'gte'
  readonly value: string | number | readonly (string | number)[]
}

/**
 * What one indexed field must match: a value of it meets every comparison (and exists, with
 * `present: true`), or, with `present: false`, the entry has no value of it.
 */
export interface FieldMatch {
  readonly field: string
  readonly column: IndexColumn
  readonly present: boolean | null
  readonly compare: readonly FieldComparison[]
}

/** An indexed field to order a listing by; entries without a value of it are left out. */
export interface FieldOrder {
  readonly field: string
  readonly column: IndexColumn
  readonly ascending: boolean
}

/** A full-text search of the published entries of a site. */
export interface SearchQuery {
  /** What the person or the agent typed: its words are matched, its punctuation is not. */
  readonly text: string
  /** Only these collections, before ranking; every collection when absent. */
  readonly collections?: readonly string[]
  readonly locale?: string
  /** Any of these locales, in place of `locale`. */
  readonly locales?: readonly string[]
  readonly limit: number
  /** The least score a match by meaning must reach (0 to 1); full text ignores it. */
  readonly minScore?: number
}

/** Which page to find in other versions of its content. */
export interface AlternatesQuery {
  readonly collections: readonly string[]
  readonly locale: string
  readonly page:
    | { readonly entryId: string }
    | { readonly slugPath: string }
    | { readonly slug: string }
}

/** The entries the items of a menu link to, each to find in the collection it is served from. */
export interface MenuTargetsQuery {
  readonly locale: string
  readonly links: readonly { readonly entry: string; readonly collection: string }[]
}

/**
 * The entries of some collections whose layout field names a recipe: `named` it, or one not in
 * `except`; or, by `scopes`, the entries a change breaks a layout of, or with `held` those it
 * leaves broken as they were.
 */
export type LayoutNamesQuery =
  | ({
      readonly collections: readonly string[]
      readonly field: string
      readonly limit: number
    } & ({ readonly named: string } | { readonly except: readonly string[] }))
  | {
      readonly scopes: readonly LayoutScope[]
      readonly held: boolean
      readonly limit: number
    }

export interface LayoutNameRow {
  readonly id: string
  readonly collection: string
  /** The recipe that lays the entry out, named by its field or the default of its collection. */
  readonly recipe: string
  /** By `scopes`: the recipe that laid it out before the change; `null` when none did. */
  readonly was?: string | null
}

/** The uses of an asset to list: in one locale or all, a page after `after`. */
export interface AssetUsagesQuery {
  readonly assetId: string
  readonly locale: string | null
  readonly limit: number
  readonly after: AssetUsagePosition | null
  /** Only the uses that show the asset's alt: an image or a field with no alt of its own. */
  readonly withoutOwnAlt: boolean
}

/** Where a use sits in the order of a listing: published, draft, then ChangeSet uses. */
export interface AssetUsagePosition {
  readonly rank: number
  readonly id: string
}

export type AssetUsageState = 'published' | 'draft' | 'changeset'

/** A reference to an asset in a revision an entry publishes, drafts or proposes in a ChangeSet. */
export interface AssetUsageRow {
  readonly position: AssetUsagePosition
  readonly state: AssetUsageState
  readonly entry: {
    readonly id: string
    readonly collection: string
    readonly locale: string
    readonly slug: string
    readonly slugPath: string
    readonly status: 'draft' | 'scheduled' | 'published'
  }
  readonly revisionId: string
  readonly changesetId: string | null
  readonly source: 'frontmatter' | 'body'
  readonly jsonPath: string
  readonly kind: 'image' | 'link' | 'field'
  readonly section: { readonly id: string; readonly heading: string | null } | null
  readonly ownAlt: string | null
}

/** The alt of an asset, a page of its uses and how many there are by state. */
export interface AssetUsages {
  readonly alt: string
  readonly usages: readonly AssetUsageRow[]
  readonly counts: Readonly<Record<AssetUsageState, number>>
}

/** The page of `collection` in the locale that serves a link to `entry`. */
export interface MenuTargetRow {
  readonly entry: string
  readonly collection: string
  readonly target: EntrySummaryView
}

/** Pages of other versions, by where a link puts them, to find in one version. */
export interface LinkedPagesQuery {
  readonly publishing?: readonly string[]
  readonly retiring?: readonly string[]
  readonly changeset?: string
  readonly collection: string
  readonly pages: readonly {
    readonly collection: string
    readonly locale: string
    readonly slugPath: string
  }[]
}

/** A page a link names, and the path of the same page in the version asked for. */
export interface LinkedPage {
  readonly collection: string
  readonly locale: string
  readonly slugPath: string
  readonly to: string
}

/** A published entry by its collection and the path of its slugs. */
export interface PlacedPage {
  readonly collection: string
  readonly slugPath: string
}

/** An entry that a search found, best first. */
export interface SearchHit {
  readonly entry: EntrySummaryView
  /** The words around the match in the text, the match between `[` and `]`. */
  readonly snippet: string
  /** How well it matches: higher is better. */
  readonly score: number
  /** The piece of the entry a match by meaning found (`VectorMetadata.piece`); none for full text. */
  readonly piece?: number
}

/** An entry close to another by meaning, and how close: higher is closer. */
export interface RelatedEntry {
  readonly id: string
  readonly score: number
}

/** The answer to a write that the store could not make. */
export type WriteRefusal =
  | { readonly outcome: 'conflict'; readonly currentVersion: number; readonly headRevision: string }
  | { readonly outcome: 'not_found' }
  | { readonly outcome: 'taken'; readonly field: 'slug' | 'translationGroup'; readonly by: string }
  | { readonly outcome: 'too_large'; readonly bytes: number; readonly limit: number }

/** The status of a review (v0.3). */
export type ReviewStatus = 'pending' | 'approved' | 'changes_requested' | 'rejected' | 'cancelled'

/** A request to publish a revision, and what was decided about it. */
export interface StoredReview {
  readonly id: string
  readonly entryId: string
  readonly revisionId: string
  readonly status: ReviewStatus
  /** The warnings the person who asked acknowledged. */
  readonly acknowledged: readonly AcknowledgedWarning[]
  readonly requestedBy: string
  /** The name of the user who asked, or `null` when they gave none. */
  readonly requestedByName: string | null
  readonly requestedAt: string
  readonly decidedBy: string | null
  readonly decidedAt: string | null
  readonly note: string | null
}

/** What approving a review does to one of its entries. */
export type ReviewAction = 'publish' | 'unpublish'

/** One entry of a review: active while the review is pending. */
export interface StoredReviewItem {
  readonly reviewId: string
  readonly entryId: string
  /** The revision to publish, or `null` for an unpublish. */
  readonly revisionId: string | null
  /** The revision published when the review was asked, or `null`. */
  readonly baseRevisionId: string | null
  readonly action: ReviewAction
  readonly excluded: boolean
  readonly active: boolean
}

/** One entry to unpublish at the version read, as an approval writes it. */
export interface UnpublishWrite {
  readonly entryId: string
  readonly expectedVersion: number
  readonly actor: Actor
  readonly event: OutboxEvent | null
  readonly tree?: TreeScope | null
}

/**
 * The tree of a nested collection in a locale. A write that changes it holds its invariants in
 * the same batch, or writes nothing: each path is its parent's and its slug, no entry is
 * published under one that is not, none is deeper than the depth the site's definition has now
 * (`maxDepth` when it has none), and siblings out of the trash have distinct positions.
 */
export interface TreeScope {
  readonly collection: string
  readonly locale: string
  readonly maxDepth: number
}

export type AgentRunStatus = 'queued' | 'commented' | 'failed'

/** How far an agent got with a review. */
export interface StoredAgentRun {
  readonly agent: string
  readonly status: AgentRunStatus
}

/** A comment on a review (v0.6). */
export interface StoredReviewComment {
  readonly id: string
  readonly reviewId: string
  /** The entry of the review it is about, and its lines, or `null`. */
  readonly entryId: string | null
  readonly lines: { readonly from: number; readonly to: number } | null
  readonly authorId: string
  readonly authorName: string | null
  /** Whether a person wrote it, or an agent member of the site. */
  readonly authorKind: 'person' | 'agent'
  /** What the client that wrote it said about itself, or `null`. */
  readonly authorMeta: Readonly<Record<string, unknown>> | null
  readonly body: string
  readonly createdAt: string
}

/** A scheduled publication, as the cron trigger reads it. */
export interface StoredSchedule {
  readonly id: string
  readonly entryId: string
  readonly scheduledAt: string
  /** The version the entry had once scheduled; another one means it changed since. */
  readonly version: number
  /** The schedules of a group published together share it; `null` for an entry alone. */
  readonly group: string | null
  /** How many entries the group was scheduled with: with fewer left, none of it is published. */
  readonly groupSize: number | null
  readonly acknowledged: readonly AcknowledgedWarning[]
  readonly actor: Actor
  /** When the actor scheduled it. */
  readonly askedAt: string
}

/** Work of the cron trigger that failed and is to be tried again; a group goes as one. */
export type DueWorkId =
  | { readonly kind: 'schedule'; readonly id: string; readonly group: string | null }
  | { readonly kind: 'unpublish' | 'activation'; readonly id: string }

/** An old slug of an entry that moved, and the slug it has now. */
export interface StoredRedirect {
  readonly id: string
  readonly collection: string
  readonly locale: string
  readonly from: string
  readonly to: string
  /** The collection of the entry it goes to: another one once its version is deleted. */
  readonly toCollection: string
  /** The locale of the entry it goes to: another one once its version is deleted toward a path. */
  readonly toLocale: string
  /** The path of slugs it is a redirect from: the path the entry had. */
  readonly fromSlugPath: string
  /** The path of slugs of the entry it goes to: its slug alone in a flat collection. */
  readonly toSlugPath: string
  readonly entryId: string
  readonly createdAt: string
  /** Whether an entry the view publishes has the path it is a redirect from. */
  readonly served?: boolean
}

/** An unpublication at a time, as the cron reads it. */
export interface StoredUnpublish {
  readonly id: string
  readonly entryId: string
  readonly unpublishAt: string
  readonly actor: Actor
  /** When the actor scheduled it. */
  readonly askedAt: string
}

export interface ChangesetEntryView extends EntryView {
  readonly born: boolean
  readonly changed: boolean
  readonly revised: boolean
  readonly unpublish: boolean
  readonly changedAt: string | null
  readonly movedFrom: { readonly slug: string; readonly slugPath: string } | null
  /** The revision the site published when the ChangeSet took the entry, or `null`. */
  readonly baseRevision: string | null
  /** The path of slugs the site had the entry at when the ChangeSet took it, or `null`. */
  readonly basePlace: string | null
  /** A change `port_change` carried to the entry that waits for `resolve_item`, or `null`. */
  readonly port: PendingPort | null
  /** The block type whose migration `migrate_blocks` proposed for the entry, or `null`. */
  readonly blockMigration: string | null
}

export interface PendingPort {
  /** The revision before the change, or `null` when the change is the first revision. */
  readonly base: string | null
  readonly revision: string
}

/** A revision `port_change` carries, with its entry and the revision before it on the same line. */
export interface PortSource {
  readonly entryId: string
  readonly collection: string
  readonly locale: string
  readonly pageKey: string
  readonly revision: PortRevision
  readonly base: PortRevision | null
}

export interface PortRevision {
  readonly id: string
  readonly markdown: string
  readonly frontmatter: Readonly<Record<string, unknown>>
}

/** One entry `port_change` or `resolve_item` writes in a ChangeSet. */
export interface PortItem {
  readonly entryId: string
  /** The version the entry has in the ChangeSet as it was read: written only while it still has it. */
  readonly expectedVersion: number
  readonly revision: NewRevision | null
  readonly translationGroup: string | null
  /** The change that waits on the entry; `null` clears it. */
  readonly port: PendingPort | null
}

export interface RebaseItem {
  readonly entryId: string
  readonly base: string | null
  /** The path of slugs the site has the entry at now, which the rebase takes as its base. */
  readonly basePlace: string
  /** Whether the merge gave the entry the site's place: the ChangeSet's move is dropped. */
  readonly dropMove: boolean
  readonly revision: NewRevision | null
  readonly translationGroup: string | null
}

/** An entry of a ChangeSet as a review of it saw it. */
export interface ReviewedItem {
  readonly entry: string
  /** Its revision in the ChangeSet, or `null` when it keeps the site's Markdown. */
  readonly revision: string | null
  /** The path of slugs the ChangeSet moves it to, or `null`. */
  readonly slugPath: string | null
  readonly unpublish: boolean
}

/** What an entry of a ChangeSet does when the ChangeSet goes live, as its handler worked it out. */
export interface ActivationItem {
  readonly entryId: string
  readonly collection: string
  readonly locale: string
  /** Created in the ChangeSet: it leaves it for the site. */
  readonly born: boolean
  /** The version the site has it at, read before the write; a born entry has none. */
  readonly version: number | null
  /** The revision of the ChangeSet it is published at, copied to the site's history. */
  readonly revision: {
    readonly from: string
    readonly id: string
    readonly verdict: Verdict
    readonly acknowledged: readonly AcknowledgedWarning[]
    readonly sortKey: string
  } | null
  /** Where a born entry goes. */
  readonly place: {
    readonly slug: string
    readonly slugPath: string
    readonly parentId: string | null
    readonly position: number | null
  } | null
  /** How an entry of the site moves, with what it was before. */
  readonly move: {
    readonly from: { readonly slug: string; readonly slugPath: string }
    readonly write: MoveWrite
  } | null
  readonly unpublish: boolean
  /** The event of what happens to it: published, or unpublished. */
  readonly event: OutboxEvent | null
}

/** The activation of a ChangeSet, written whole or not at all. */
export interface ActivationWrite {
  readonly changeset: string
  readonly generation: number
  readonly hash: string
  readonly review: string
  readonly baseSeq: number
  readonly releaseId: string
  readonly genesisId: string
  readonly actor: Actor
  readonly replacedDrafts: readonly string[]
  readonly items: readonly ActivationItem[]
  readonly trees: readonly TreeScope[]
  /** The definition it puts live with its entries, or `null` when it changes none. */
  readonly definition: DefinitionWrite | null
  /** The definition it was checked against: nothing is written once the site holds another. */
  readonly basis: DefinitionBasis
  /** The scheduled job that runs it: it is written only while the job is still scheduled. */
  readonly job?: string
}

/**
 * A collection whose layout a change touches. Each entry gets the recipe its `field` names, or
 * `default` when it names none (no string, or an empty one), after the change, and by `was` before
 * it (`null`: the collection served nothing). The entry breaks when its recipe is none of `ok`,
 * and the break is the change's when the recipe differs from the one before or is one of `fresh`.
 */
export interface LayoutScope {
  readonly collection: string
  readonly field: string | null
  readonly default: string | null
  readonly was: { readonly field: string | null; readonly default: string | null } | null
  /** The recipes that lay out the collection after the change. */
  readonly ok: readonly string[]
  /** The recipes that break it in a way they did not before. */
  readonly fresh: readonly string[]
}

export interface DefinitionChange {
  readonly path: readonly string[]
  readonly value: string | null
}

export interface ChangesetDefinition {
  readonly version: number
  readonly definition: string | null
  readonly changes: readonly DefinitionChange[]
}

/** A change of the definition a ChangeSet holds, with what it was made over. */
export interface PendingDefinitionChange extends DefinitionChange {
  /** The live value at its path when the ChangeSet first recorded it: `[value]`, `[]` for none, `null` unknown. */
  readonly base: string | null
  /** How many times the ChangeSet recorded it: the first record is 1. */
  readonly revision: number
}

/** The definition of the site and the changes of it a ChangeSet holds. */
export interface HeldDefinition extends ChangesetDefinition {
  readonly changes: readonly PendingDefinitionChange[]
}

/** A change to record: written only while the ChangeSet holds it at `expected`, 0 for none. */
export interface RecordedDefinitionChange extends DefinitionChange {
  /** The live value at its path as the writer read it: `[value]` or `[]` for none. */
  readonly base: string
  readonly expected: number
  /** Whether a change that went stale takes `base` again, reconciled over the live value. */
  readonly reconciled?: boolean
  /** Recorded only while the live value at its path is at the revision of this base. */
  readonly live?: string | undefined
}

export interface DefinitionWrite {
  readonly expected: number
  readonly definition: string
  readonly changes: readonly {
    readonly path: readonly string[]
    readonly before: string | null
    readonly after: string | null
  }[]
  readonly promotions: readonly { readonly from: string; readonly to: string }[]
  /** The versions it deletes, each path of whose published pages redirects where it says. */
  readonly deletions: readonly EditionDeletion[]
  /** The redirects its promotions and deletions write, as `redirectPlan` answered them. */
  readonly redirects: readonly PlannedRedirect[]
  /** The redirects to a page of a deleted version that it points at the page that answers it. */
  readonly retargets: readonly Retarget[]
  /** The production its redirects were planned on: written once anything else changed it, a conflict. */
  readonly seq?: number
  readonly event: OutboxEvent
  /** Whether each revision it writes must be above every one its path had: a rollback's are. */
  readonly fresh?: boolean
}

/** A redirect a write puts at a path, over the one that was there: `source` is the page it was. */
export interface PlannedRedirect {
  readonly collection: string
  readonly locale: string
  readonly fromSlug: string
  readonly fromPath: string
  readonly entryId: string
  readonly source: string
}

export interface Retarget {
  readonly from: string
  readonly to: string
}

export interface EditionDeletion {
  readonly from: string
  readonly to: { readonly collection: string } | { readonly entry: string }
}

export interface UnmatchedPage {
  readonly locale: string
  readonly slugPath: string
}

/** Two internal collections of one family to compare, page by page. */
export interface EditionComparisonQuery {
  readonly from: string
  readonly to: string
  readonly view: 'published' | 'head'
  readonly locale: string | null
  readonly only: ComparedPage['kind'] | null
  readonly limit: number
  readonly cursor: string | null
}

export interface ComparedSection {
  readonly id: string
  readonly heading: string | null
  readonly hash: string
}

/** One side of a compared page; its sections and field hashes only when the page changed. */
export interface ComparedSide {
  readonly id: string
  readonly slug: string
  readonly slugPath: string
  readonly sections: readonly ComparedSection[]
  readonly fields: Readonly<Record<string, string>>
}

export interface ComparedPage {
  readonly pageKey: string
  readonly locale: string
  readonly kind: 'onlyIn' | 'changed' | 'identical'
  readonly from: ComparedSide | null
  readonly to: ComparedSide | null
}

export interface EditionComparison {
  readonly pages: readonly ComparedPage[]
  readonly nextCursor: string | null
}

/** An activation that waits for its time. */
export interface ScheduledActivation {
  readonly id: string
  readonly runAt: string
}

/** What a person approved and scheduled: the activation runs only while it still holds. */
export interface ActivationIntention {
  readonly generation: number
  readonly hash: string
  readonly review: string
  readonly baseSeq: number
}

/** A scheduled activation whose time came. */
export interface DueActivation {
  readonly id: string
  readonly changeset: string
  readonly runAt: string
  readonly actor: Actor
  /** When the actor scheduled it. */
  readonly askedAt: string
  readonly intention: ActivationIntention
}

/** What a due job of an activation did: activated, or failed with why. */
export interface ActivationJobRun {
  readonly id: string
  readonly changeset: string
  readonly runAt: string
  readonly actor: Actor
  readonly release: string | null
  readonly failure: string | null
}

/** A release of the site: what it published after an activation. */
export interface StoredRelease {
  readonly id: string
  readonly seq: number
  readonly previousId: string | null
}

export type ActivationAnswer =
  | {
      readonly outcome: 'activated'
      readonly release: StoredRelease
      readonly replacedDrafts: readonly string[]
    }
  | { readonly outcome: 'not_open' | 'conflict' | 'taken' }

/** A release of the site, as the list of releases shows it. */
export interface StoredReleaseRecord {
  readonly id: string
  readonly kind: 'genesis' | 'changeset' | 'rollback'
  readonly seq: number
  readonly previousId: string | null
  readonly changesetId: string | null
  readonly generation: number | null
  readonly hash: string | null
  readonly targetId: string | null
  readonly createdBy: string | null
  readonly createdAt: string
}

/** One change of what production shows, by the count it raised. */
export interface ProductionChange {
  readonly seq: number
  readonly subject: 'entry' | 'redirect'
  readonly id: string
  readonly entryId: string
  readonly path: string | null
  readonly entry: {
    readonly collection: string
    readonly locale: string
    readonly slugPath: string
    readonly title: string | null
  } | null
}

/** What production shows of an entry. */
export interface EntryProduction {
  readonly publishedRev: string | null
  readonly publishedAt: string | null
  readonly publishedSortKey: string | null
  readonly slug: string
  readonly slugPath: string
  readonly parentId: string | null
  readonly position: number | null
}

/** A redirect production serves. */
export interface RedirectProduction {
  readonly collection: string
  readonly locale: string
  readonly fromSlug: string
  readonly fromPath: string
  readonly entryId: string
}

/** What production showed at a release, against what it shows now, for each subject that moved. */
export interface RollbackPlan {
  readonly base: ProductionBase
  readonly entries: readonly {
    readonly id: string
    readonly collection: string
    readonly locale: string
    readonly before: EntryProduction
    readonly now: EntryProduction & { readonly trashed: boolean }
    /** The translation group readers see it in at each. */
    readonly groups: { readonly before: string | null; readonly now: string | null }
  }[]
  readonly redirects: readonly {
    readonly id: string
    readonly before: RedirectProduction | null
    readonly now: RedirectProduction | null
  }[]
  /** The definition now, and the value each path a ChangeSet changed since had at the release. */
  readonly definition: {
    readonly version: number
    readonly definition: string | null
    readonly before: readonly DefinitionChange[]
  }
}

/** A rollback, written whole or not at all. */
export interface RollbackWrite {
  readonly target: string
  readonly releaseId: string
  readonly base: ProductionBase
  readonly actor: Actor
  readonly entries: readonly {
    readonly id: string
    readonly before: EntryProduction
    readonly published: boolean
    readonly event: OutboxEvent | null
  }[]
  readonly redirects: RollbackPlan['redirects']
  readonly trees: readonly TreeScope[]
  readonly definition: DefinitionWrite | null
  /** The definition it was checked against: nothing is written once the site holds another. */
  readonly basis: DefinitionBasis
}

export type RollbackAnswer =
  | {
      readonly outcome: 'rolled_back'
      readonly release: StoredRelease
    }
  | { readonly outcome: 'conflict' | 'taken' }

export type EditionRestore = Pick<
  RollbackWrite,
  'base' | 'actor' | 'entries' | 'redirects' | 'trees' | 'basis'
>

export interface NotOpen {
  readonly outcome: 'not_open'
}

export interface StoredChangeset {
  readonly id: string
  readonly title: string
  readonly status: 'open' | 'abandoned' | 'activated'
  readonly createdBy: string
  /** The token that opened it, or `null` for a person or an app. */
  readonly createdByToken: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly abandonedAt: string | null
  readonly activatedAt: string | null
  readonly releaseId: string | null
  /** How many changes it took: each write in it makes the next generation. */
  readonly generation: number
}

/** What production is: the release the site publishes and the count of its changes. */
export interface ProductionBase {
  readonly releaseId: string | null
  readonly activationSeq: number
}

/** The review of a ChangeSet at one generation, and the decision on it. */
export interface StoredChangesetReview {
  readonly id: string
  readonly changeset: string
  readonly status: 'pending' | 'approved' | 'changes_requested' | 'rejected' | 'cancelled'
  readonly generation: number
  readonly hash: string
  readonly requestedBy: string
  readonly requestedAt: string
  readonly decidedBy: string | null
  readonly decidedAt: string | null
  readonly decision: number | null
  readonly base: ProductionBase | null
  readonly note: string | null
  /** The entries it reviews, as the ChangeSet had them at its generation; `null` when unknown. */
  readonly items: readonly ReviewedItem[] | null
}

/** The links that open the candidate of a ChangeSet, or an entry's draft, once, in a person's browser. */
export interface PreviewGrants {
  mint(grant: {
    readonly site: string
    readonly target: PreviewTarget
    readonly origin: string
    readonly createdBy: string
  }): Promise<{ readonly ticket: string; readonly expiresAt: string }>
}

/** The daily backups of the sites, where they are kept (R2: `backup/run.ts`). */
export interface Backups {
  /** The backups of a site, newest first: the date of each (YYYY-MM-DD) and its size. */
  list(site: string): Promise<readonly { readonly date: string; readonly bytes: number }[]>
}

/** The definition a write was judged against, by the version of the site's store that holds it. */
export interface DefinitionBasis {
  readonly version: number
  /** What the site published, by its `activationSeq`, for a write judged against its other entries. */
  readonly seq?: number
}

/** One entry of a publication: what `publish` and `publishGroup` write for it. */
export interface PublishWrite {
  readonly entryId: string
  readonly expectedVersion: number
  readonly verdict: Verdict
  readonly acknowledged: readonly AcknowledgedWarning[]
  readonly actor: Actor
  /** What orders the entry in published listings. */
  readonly sortKey: string
  /** The event of the publication, written to the outbox in the same batch. */
  readonly event?: OutboxEvent | null
  readonly tree?: TreeScope | null
  /** The definition its verdict read: the publication is refused once the site holds another. */
  readonly basis?: DefinitionBasis
  /** Where the entry stood when it was checked: elsewhere by now, it is checked again. */
  readonly place?: Pick<StoredEntry, 'slugPath' | 'position'>
  /** The published entries its verdict counted on: gone or elsewhere by now, it is checked again. */
  readonly targets?: readonly Pick<StoredEntry, 'id' | 'slugPath'>[]
}

/** An event for the outbox: its id and what subscribers get, as JSON. */
export interface OutboxEvent {
  readonly id: string
  readonly payload: string
}

/** A new entry whose slug or translation an entry in the trash holds: restore that one. */
export interface InTrash {
  readonly outcome: 'in_trash'
  readonly view: EntryView
}

/**
 * The reads of the store leave out an entry in the trash, in every view: for the operations it is
 * not there until it is restored. Only `listEntries` with `trashed` reads the trash.
 */
export interface ContentStore {
  /**
   * The same store, whose writes carry an operation: the first batch that writes inserts its
   * receipt, running, and every publication, release and change of production it makes points to it.
   */
  within(operation: OperationStamp): ContentStore
  /** The receipt of an operation, by its id or its key, or `null`. */
  findOperation(
    site: string,
    ref: { readonly id: string } | { readonly key: string },
  ): Promise<StoredOperation | null>
  /** A page of the receipts, newest first, after the cursor (the id of the last one), of one name and run. */
  listOperations(
    site: string,
    query: {
      readonly limit: number
      readonly cursor: string | null
      readonly name: string | null
      readonly run: string | null
    },
  ): Promise<OperationRecord[]>
  /**
   * Writes what an operation answered on its receipt, which it inserts when no write did; it
   * throws when another operation holds the key and runs or succeeded.
   */
  settleOperation(site: string, settled: SettledOperation): Promise<boolean>
  /** How far the copy of a content version an operation started went, or `null` when it started none. */
  copyProgress(site: string, operation: string): Promise<CopyProgress | null>
  /** The copies that run, each with the version it fills and the operation that started it. */
  copiesRunning(site: string): Promise<ReadonlyMap<string, string>>
  /**
   * Asks the job of an operation to stop at its next step: `requested`, `ended` when it ended or
   * readied what it made, `none` when the operation runs no job.
   */
  cancelJob(site: string, operation: string, at: string): Promise<'requested' | 'ended' | 'none'>
  /** Records a grant as it was issued; refused with `limit_reached` past the grants of a site. */
  recordGrant(site: string, grant: GrantRecord): Promise<void>
  /** Ends grants of a site from `at`; one that had ended keeps its end. */
  revokeGrants(site: string, ids: readonly string[], at: string): Promise<void>
  /** The grants of a site, newest first. */
  listGrants(site: string, query: GrantQuery): Promise<StoredGrant[]>
  /**
   * Records evidence under the operation that stamps the batch, its producer taken from that
   * stamp; `null` when the ChangeSet is not open at the snapshot or the site moved from it.
   */
  recordEvidence(site: string, write: EvidenceWrite): Promise<StoredEvidence | null>
  /** A page of the evidence of a ChangeSet, newest first; with `current`, the current only. */
  listEvidence(site: string, query: EvidenceQuery): Promise<StoredEvidence[]>
  /** How many pieces of evidence of a ChangeSet are current at a snapshot, and how many stale. */
  evidenceTally(
    site: string,
    changeset: string,
    current: EvidenceSnapshot,
    only?: string,
  ): Promise<{ readonly current: number; readonly stale: number }>
  /** Everyone whose credential changed a ChangeSet, by the operation they changed it with. */
  changesetContributors(site: string, changeset: string): Promise<ChangesetContributor[]>
  /** The entry with that collection, locale and slug, in the given view, or `null`. */
  findEntry(site: string, ref: EntryRef, view: View): Promise<EntryView | null>
  /** The entry with that id, in the given view, or `null`. */
  findEntryById(site: string, id: string, view: View): Promise<EntryView | null>
  /** Every place of the entry an entry or revision id names, in the trash and every ChangeSet too. */
  placesOf(
    site: string,
    id: string,
  ): Promise<readonly Pick<StoredEntry, 'collection' | 'slugPath'>[]>
  /**
   * A page of entries. The `head` view is ordered by the last change, the `published` view by
   * the published sort key, newest first; ties go by id. The cursor is opaque.
   */
  listEntries(
    site: string,
    query: ListQuery,
  ): Promise<{ readonly entries: readonly EntrySummaryView[]; readonly nextCursor: string | null }>
  /**
   * The published entries whose title, tags or text hold every word of the query, best first:
   * the title weighs most, then the tags, then the text (bm25).
   */
  searchEntries(site: string, query: SearchQuery): Promise<readonly SearchHit[]>
  /** The entries of those ids that the view has, in the order of the ids. */
  findSummaries(
    site: string,
    ids: readonly string[],
    view: View,
  ): Promise<readonly EntrySummaryView[]>
  /**
   * Up to `limit` published entries of these collections whose links the store holds for no
   * routes `routes` of their published revision: the id, that revision and the href of each link
   * of its body.
   */
  unlinked(
    site: string,
    collections: readonly string[],
    routes: string,
    limit: number,
    after?: string,
  ): Promise<
    readonly {
      readonly id: string
      readonly collection: string
      readonly revision: string
      readonly pipeline: string
      readonly hrefs: readonly string[]
      /** Its Markdown, while the pipeline that parsed it is not the one that runs. */
      readonly markdown: string | null
    }[]
  >
  /** Holds the links of these revisions, by the entry each names under the routes `routes`, while each is its entry's published revision at the pipeline version read, in place of what those revisions held under those routes. */
  recordLinks(
    site: string,
    routes: string,
    read: readonly {
      readonly id: string
      readonly revision: string
      readonly pipeline: string
      readonly links: readonly { readonly target: string; readonly href: string }[]
    }[],
  ): Promise<void>
  /**
   * The published entries after the id `after`, by id, with their collection,
   * locale and the href of each link held under `routes` that names one of the keys, `collection/locale/slug`, or a slug
   * a redirect to one of the entries `to` leaves, or one of the redirects `dropped` names as `collection/locale/slug:…`
   * or `collection/locale/path:…`.
   */
  linksTo(
    site: string,
    query: {
      readonly routes: string
      readonly keys: readonly string[]
      readonly to: readonly string[]
      readonly dropped?: readonly string[]
      readonly after: string
      readonly limit: number
    },
  ): Promise<
    readonly {
      readonly id: string
      readonly collection: string
      readonly locale: string
      readonly hrefs: readonly string[]
    }[]
  >
  /**
   * The published entries of the collections, after the id `after` and in the order of their ids,
   * with the collection, the locale and the href of each link held under `routes` that names a
   * page of the site.
   */
  linksIn(
    site: string,
    query: {
      readonly routes: string
      readonly collections: readonly string[]
      readonly after: string
      readonly limit: number
    },
  ): ReturnType<ContentStore['linksTo']>
  /**
   * The published entries after the id `after`, by id, with their collection, locale and published frontmatter, whose
   * published frontmatter names in a field given for their collection one of the keys,
   * `target/locale/slug`, the locale the field's or else the entry's.
   */
  referencingIn(
    site: string,
    fields: readonly ReferenceField[],
    keys: readonly string[],
    after: string,
    limit: number,
  ): Promise<
    readonly {
      readonly id: string
      readonly collection: string
      readonly locale: string
      readonly frontmatter: string
    }[]
  >
  /** The children of an entry, or the roots, that the view has, by their position. */
  childrenOf(site: string, ref: SiblingsRef, view: View): Promise<readonly EntrySummaryView[]>
  /** Every entry below the one at `slugPath`, the trash included, by their paths. */
  descendantsOf(
    site: string,
    ref: { readonly collection: string; readonly locale: string; readonly slugPath: string },
  ): Promise<readonly TreeNode[]>
  /** The entries of a collection and locale with those slugs that the view has, in their order. */
  summariesBySlug(
    site: string,
    ref: { readonly collection: string; readonly locale: string },
    slugs: readonly string[],
    view: View,
  ): Promise<readonly EntrySummaryView[]>
  /** The most levels a path of the collection has, the trash included; 0 without entries. */
  deepestDepth(site: string, collection: string): Promise<number>
  /**
   * The id of the entry that moved from the path of `ref`, or, failing that, from its slug, the
   * latest first; `null` when none did.
   */
  redirectOf(
    site: string,
    ref: EntryRef & { readonly slugPath: string; readonly excluding?: readonly string[] },
  ): Promise<{
    readonly entryId: string
    readonly exact: boolean
    readonly fromSlug: string
    readonly fromPath: string
  } | null>
  /**
   * The published entries of `collections` in the locale with the page key of the entry, or of the
   * published entries of `collections` at that path or slug: the same page in other versions.
   */
  alternatesOf(site: string, query: AlternatesQuery): Promise<readonly PlacedPage[]>
  /**
   * For each link, the entry of its collection in the locale that the view has: the same page key
   * in the linked entry's locale, the same translation group in another.
   */
  menuTargets(site: string, query: MenuTargetsQuery, view: View): Promise<readonly MenuTargetRow[]>
  /** The entries a view publishes whose layout field names a recipe, as the query asks. */
  layoutNames(site: string, query: LayoutNamesQuery, view: View): Promise<readonly LayoutNameRow[]>
  /** The blocks of a revision in the order they are written. */
  blocksOf(site: string, revisionId: string): Promise<readonly StoredBlock[]>
  /**
   * The entries whose published revision, newer draft or revision in another open ChangeSet holds
   * a block of one of `names`, at most `limit`, but those `changeset` revises, with what else
   * waits on each.
   */
  blockUses(
    site: string,
    query: {
      readonly names: readonly string[]
      readonly limit: number
      readonly changeset: string
      readonly entries?: readonly string[]
    },
  ): Promise<readonly BlockUse[]>
  /** The uses of an asset of the site, or `null` when the site has no such asset. */
  assetUsages(site: string, query: AssetUsagesQuery): Promise<AssetUsages | null>
  /** The published pages of `pages` that `collection` has too, by page key and locale, with its path. */
  linkedPages(site: string, query: LinkedPagesQuery): Promise<readonly LinkedPage[]>
  /** The entries closest to one by meaning, closest first; `[]` when it has no vectors. */
  relatedOf(site: string, entryId: string): Promise<readonly RelatedEntry[]>
  /**
   * The entries of a translation group, one per locale, in the given view; in `head`, with what
   * waits for its time once the ChangeSet named is live.
   */
  listTranslations(
    site: string,
    collection: string,
    translationGroup: string,
    view: View,
    within?: Staging,
  ): Promise<readonly EntrySummaryView[]>
  /**
   * The entries of a translation group that go live at their time, as they will be then: with a
   * ChangeSet, once it is live, which takes its entries out of their scheduled groups.
   */
  waitingTranslations(
    site: string,
    collection: string,
    translationGroup: string,
    within?: Staging,
  ): Promise<readonly EntrySummaryView[]>
  /**
   * The entry that holds a translation group in a locale once the ChangeSet is live, or now
   * without one: no other may take it, whatever readers see.
   */
  holderOfGroup(
    site: string,
    changeset: string | null,
    place: {
      readonly collection: string
      readonly locale: string
      readonly translationGroup: string
      readonly except: string | null
    },
  ): Promise<string | null>
  /** What cross-entry contracts read, scoped to the site. */
  lookup(site: string, changeset?: string | null): EntryLookup
  /** The latest publish or unpublish of an entry, or `null`. */
  lastPublication(site: string, entryId: string): Promise<StoredPublication | null>
  /** What a read of what is published names beside a revision of the site. */
  publishedAs(site: string, revisionId: string): Promise<PublishedStamp>
  /** The revisions of an entry, newest first, a page after `cursor`. */
  listRevisions(
    site: string,
    entryId: string,
    limit: number,
    cursor: { readonly createdAt: string; readonly id: string } | null,
  ): Promise<readonly HistoryRevision[]>
  /**
   * Of each revision among `revisionIds` that translates another locale, by its id: that locale,
   * and whether the sections or fields of the entry there differ, in what it publishes or would
   * publish with a ChangeSet, from the revision the translation was made from.
   */
  translationStates(
    site: string,
    revisionIds: readonly string[],
    against: 'published' | { readonly changeset: string },
  ): Promise<ReadonlyMap<string, TranslationState>>
  /**
   * The version of the schema, the hash of each field and the sections in order stored beside a
   * revision, or `null` while the backfill has not reached a revision written before Hollware
   * stored them.
   */
  unitsOf(site: string, revisionId: string): Promise<RevisionUnits | null>
  /** One revision of the site by its id, with its Markdown, or `null`. */
  findRevision(
    site: string,
    id: string,
  ): Promise<(HistoryRevision & { readonly markdown: string }) | null>
  /**
   * Creates an entry at version 1 with its first revision, as a draft. A slug or a translation
   * that an entry in the trash holds is `in_trash`, by that entry. Under a parent whose path is no
   * longer `parent.slugPath`, or that went to the trash, or when the tree would break, nothing is
   * written: `tree_changed`.
   */
  createEntry(
    site: string,
    entry: NewEntry,
  ): Promise<
    | { readonly outcome: 'saved'; readonly view: EntryView }
    | WriteRefusal
    | InTrash
    | { readonly outcome: 'tree_changed' }
  >
  /**
   * Moves a draft to the trash, if it is still at `expectedVersion`: the entry gets its
   * `deletedAt` and the next version, and its pending review is cancelled in the same batch. No
   * row is deleted. An entry that is published or scheduled is `not_draft`, and one with a child
   * out of the trash `has_children`: nothing is written.
   */
  trashEntry(
    site: string,
    write: {
      readonly entryId: string
      readonly expectedVersion: number
      readonly tree?: TreeScope | null
    },
  ): Promise<
    | { readonly outcome: 'trashed' | 'not_draft' | 'has_children'; readonly view: EntryView }
    | Extract<WriteRefusal, { readonly outcome: 'conflict' | 'not_found' }>
  >
  /**
   * Brings an entry back from the trash as the draft it was, at the next version; not while its
   * parent is in the trash (`parent_in_trash`).
   */
  restoreEntry(
    site: string,
    entryId: string,
    depths?: Readonly<Record<string, number>>,
  ): Promise<
    | { readonly outcome: 'restored'; readonly view: EntryView }
    | { readonly outcome: 'not_trashed' | 'parent_in_trash'; readonly view: EntryView }
    | { readonly outcome: 'not_found' }
  >
  /**
   * Appends a revision and makes it the head, if the entry is still at `expectedVersion`. In
   * one batch: the revision, its tags (only where the revision was inserted), the cancellation of
   * a pending review, which asked for another revision, and the entry.
   */
  appendRevision(
    site: string,
    write: {
      readonly entryId: string
      readonly expectedVersion: number
      readonly translationGroup: string | null
      readonly revision: NewRevision
    },
  ): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal>
  /**
   * Publishes the head revision, if the entry is still at `expectedVersion` and the site at the
   * definition of its `basis` (`definition_changed`), and appends the publication with its verdict
   * and acknowledged warnings. A pending review of the entry is
   * approved by the actor in the same batch: what it asked for is published.
   */
  publish(
    site: string,
    write: PublishWrite,
  ): Promise<
    | { readonly outcome: 'published'; readonly view: EntryView }
    | WriteRefusal
    | { readonly outcome: 'tree_changed' | 'definition_changed' }
  >
  /**
   * Publishes the head revisions of a group of entries in one batch, all or none: every
   * entry must still be at its `expectedVersion`. Answers the first alone, as a group of documents
   * may be larger than an answer of the SiteStore. A refusal names the entry that caused it.
   */
  publishGroup(
    site: string,
    writes: readonly PublishWrite[],
  ): Promise<
    | { readonly outcome: 'published'; readonly first: EntryView }
    | (WriteRefusal & { readonly entryId: string })
    | { readonly outcome: 'tree_changed' | 'definition_changed' }
  >
  /**
   * Schedules the publication of an entry that is not published, if it is still at
   * `expectedVersion`: the entry becomes `scheduled` at the next version, and its schedule keeps
   * the acknowledged warnings and the actor for the cron trigger.
   */
  schedule(
    site: string,
    write: {
      readonly entryId: string
      readonly expectedVersion: number
      readonly scheduledAt: string
      readonly acknowledged: readonly AcknowledgedWarning[]
      readonly actor: Actor
    },
  ): Promise<{ readonly outcome: 'scheduled'; readonly view: EntryView } | WriteRefusal>
  /**
   * Schedules the publication of a group at one time, all of them or none: each entry, still at
   * its `expectedVersion` and not published, becomes `scheduled` at the next version, and their
   * schedules share a group, which the cron trigger publishes in one step.
   */
  scheduleGroup(
    site: string,
    write: {
      readonly members: readonly { readonly entryId: string; readonly expectedVersion: number }[]
      readonly scheduledAt: string
      readonly acknowledged: readonly AcknowledgedWarning[]
      readonly actor: Actor
    },
  ): Promise<
    | { readonly outcome: 'scheduled'; readonly first: EntryView }
    | (WriteRefusal & { readonly entryId: string })
  >
  /** The schedules of a group, the first scheduled first. */
  groupSchedules(site: string, group: string): Promise<readonly StoredSchedule[]>
  /** The schedules whose time has come, at most 50, oldest first: one put back counts from then. */
  dueSchedules(site: string, now: string): Promise<readonly StoredSchedule[]>
  /** Puts work that failed behind what is due now, so that what fails leaves the others their turn. */
  putBack(site: string, work: DueWorkId): Promise<void>
  /**
   * Drops these schedules and takes their entries back to drafts. Answers the ones it dropped: one
   * replaced or cancelled since is not among them, and its entry stays as it is. `null`, with
   * nothing written, once the site left the definition of `judgedBy` or is in the trash.
   */
  cancelSchedules(
    site: string,
    ids: readonly string[],
    judgedBy: number | undefined,
  ): Promise<readonly string[] | null>
  /**
   * Gives an entry another slug, parent or position while it is at `expectedVersion`, in one
   * batch: the paths of its descendants follow `subtree`, its siblings take `positions`, its old
   * slug stays as a redirect when `redirect` says so, and each event goes out for an entry that is
   * published. When the parent or the descendants changed since they were read, or the tree would
   * break, nothing is written: `tree_changed`; when the definition its slug was judged by changed,
   * `definition_changed`.
   */
  moveEntry(
    site: string,
    write: MoveWrite,
  ): Promise<
    | { readonly outcome: 'moved'; readonly view: EntryView }
    | WriteRefusal
    | { readonly outcome: 'tree_changed' | 'definition_changed' }
  >
  /** The redirects of the site to the entries `view` reads, newest first, a page after `cursor`. */
  listRedirects(
    site: string,
    query: {
      readonly collection?: string
      readonly locale?: string
      /** The only places a redirect may leave and reach, or any. */
      readonly within?: RedirectPlaces
      readonly limit: number
      readonly cursor: { readonly createdAt: string; readonly id: string } | null
      readonly view: View
    },
  ): Promise<readonly StoredRedirect[]>
  /** Opens a ChangeSet. */
  createChangeset(
    site: string,
    write: { readonly title: string; readonly actor: Actor },
  ): Promise<StoredChangeset>
  /** A ChangeSet of the site, by its id, or `null`. */
  findChangeset(site: string, id: string): Promise<StoredChangeset | null>
  /** The ChangeSets of the site with this status, newest first, a page after `cursor`. */
  listChangesets(
    site: string,
    query: {
      readonly status: StoredChangeset['status']
      readonly limit: number
      readonly cursor: { readonly createdAt: string; readonly id: string } | null
    },
  ): Promise<readonly StoredChangeset[]>
  /**
   * The release the site publishes, and how many times what it publishes has changed: that count
   * only rises, and a draft never moves it.
   */
  productionBase(site: string): Promise<ProductionBase>
  /**
   * Puts a ChangeSet live in one batch: nothing is written unless it is still open at the
   * generation, the approval is still the last decision and the site still at its base.
   */
  activateChangeset(site: string, write: ActivationWrite): Promise<ActivationAnswer>
  /** The releases of the site, newest first, a page after `cursor`. */
  listReleases(
    site: string,
    query: { readonly limit: number; readonly cursor: number | null },
  ): Promise<readonly StoredReleaseRecord[]>
  /** A release of the site and the changes of production it made, or `null`. */
  findRelease(
    site: string,
    id: string,
  ): Promise<{
    readonly release: StoredReleaseRecord
    readonly changes: readonly ProductionChange[]
  } | null>
  /** What production showed at a release, for every subject changed since. */
  rollbackPlan(site: string, release: StoredReleaseRecord): Promise<RollbackPlan>
  /**
   * Brings production back to a release in one batch: nothing is written unless the site is still
   * at the base it was planned on.
   */
  rollbackRelease(site: string, write: RollbackWrite): Promise<RollbackAnswer>
  /** Writes a restore of one version, whole, only while the site publishes what `base` says. */
  restoreEdition(
    site: string,
    write: EditionRestore,
  ): Promise<{ readonly outcome: 'restored' | 'conflict' | 'taken' }>
  /**
   * Keeps what a person approved, to plan and check again at its time with the actor that
   * scheduled it; it replaces the one the ChangeSet had scheduled.
   */
  scheduleActivation(
    site: string,
    job: {
      readonly id: string
      readonly runAt: string
      readonly changeset: string
      readonly actor: Actor
      readonly intention: ActivationIntention
    },
  ): Promise<ScheduledActivation>
  /** Cancels the activation scheduled for a generation of a ChangeSet: the one cancelled, or `null`. */
  cancelActivation(
    site: string,
    changeset: string,
    generation: number,
  ): Promise<ScheduledActivation | null>
  /** The scheduled activation of a ChangeSet, or `null`. */
  scheduledActivation(site: string, changeset: string): Promise<ScheduledActivation | null>
  /** The scheduled activations due at `now`, oldest first. */
  dueActivations(site: string, now: string): Promise<readonly DueActivation[]>
  /**
   * Marks a scheduled activation failed with why; `false` once it is no longer scheduled, and
   * `null` as `cancelSchedules`.
   */
  failActivation(
    site: string,
    id: string,
    failure: string,
    judgedBy: number | undefined,
  ): Promise<boolean | null>
  /** Abandons a ChangeSet that is open; `null` when there is no open one with that id. */
  abandonChangeset(site: string, id: string): Promise<StoredChangeset | null>
  /** A review of a ChangeSet by its id, or `null`. */
  findChangesetReview(site: string, id: string): Promise<StoredChangesetReview | null>
  /** The review of the ChangeSet that waits for a decision, or `null`. */
  pendingChangesetReview(site: string, changeset: string): Promise<StoredChangesetReview | null>
  /** The last decision on the ChangeSet, or `null` before the first. */
  lastChangesetDecision(site: string, changeset: string): Promise<StoredChangesetReview | null>
  /**
   * Asks for the review of an open ChangeSet at the generation it has, cancelling a pending one of
   * an earlier generation: `conflict` with the pending one of this generation, `changed` when the
   * ChangeSet is not open at that generation any more.
   */
  requestChangesetReview(
    site: string,
    write: {
      readonly changeset: string
      readonly generation: number
      readonly hash: string
      readonly userId: string
      readonly items: readonly ReviewedItem[]
    },
  ): Promise<{
    readonly outcome: 'pending_review' | 'conflict' | 'changed'
    readonly review: StoredChangesetReview | null
  }>
  /**
   * Decides a pending review of a ChangeSet. An approval names the generation and the activation it
   * read, and the definition it was judged against, and answers `changed` unless the review, the
   * ChangeSet and the site are still at them.
   */
  decideChangesetReview(
    site: string,
    write: {
      readonly id: string
      readonly status: 'approved' | 'changes_requested' | 'rejected'
      readonly userId: string
      readonly note: string | null
      readonly base: (ProductionBase & { readonly generation: number }) | null
      readonly basis?: DefinitionBasis
    },
  ): Promise<
    | {
        readonly outcome: 'decided' | 'not_pending' | 'changed'
        readonly review: StoredChangesetReview
      }
    | { readonly outcome: 'not_found' }
  >
  /** The entry as an open ChangeSet has it, by collection, locale and slug, or `null`. */
  findEntryIn(site: string, changeset: string, ref: EntryRef): Promise<ChangesetEntryView | null>
  /** The entry as an open ChangeSet has it, by its id, or `null`. */
  findEntryByIdIn(site: string, changeset: string, id: string): Promise<ChangesetEntryView | null>
  /** The entries a ChangeSet changes, as it has them, the latest change first. */
  changesetItems(site: string, changeset: string): Promise<readonly ChangesetEntryView[]>
  /** The definition of the site, and the changes of it a ChangeSet holds, by path; none with `null`. */
  changesetDefinition(site: string, changeset: string | null): Promise<HeldDefinition>
  /** The highest revision the value at `path` had live, in a release or in any ChangeSet; 0 for none. */
  definitionCeiling(site: string, path: readonly string[]): Promise<number>
  /**
   * The redirects that promotions and deletions write, by the pages the site publishes once the
   * ChangeSet `changeset` (or none) is live: `null` when a page of a deleted version has nowhere to go.
   */
  redirectPlan(
    site: string,
    query: {
      readonly promotions: DefinitionWrite['promotions']
      readonly deletions: readonly EditionDeletion[]
      readonly changeset: string | null
      /** The redirects the moves of the ChangeSet leave, each as `[collection/locale/path, entry]`. */
      readonly kept: readonly (readonly [string, string])[]
      /** The redirects the moves of the ChangeSet remove, as `collection/locale/slug:…` or `…/path:…`. */
      readonly dropped: readonly string[]
    },
  ): Promise<Pick<DefinitionWrite, 'redirects' | 'retargets' | 'seq'> | null>
  /** Writes a change of the definition outside a ChangeSet: `conflict` once it moved, or broke a guard. */
  writeDefinition(site: string, write: DefinitionWrite): Promise<'written' | 'conflict'>
  /** Published pages of `from` that `to` publishes neither with their pageKey nor at their path. */
  unmatchedPages(site: string, from: string, to: string): Promise<readonly UnmatchedPage[]>
  /** The highest number of a version of `family` the entries hold, those in the trash too: 1 for none. */
  versionsHeld(site: string, family: string): Promise<number>
  /** The pages of two collections joined by pageKey and locale, by pageKey: one side, changed or identical. */
  compareEditions(site: string, query: EditionComparisonQuery): Promise<EditionComparison>
  /**
   * Records changes of the definition in an open ChangeSet, each replacing the one at its path, in
   * one batch: `conflict` when one is no longer at its `expected` record, or names a revision taken.
   */
  recordDefinitionChanges(
    site: string,
    changeset: string,
    changes: readonly RecordedDefinitionChange[],
  ): Promise<'recorded' | 'not_open' | 'conflict'>
  /**
   * Brings entries of an open ChangeSet up to date with what the site publishes, in one batch:
   * written only while the ChangeSet is at `generation` and the site publishes each entry at
   * its `base`, or not at all.
   */
  rebaseIn(
    site: string,
    changeset: string,
    write: { readonly generation: number; readonly items: readonly RebaseItem[] },
  ): Promise<
    | { readonly outcome: 'rebased' | 'conflict' | 'not_open' }
    | {
        readonly outcome: 'too_large'
        readonly entryId: string
        readonly bytes: number
        readonly limit: number
      }
  >
  /** A revision of the site that no other ChangeSet holds, with the revision before it, or `null`. */
  portSource(site: string, revision: string, changeset: string): Promise<PortSource | null>
  /** The entries of `collections` with the page key and locale an open ChangeSet sees, by collection. */
  pagesOf(
    site: string,
    changeset: string,
    page: {
      readonly pageKey: string
      readonly locale: string
      readonly collections: readonly string[]
    },
  ): Promise<ReadonlyMap<string, string>>
  /**
   * Writes the revisions a block migration proposes in an open ChangeSet at `generation`, each
   * marked as the migration of `block`, in one batch: only while each entry still publishes the
   * revision it was made from, has no newer draft and is in no ChangeSet.
   */
  migrateBlocksIn(
    site: string,
    changeset: string,
    write: {
      readonly generation: number
      readonly block: string
      readonly items: readonly BlockMigrationItem[]
    },
  ): Promise<
    | { readonly outcome: 'migrated' | 'conflict' | 'not_open' }
    | {
        readonly outcome: 'too_large'
        readonly entryId: string
        readonly bytes: number
        readonly limit: number
      }
  >
  /**
   * Writes the entries `port_change` or `resolve_item` carries a change to in an open ChangeSet,
   * in one batch, only while the ChangeSet is at `generation`.
   */
  portIn(
    site: string,
    changeset: string,
    write: { readonly generation: number; readonly items: readonly PortItem[] },
  ): Promise<
    | { readonly outcome: 'ported' | 'conflict' | 'not_open' }
    | {
        readonly outcome: 'too_large'
        readonly entryId: string
        readonly bytes: number
        readonly limit: number
      }
  >
  /** Creates an entry inside an open ChangeSet, at the root. */
  createEntryIn(
    site: string,
    changeset: string,
    entry: NewEntry,
  ): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal | NotOpen>
  /** Saves a revision of an entry inside an open ChangeSet, at the version it has there. */
  reviseIn(
    site: string,
    changeset: string,
    write: {
      readonly entryId: string
      readonly expectedVersion: number
      readonly translationGroup: string | null
      readonly revision: NewRevision
    },
  ): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal | NotOpen>
  /** Gives an entry another slug or parent inside an open ChangeSet, at the version it has there. */
  moveIn(
    site: string,
    changeset: string,
    write: {
      readonly entryId: string
      readonly expectedVersion: number
      readonly slug: string
      readonly slugPath: string
      readonly parentId: string | null
    },
  ): Promise<
    { readonly outcome: 'moved'; readonly view: ChangesetEntryView } | WriteRefusal | NotOpen
  >
  /** Marks an entry to be unpublished when an open ChangeSet goes live. */
  unpublishIn(
    site: string,
    changeset: string,
    entryId: string,
  ): Promise<
    { readonly outcome: 'unpublished'; readonly view: ChangesetEntryView } | WriteRefusal | NotOpen
  >
  /** The children of an entry as an open ChangeSet has them, in their order. */
  childrenIn(
    site: string,
    changeset: string,
    parentId: string,
  ): Promise<readonly ChangesetEntryView[]>
  /** Schedules the unpublication of a published entry, or moves the time of the one it has. */
  scheduleUnpublish(
    site: string,
    write: { readonly entryId: string; readonly at: string; readonly actor: Actor },
  ): Promise<'scheduled' | 'not_published' | 'not_found'>
  /** Drops the unpublication of an entry; `false` when it had none. */
  cancelUnpublish(site: string, entryId: string): Promise<boolean>
  /**
   * Drops one unpublication by its id; `false` when it was replaced or cancelled since, and `null`
   * as `cancelSchedules`.
   */
  dropDueUnpublish(site: string, id: string, judgedBy: number | undefined): Promise<boolean | null>
  /** When an entry is to be unpublished, or `null`. */
  unpublishOf(site: string, entryId: string): Promise<string | null>
  /** The unpublications whose time has come, oldest first. */
  dueUnpublishes(site: string, now: string): Promise<readonly StoredUnpublish[]>
  /**
   * Asks for one review of its items, each entry still at its `expectedVersion`, all or none: a
   * publish of the head revision, or an unpublish of a published entry. An entry is in one
   * pending review at most: `held` names the review that has it.
   */
  requestReview(
    site: string,
    write: {
      readonly items: readonly {
        readonly entryId: string
        readonly expectedVersion: number
        readonly action: ReviewAction
      }[]
      readonly acknowledged: readonly AcknowledgedWarning[]
      readonly actor: Actor
    },
  ): Promise<
    | { readonly outcome: 'pending_review'; readonly review: StoredReview }
    | { readonly outcome: 'held'; readonly review: StoredReview; readonly entryId: string }
    | (WriteRefusal & { readonly entryId: string })
  >
  /** The items of these reviews, in the order they were asked, by review. */
  reviewItems(
    site: string,
    reviewIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly StoredReviewItem[]>>
  /** The Markdown of these revisions, by id. */
  revisionMarkdown(site: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>
  /**
   * Approves a pending review in one batch, all or none: the publishes and unpublishes, each at
   * its `expectedVersion`, and the excluded entries marked as such.
   */
  approveReview(
    site: string,
    write: {
      readonly reviewId: string
      readonly userId: string
      readonly publishes: readonly PublishWrite[]
      readonly unpublishes: readonly UnpublishWrite[]
      readonly excluded: readonly string[]
      readonly basis?: DefinitionBasis
    },
  ): Promise<
    | { readonly outcome: 'approved' | 'not_pending'; readonly review: StoredReview }
    | { readonly outcome: 'not_found' }
    | { readonly outcome: 'tree_changed' | 'definition_changed' }
    | (WriteRefusal & { readonly entryId: string })
  >
  /** A review of the site, by its id, or `null`. */
  findReview(site: string, id: string): Promise<StoredReview | null>
  /** The reviews of the site with this status, newest first, of one entry when it is given. */
  listReviews(
    site: string,
    query: { readonly status: ReviewStatus; readonly limit: number; readonly entryId?: string },
  ): Promise<readonly StoredReview[]>
  /** Adds a comment to a review, if it is still pending. */
  commentReview(
    site: string,
    write: {
      readonly reviewId: string
      readonly actor: Actor
      readonly body: string
      readonly entryId: string | null
      readonly lines: { readonly from: number; readonly to: number } | null
    },
  ): Promise<
    | { readonly outcome: 'commented'; readonly comment: StoredReviewComment }
    | { readonly outcome: 'not_pending' | 'not_found' }
  >
  /** The comments of these reviews, oldest first, by review. */
  reviewComments(
    site: string,
    reviewIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly StoredReviewComment[]>>
  /** How far each agent got with these reviews, by review. */
  reviewAgentRuns(
    site: string,
    reviewIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly StoredAgentRun[]>>
  /**
   * Records how far an agent got with a review: `queued` never takes a `commented` back, and
   * `failed` only replaces `queued`.
   */
  markAgentRun(
    site: string,
    run: { readonly reviewId: string; readonly agent: string; readonly status: AgentRunStatus },
  ): Promise<void>
  /** Closes a pending review with a note, without publishing. */
  requestChanges(
    site: string,
    write: { readonly id: string; readonly note: string; readonly userId: string },
  ): Promise<
    | { readonly outcome: 'changes_requested' | 'not_pending'; readonly review: StoredReview }
    | { readonly outcome: 'not_found' }
  >
  /** Closes a pending review as rejected, with the reason, without publishing. */
  rejectReview(
    site: string,
    write: { readonly id: string; readonly note: string; readonly userId: string },
  ): Promise<
    | { readonly outcome: 'rejected' | 'not_pending'; readonly review: StoredReview }
    | { readonly outcome: 'not_found' }
  >
  /**
   * Takes the entry off the public site and appends the unpublish; not while a child of it is
   * published (`has_children`), and then nothing is written. With `due`, the unpublication it
   * runs for, nothing is written either once that one was replaced or cancelled: `superseded`;
   * nor with a `basis` the site left, for another definition (`definition_changed`) or as it
   * published something else (`production_changed`).
   */
  unpublish(
    site: string,
    write: {
      readonly entryId: string
      readonly expectedVersion: number
      readonly actor: Actor
      readonly event?: OutboxEvent | null
      readonly tree?: TreeScope | null
      readonly due?: string
      readonly basis?: DefinitionBasis
    },
  ): Promise<
    | { readonly outcome: 'unpublished' | 'has_children'; readonly view: EntryView }
    | { readonly outcome: 'superseded' | 'definition_changed' | 'production_changed' }
    | WriteRefusal
  >
}

/** The time, so that tests can fix it. */
export interface Clock {
  now(): Date
}

/** Turns texts into vectors, all of the same length. */
export interface Embedder {
  /** The model, which the stored vectors name: another model makes them stale. */
  readonly model: string
  embed(texts: readonly string[]): Promise<number[][]>
}

/** What a vector says about where it comes from, to filter and to read a match back. */
export interface VectorMetadata {
  readonly site: string
  readonly entry: string
  readonly collection: string
  readonly locale: string
  /** The piece of the entry: 0 for its summary. */
  readonly piece: number
  /** The start of the piece's text, for the snippet of a match. */
  readonly excerpt: string
}

export interface StoredVector {
  /** `<entry id>:<piece>`. */
  readonly id: string
  readonly values: readonly number[]
  readonly metadata: VectorMetadata
}

export interface VectorMatch {
  readonly id: string
  /** How close: higher is closer. */
  readonly score: number
  readonly metadata: VectorMetadata
}

export interface VectorIndex {
  upsert(vectors: readonly StoredVector[]): Promise<void>
  remove(ids: readonly string[]): Promise<void>
  /** The stored values of those vectors; an id the index does not have is left out. */
  get(
    ids: readonly string[],
  ): Promise<readonly { readonly id: string; readonly values: readonly number[] }[]>
  /** The nearest vector of each of the `topK` distinct entries closest to `values` among those of the site, narrowed as asked. */
  query(
    values: readonly number[],
    options: {
      readonly topK: number
      readonly site: string
      readonly collections?: readonly string[]
      readonly locale?: string
      /** Any of these locales, in place of `locale`. */
      readonly locales?: readonly string[]
      /** Only the summaries, one vector per entry. */
      readonly summariesOnly?: boolean
    },
  ): Promise<readonly VectorMatch[]>
}

/** What semantic search needs: both services, or the deployment has none. */
export interface Semantic {
  readonly embedder: Embedder
  readonly index: VectorIndex
}

/** A page and how often it was read. */
export interface PageCount {
  readonly path: string
  readonly views: number
}

/** Reads the counts of one provider. */
export interface AnalyticsReader {
  /** The `limit` most read paths of the site in the last `days`, most read first. */
  topPages(
    site: string,
    query: { readonly days: number; readonly limit: number },
  ): Promise<readonly PageCount[]>
}

/** A connection, as `get_analytics` answers it: never its credential. */
export interface AnalyticsConnection {
  readonly provider: AnalyticsProvider
  readonly settings: AnalyticsSettings
  readonly connectedAt: string
  readonly checkedAt: string | null
}

/** What connecting answers: the provider was asked first, and nothing is saved unless it answered. */
export type AnalyticsConnectResult =
  | {
      readonly outcome: 'connected'
      readonly settings: AnalyticsSettings
      readonly views: number
      readonly paths: number
    }
  | {
      readonly outcome: 'refused' | 'unreachable' | 'invalid'
      readonly message: string
      readonly fix: string
    }
  | { readonly outcome: 'unavailable' }

/** The analytics connections of the sites, and the counts they read. */
export interface AnalyticsSources {
  connection(site: string): Promise<AnalyticsConnection | null>
  /** The most read paths of the site from its connection, or why there are none. */
  topPages(
    site: ResolvedSite,
    query: { readonly days: number; readonly limit: number },
  ): Promise<
    | {
        readonly outcome: 'ok'
        readonly provider: AnalyticsProvider
        readonly pages: readonly PageCount[]
      }
    | { readonly outcome: 'unavailable'; readonly fix: string }
  >
  connect(
    site: ResolvedSite,
    input: {
      readonly provider: AnalyticsProvider
      readonly credential: string
      readonly settings: AnalyticsSettings
    },
  ): Promise<AnalyticsConnectResult>
  /** `false` when there was no connection to forget. */
  disconnect(site: string): Promise<boolean>
}

/** The stored structure of a site, or `null` for no row or a row with no definition. */
export interface StoredStructure {
  readonly version: number
  readonly definition: unknown
  /** When the site went to the trash, or `null`. */
  readonly deletedAt: string | null
}

export interface CopyProgress {
  readonly phase: 'entries' | 'redirects' | 'finish'
  readonly copied: number
  readonly done: number
  readonly total: number | null
  /** The job: `running` until its last step, then `done`, `failed` or `cancelled`. */
  readonly job: 'running' | 'done' | 'failed' | 'cancelled'
  /** How many times in a row its current step failed; the job fails at the fifth. */
  readonly retries: number
  /** When a cancellation was asked for, which its next step settles; `null` for none. */
  readonly cancelRequestedAt: string | null
}

/** A copy of the entries of one content version into a new one, which its site's alarm runs. */
export interface CopyJob {
  readonly id: string
  readonly operation: OperationStamp
  readonly source: string
  readonly target: string
  readonly mode: 'published' | 'drafts'
}

/** Who changes a structure: the person, and what their client said about itself. */
export interface StructureActor {
  readonly userId: string
  readonly meta: Readonly<Record<string, unknown>> | null
}

/** The pages of a collection and locale under `prefix`, the slugs they start with: all of them when empty. */
export interface RouteReach {
  readonly collection: string
  readonly locale: string
  readonly prefix: string
}

/**
 * The structure of the sites in D1: read, written with the version it was read at, and
 * appended to `site_changes` in the same batch. A write never deletes an entry.
 */
export interface StructureStore {
  read(site: string): Promise<StoredStructure | null>
  /**
   * A new definition, if the version is still `expected`: `conflict` when it moved, `guarded` when
   * an entry broke `depths` or `layouts`, or a page would lose its path. Its `event`, a `site.changed`, goes to the outbox in the
   * same batch, and only when the definition does.
   */
  write(input: {
    readonly site: string
    readonly expected: number
    readonly definition: unknown
    readonly actor: StructureActor
    readonly event?: OutboxEvent
    /** The levels each collection allows now: nothing is written while an entry is deeper. */
    readonly depths?: readonly { readonly collection: string; readonly maxDepth: number }[]
    /** The layouts it changes: nothing is written while a published entry breaks one of them. */
    readonly layouts?: readonly LayoutScope[]
    /** What the site published when the write was judged: `conflict` once a publication moved it. */
    readonly seq?: number
    /** A copy that starts with the definition, its receipt running, only when the definition is written. */
    readonly job?: CopyJob
  }): Promise<'written' | 'conflict' | 'guarded'>
  /** A new site with its definition, and its maker as owner: `taken` when the key exists, trashed or not. */
  create(input: {
    readonly site: string
    readonly definition: unknown
    readonly actor: StructureActor
  }): Promise<'created' | 'taken'>
  /** Copies to D1 the definition a write committed at its version, as changed by `actor` from `before`. */
  mirror(
    site: string,
    actor: StructureActor,
    written: {
      readonly before: string | null
      readonly version: number
      readonly definition: string
    },
  ): Promise<void>
  /** Puts a site in the trash, or takes it out: `false` when it was not where it had to be. */
  trash(site: string, actor: StructureActor): Promise<boolean>
  restore(site: string, actor: StructureActor): Promise<boolean>
  /** The role of a person in a site, or `null` for none. */
  roleOf(site: string, userId: string): Promise<'owner' | 'editor' | 'author' | null>
  /** The ids of the agent members of a site. */
  agentMembers(site: string): Promise<ReadonlySet<string>>
  /** How many entries a site holds, by collection and by locale. */
  counts(site: string): Promise<{
    readonly byCollection: ReadonlyMap<string, number>
    readonly byLocale: ReadonlyMap<string, number>
  }>
  /** The path of slugs of each page published within reach of a route. */
  publishedUnder(site: string, reach: RouteReach): Promise<readonly string[]>
  /** The slug and latest frontmatter of up to `limit` entries of a collection. */
  frontmatters(
    site: string,
    collection: string,
    limit: number,
  ): Promise<readonly { readonly slug: string; readonly frontmatter: unknown }[]>
}

/** The structure, for the operations that change it, and what makes the Worker see a change at once. */
export interface Structure {
  readonly store: StructureStore
  /** Brings this isolate's sites in line with D1 now, after a change. */
  readonly changed: () => Promise<void>
  /** Arms the alarm of a site's store, which runs its copies a step at a time. */
  readonly wake?: (site: string) => Promise<void>
  readonly place?: (site: string) => void
  /**
   * The secrets Hollware makes and keeps sealed: a new one for `name`, which replaces
   * the one before and is answered in clear this once; `null` where the deployment has no
   * `HOLLWARE_SECRET` to seal it with.
   */
  readonly secrets?: { make(site: string, name: string): Promise<string | null> }
}

export interface StoredFile {
  readonly body: ReadableStream
  readonly contentType: string
  readonly size: number
  readonly range: { readonly offset: number; readonly length: number } | null
}

/** Where the files of the assets live: R2. */
export interface AssetFiles {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  get(key: string, range?: Headers): Promise<StoredFile | null>
  putStream(
    key: string,
    body: ReadableStream<Uint8Array>,
    length: number,
    contentType: string,
  ): Promise<void>
  head(key: string, length: number): Promise<Uint8Array | null>
  sha256(key: string): Promise<string | null>
  copy(from: string, to: string, contentType: string): Promise<void>
  delete(key: string): Promise<void>
  startParts(key: string): Promise<string>
  putPart(
    key: string,
    multipartId: string,
    part: number,
    body: ReadableStream<Uint8Array>,
    length: number,
  ): Promise<string>
  finishParts(
    key: string,
    multipartId: string,
    parts: readonly { readonly part: number; readonly etag: string }[],
  ): Promise<void>
  abortParts(key: string, multipartId: string): Promise<void>
}

export interface UploadRow {
  readonly id: string
  readonly site: string
  readonly key: string
  readonly multipartId: string
  readonly filename: string
  readonly alt: string
  readonly bytes: number
  readonly partBytes: number
  readonly createdBy: string
  readonly expiresAt: string
  readonly claimedAt: string | null
  readonly createdAt: string
  /** The SHA-256 of the token of its URLs, for an upload request_upload started. */
  readonly tokenHash: string | null
  /** The SHA-256 the file must have, when request_upload was given one. */
  readonly sha256: string | null
  /** The etag of each part its URLs took, by part number. */
  readonly etags: Readonly<Record<string, string>>
}

export interface UploadCatalog {
  insert(row: UploadRow, most: number): Promise<boolean>
  byId(site: string, id: string): Promise<UploadRow | null>
  /** Records the etag of a part, while the upload is not being completed: false otherwise. */
  recordEtag(site: string, id: string, part: number, etag: string): Promise<boolean>
  claim(site: string, id: string, at: string): Promise<boolean>
  release(site: string, id: string): Promise<void>
  delete(site: string, id: string): Promise<void>
  expired(site: string, now: string, stale: string): Promise<readonly UploadRow[]>
}

/** What an image is, as the binding reads it; an SVG has no size. */
export type ImageInfo =
  | { readonly format: 'image/svg+xml' }
  | { readonly format: string; readonly width: number; readonly height: number }

/** The Images binding, behind what Hollware asks of it. */
export interface ImageConverter {
  info(bytes: Uint8Array): Promise<ImageInfo>
  convert(
    bytes: Uint8Array,
    conversion: Conversion,
  ): Promise<{ readonly bytes: Uint8Array; readonly format: string }>
}

/** A row of `assets`. */
export interface AssetRow {
  readonly id: string
  readonly site: string
  readonly sha256: string
  readonly format: string
  readonly width: number | null
  readonly height: number | null
  readonly bytes: number
  /** The widths of its narrower copies, smallest first: each is served at `<url>/<width>`. */
  readonly widths: readonly number[]
  readonly originalFormat: string
  readonly originalBytes: number
  readonly alt: string
  /** Its alt in the other locales of the site, by locale: rows of `asset_alts`. */
  readonly alts: Readonly<Record<string, string>>
  readonly filename: string
  readonly createdBy: string
  readonly createdAt: string
}

/** The rows of `assets`, of one site at a time. */
export interface AssetCatalog {
  byId(site: string, id: string): Promise<AssetRow | null>
  /** The assets of the site with these ids, in no order; an id it does not have is left out. */
  byIds(site: string, ids: readonly string[]): Promise<readonly AssetRow[]>
  /**
   * Changes the alt of an asset of the site, its own with `locale` null, else the one of that
   * locale: `null` when it has no such asset.
   */
  updateAlt(site: string, id: string, alt: string, locale: string | null): Promise<AssetRow | null>
  /** The asset of the site with these bytes, by their SHA-256. */
  bySha256(site: string, sha256: string): Promise<AssetRow | null>
  /** Writes the row, or answers the one of the same bytes that is there already. */
  insert(
    row: Omit<AssetRow, 'alts'>,
  ): Promise<{ readonly row: AssetRow; readonly created: boolean }>
  /** Newest first; the cursor is the `createdAt` and id of the last row of the page before. */
  list(
    site: string,
    limit: number,
    cursor: { readonly createdAt: string; readonly id: string } | null,
  ): Promise<readonly AssetRow[]>
}

/** Media, when the Worker has an R2 bucket for it; `images` is `null` without the binding. */
export interface Media {
  readonly files: AssetFiles
  readonly images: ImageConverter | null
  readonly catalog: AssetCatalog
  readonly uploads: UploadCatalog
  /** Where the Worker serves the assets: `<HOLLWARE_PUBLIC_URL>/assets/`. */
  readonly baseUrl: string
  /** Fetches the URL an agent gave for an image, and answers a redirect without following it. */
  download(url: string): Promise<Response>
}

export class Transient extends HollwareError {}
