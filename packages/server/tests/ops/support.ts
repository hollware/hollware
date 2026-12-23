import {
  contracts,
  abandonChangeset as abandonChangesetSpec,
  activateChangeset as activateChangesetSpec,
  getRelease as getReleaseSpec,
  listReleases as listReleasesSpec,
  rollbackRelease as rollbackReleaseSpec,
  rebaseChangeset as rebaseChangesetSpec,
  resolveItem as resolveItemSpec,
  createChangeset as createChangesetSpec,
  getChangeset as getChangesetSpec,
  listChangesets as listChangesetsSpec,
  previewChangeset as previewChangesetSpec,
  previewEntry as previewEntrySpec,
  approveReview as approveReviewSpec,
  commentReview as commentReviewSpec,
  getReview as getReviewSpec,
  connectAnalytics as connectAnalyticsSpec,
  contentStats as contentStatsSpec,
  disconnectAnalytics as disconnectAnalyticsSpec,
  getAnalytics as getAnalyticsSpec,
  createDraft as createDraftSpec,
  deleteEntry as deleteEntrySpec,
  defineCollection,
  defineComponent,
  defineConfig,
  describeSite as describeSiteSpec,
  getEntry as getEntrySpec,
  getRevision as getRevisionSpec,
  getTranslations as getTranslationsSpec,
  listEntries as listEntriesSpec,
  listRedirects as listRedirectsSpec,
  listReviews as listReviewsSpec,
  listRevisions as listRevisionsSpec,
  moveEntry as moveEntrySpec,
  processMarkdown,
  publish as publishSpec,
  requestChanges as requestChangesSpec,
  rejectReview as rejectReviewSpec,
  requestReview as requestReviewSpec,
  restoreEntry as restoreEntrySpec,
  restoreRevision as restoreRevisionSpec,
  scheduleUnpublish as scheduleUnpublishSpec,
  search as searchSpec,
  renderHtml,
  resolveConfig,
  unpublish as unpublishSpec,
  updateDraft as updateDraftSpec,
  updateSection as updateSectionSpec,
  insertSection as insertSectionSpec,
  moveSection as moveSectionSpec,
  deleteSection as deleteSectionSpec,
  updateFields as updateFieldsSpec,
  validate as validateSpec,
  getOperation as getOperationSpec,
  listOperations as listOperationsSpec,
  OPERATIONS,
  type ResolvedSite,
  type Scope,
} from '@hollware/core'
import * as z from 'zod'
import type { Principal } from '../../src/auth/types.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import type { Clock, ContentStore, Members, RunDeclaration, View } from '../../src/ports.ts'
import { seedOwner, siteKey } from '../db/support.ts'

const handlers = allHandlers()

export const NO_ENTRY = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const blog = defineCollection({
  schema: z.object({
    title: z.string().min(1),
    seoTitle: z.string().min(1).max(60).optional(),
    description: z.string().min(1).max(160),
    date: z.iso.date(),
    tags: z.array(z.string().min(1)).min(1),
    translationGroup: z.string().regex(SLUG),
  }),
  routes: { es: '/blog/:slug/', en: '/en/blog/:slug/' },
  translations: { groupBy: 'translationGroup' },
  tags: 'tags',
  sortBy: 'date',
  components: {
    callout: defineComponent({
      props: z.strictObject({ type: z.enum(['info', 'warning', 'tip']) }),
      description: 'A highlighted note in the flow of the text.',
      example: '::callout{type="tip"}\nKeep the slug short.\n::',
    }),
    youtube: defineComponent({
      props: z.strictObject({ id: z.string().regex(/^[\w-]{11}$/) }),
      description: 'A YouTube video, by its id.',
      example: '::youtube{id="dQw4w9WgXcQ"}\n::',
    }),
  },
  contracts: [
    contracts.translationPair(),
    contracts.internalLinksResolve(),
    contracts.imagesHaveAlt(),
    {
      id: 'seo-title-length',
      severity: 'warning',
      description: 'A title of at most 60 characters, or a seoTitle, which search engines show.',
      check: ({ frontmatter }) =>
        frontmatter.title.length <= 60 || frontmatter.seoTitle !== undefined
          ? []
          : [
              {
                path: '/frontmatter/title',
                message: `The title has ${frontmatter.title.length} characters; search engines show about 60.`,
                fix: 'Shorten the title to 60 characters or fewer, or add a seoTitle of at most 60.',
              },
            ],
    },
  ],
  styleGuide: 'Short paragraphs, one idea per section, and an example for every claim.',
})

function notesWith(maxMarkdownBytes: number) {
  return defineCollection({
    schema: z.looseObject({ title: z.string().min(1) }),
    routes: { es: '/notas/:slug/', en: '/en/notes/:slug/' },
    body: { split: 1 },
    contracts: [
      {
        id: 'entry-id',
        severity: 'warning',
        description: 'Reports the id of the entry it was run for, when the frontmatter says probe.',
        check: ({ entryId, frontmatter }) =>
          frontmatter['probe'] === true
            ? [
                {
                  path: '',
                  message: `Run for the entry ${entryId}.`,
                  fix: 'Nothing: this contract only reports what it was given.',
                },
              ]
            : [],
      },
      {
        id: 'many-warnings',
        severity: 'warning',
        phases: ['publish'],
        description: 'Reports as many warnings as the frontmatter asks for in flood.',
        check: ({ frontmatter }) => {
          const flood = frontmatter['flood']
          return typeof flood === 'number'
            ? Array.from({ length: flood }, (_, index) => ({
                path: '/frontmatter/flood',
                message: `Warning ${index + 1} of ${flood}, which only says that it is one of many.`,
                fix: 'Nothing: this contract only makes warnings.',
              }))
            : []
        },
      },
    ],
    maxMarkdownBytes,
  })
}

export function blogSite(
  key: string,
  options: { readonly notesMaxBytes?: number } = {},
): ResolvedSite {
  const config = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          locales: ['es', 'en'],
          defaultLocale: 'es',
          collections: { blog, notes: notesWith(options.notesMaxBytes ?? 768 * 1024) },
        },
      },
    }),
  )
  const site = config.sites.get(key)
  if (site === undefined) throw new Error(`resolveConfig lost the site ${key}`)
  return site
}

export interface Tenant {
  readonly key: string
  readonly site: ResolvedSite
  readonly userId: string
  readonly tokenId: string
}

export async function newTenant(db: D1Database, label: string): Promise<Tenant> {
  const owner = await seedOwner(db, siteKey(label))
  return tenantOf(owner.site, owner.actor.userId, owner.actor.tokenId)
}

export function tenantOf(key: string, userId: string, tokenId: string | null): Tenant {
  if (tokenId === null) throw new Error(`the site ${key} has no token to write with`)
  return { key, site: blogSite(key), userId, tokenId }
}

export const ALL_SCOPES: readonly Scope[] = [
  'content:read',
  'content:write',
  'content:publish',
  'schema:admin',
]

export interface ContextOptions {
  readonly clock: Clock
  readonly view?: View
  readonly principal?: Principal
  readonly client?: Readonly<Record<string, unknown>> | null
  readonly requestId?: string
  readonly receipts?: boolean
  readonly run?: RunDeclaration
  readonly members?: Members
}

export function contextFor(
  tenant: Tenant,
  store: ContentStore,
  options: ContextOptions,
): OperationContext {
  return {
    site: tenant.site,
    principal: options.principal ?? {
      kind: 'token',
      userId: tenant.userId,
      tokenId: tenant.tokenId,
      site: tenant.key,
      scopes: ALL_SCOPES,
    },
    view: options.view ?? 'head',
    store,
    clock: options.clock,
    client: options.client ?? null,
    requestId: options.requestId ?? 'req_test_1',
    ...(options.receipts === undefined ? {} : { receipts: options.receipts }),
    ...(options.run === undefined ? {} : { run: options.run }),
    ...(options.members === undefined ? {} : { members: options.members }),
  }
}

export const BINDING: Principal = { kind: 'binding', scopes: ['content:read'] }

type SpecOf<Input extends z.ZodType, Output extends z.ZodType> = {
  readonly name: string
  readonly input: Input
  readonly output: Output
}

async function call<Input extends z.ZodType, Output extends z.ZodType>(
  spec: SpecOf<Input, Output>,
  handler: (input: z.output<Input>, context: OperationContext) => Promise<z.output<Output>>,
  raw: z.input<Input>,
  context: OperationContext,
): Promise<z.output<Output>> {
  const operation = OPERATIONS.find((one) => one.name === spec.name)
  if (operation === undefined) throw new Error(`There is no operation ${spec.name}`)
  const parsed = spec.input.parse(raw)
  if (context.receipts === true) {
    return spec.output.parse(await invoke(handlers, operation, parsed, context))
  }
  const answer = await handler(parsed, context)
  const checked = spec.output.safeParse(answer)
  if (!checked.success) {
    throw new Error(
      `${spec.name} answered what its output schema refuses: ${JSON.stringify(checked.error.issues)}`,
    )
  }
  return answer
}

function specNamed<Name extends (typeof OPERATIONS)[number]['name']>(name: Name) {
  const found = OPERATIONS.find(
    (one): one is Extract<(typeof OPERATIONS)[number], { readonly name: Name }> =>
      one.name === name,
  )
  if (found === undefined) throw new Error(`There is no operation ${name}`)
  return found
}

const setContentVersionAliasSpec = specNamed('set_content_version_alias')
const setMenuSpec = specNamed('set_menu')
const deleteMenuSpec = specNamed('delete_menu')
const getMenuSpec = specNamed('get_menu')

const updateContentVersionSpec = specNamed('update_content_version')

const deleteContentVersionSpec = specNamed('delete_content_version')

const compareContentVersionsSpec = specNamed('compare_content_versions')

const compareTranslationSpec = specNamed('compare_translation')

const restoreContentVersionSpec = specNamed('restore_content_version')

const portChangeSpec = specNamed('port_change')

const recordEvidenceSpec = specNamed('record_evidence')

const listEvidenceSpec = specNamed('list_evidence')

export function agent(context: OperationContext) {
  return {
    approveReview: (input: z.input<typeof approveReviewSpec.input>) =>
      call(approveReviewSpec, handlers.approve_review, input, context),
    listReviews: (input: z.input<typeof listReviewsSpec.input> = {}) =>
      call(listReviewsSpec, handlers.list_reviews, input, context),
    requestChanges: (input: z.input<typeof requestChangesSpec.input>) =>
      call(requestChangesSpec, handlers.request_changes, input, context),
    rejectReview: (input: z.input<typeof rejectReviewSpec.input>) =>
      call(rejectReviewSpec, handlers.reject_review, input, context),
    commentReview: (input: z.input<typeof commentReviewSpec.input>) =>
      call(commentReviewSpec, handlers.comment_review, input, context),
    getReview: (input: z.input<typeof getReviewSpec.input>) =>
      call(getReviewSpec, handlers.get_review, input, context),
    compareContentVersions: (input: z.input<typeof compareContentVersionsSpec.input>) =>
      call(compareContentVersionsSpec, handlers.compare_content_versions, input, context),
    compareTranslation: (input: z.input<typeof compareTranslationSpec.input>) =>
      call(compareTranslationSpec, handlers.compare_translation, input, context),
    contentStats: (input: z.input<typeof contentStatsSpec.input>) =>
      call(contentStatsSpec, handlers.content_stats, input, context),
    getAnalytics: () => call(getAnalyticsSpec, handlers.get_analytics, {}, context),
    connectAnalytics: (input: z.input<typeof connectAnalyticsSpec.input>) =>
      call(connectAnalyticsSpec, handlers.connect_analytics, input, context),
    disconnectAnalytics: () =>
      call(disconnectAnalyticsSpec, handlers.disconnect_analytics, {}, context),
    createDraft: (input: z.input<typeof createDraftSpec.input>) =>
      call(createDraftSpec, handlers.create_draft, input, context),
    deleteEntry: (input: z.input<typeof deleteEntrySpec.input>) =>
      call(deleteEntrySpec, handlers.delete_entry, input, context),
    restoreEntry: (input: z.input<typeof restoreEntrySpec.input>) =>
      call(restoreEntrySpec, handlers.restore_entry, input, context),
    listRevisions: (input: z.input<typeof listRevisionsSpec.input>) =>
      call(listRevisionsSpec, handlers.list_revisions, input, context),
    getRevision: (input: z.input<typeof getRevisionSpec.input>) =>
      call(getRevisionSpec, handlers.get_revision, input, context),
    restoreRevision: (input: z.input<typeof restoreRevisionSpec.input>) =>
      call(restoreRevisionSpec, handlers.restore_revision, input, context),
    scheduleUnpublish: (input: z.input<typeof scheduleUnpublishSpec.input>) =>
      call(scheduleUnpublishSpec, handlers.schedule_unpublish, input, context),
    moveEntry: (input: z.input<typeof moveEntrySpec.input>) =>
      call(moveEntrySpec, handlers.move_entry, input, context),
    listRedirects: (input: z.input<typeof listRedirectsSpec.input> = {}) =>
      call(listRedirectsSpec, handlers.list_redirects, input, context),
    createChangeset: (input: z.input<typeof createChangesetSpec.input>) =>
      call(createChangesetSpec, handlers.create_changeset, input, context),
    getChangeset: (input: z.input<typeof getChangesetSpec.input>) =>
      call(getChangesetSpec, handlers.get_changeset, input, context),
    recordEvidence: (input: z.input<typeof recordEvidenceSpec.input>) =>
      call(recordEvidenceSpec, handlers.record_evidence, input, context),
    listEvidence: (input: z.input<typeof listEvidenceSpec.input>) =>
      call(listEvidenceSpec, handlers.list_evidence, input, context),
    listChangesets: (input: z.input<typeof listChangesetsSpec.input> = {}) =>
      call(listChangesetsSpec, handlers.list_changesets, input, context),
    previewChangeset: (input: z.input<typeof previewChangesetSpec.input>) =>
      call(previewChangesetSpec, handlers.preview_changeset, input, context),
    previewEntry: (input: z.input<typeof previewEntrySpec.input>) =>
      call(previewEntrySpec, handlers.preview_entry, input, context),
    abandonChangeset: (input: z.input<typeof abandonChangesetSpec.input>) =>
      call(abandonChangesetSpec, handlers.abandon_changeset, input, context),
    activateChangeset: (input: z.input<typeof activateChangesetSpec.input>) =>
      call(activateChangesetSpec, handlers.activate_changeset, input, context),
    listReleases: (input: z.input<typeof listReleasesSpec.input> = {}) =>
      call(listReleasesSpec, handlers.list_releases, input, context),
    getRelease: (input: z.input<typeof getReleaseSpec.input>) =>
      call(getReleaseSpec, handlers.get_release, input, context),
    rebaseChangeset: (input: z.input<typeof rebaseChangesetSpec.input>) =>
      call(rebaseChangesetSpec, handlers.rebase_changeset, input, context),
    resolveItem: (input: z.input<typeof resolveItemSpec.input>) =>
      call(resolveItemSpec, handlers.resolve_item, input, context),
    portChange: (input: z.input<typeof portChangeSpec.input>) =>
      call(portChangeSpec, handlers.port_change, input, context),
    rollbackRelease: (input: z.input<typeof rollbackReleaseSpec.input>) =>
      call(rollbackReleaseSpec, handlers.rollback_release, input, context),
    describeSite: (input: z.input<typeof describeSiteSpec.input> = {}) =>
      call(describeSiteSpec, handlers.describe_site, input, context),
    getEntry: (input: z.input<typeof getEntrySpec.input>) =>
      call(getEntrySpec, handlers.get_entry, input, context),
    getTranslations: (input: z.input<typeof getTranslationsSpec.input>) =>
      call(getTranslationsSpec, handlers.get_translations, input, context),
    listEntries: (input: z.input<typeof listEntriesSpec.input>) =>
      call(listEntriesSpec, handlers.list_entries, input, context),
    publish: (input: z.input<typeof publishSpec.input>) =>
      call(publishSpec, handlers.publish, input, context),
    requestReview: (input: z.input<typeof requestReviewSpec.input>) =>
      call(requestReviewSpec, handlers.request_review, input, context),
    search: (input: z.input<typeof searchSpec.input>) =>
      call(searchSpec, handlers.search, input, context),
    unpublish: (input: z.input<typeof unpublishSpec.input>) =>
      call(unpublishSpec, handlers.unpublish, input, context),
    updateDraft: (input: z.input<typeof updateDraftSpec.input>) =>
      call(updateDraftSpec, handlers.update_draft, input, context),
    updateSection: (input: z.input<typeof updateSectionSpec.input>) =>
      call(updateSectionSpec, handlers.update_section, input, context),
    insertSection: (input: z.input<typeof insertSectionSpec.input>) =>
      call(insertSectionSpec, handlers.insert_section, input, context),
    moveSection: (input: z.input<typeof moveSectionSpec.input>) =>
      call(moveSectionSpec, handlers.move_section, input, context),
    deleteSection: (input: z.input<typeof deleteSectionSpec.input>) =>
      call(deleteSectionSpec, handlers.delete_section, input, context),
    updateFields: (input: z.input<typeof updateFieldsSpec.input>) =>
      call(updateFieldsSpec, handlers.update_fields, input, context),
    validate: (input: z.input<typeof validateSpec.input>) =>
      call(validateSpec, handlers.validate, input, context),
    getOperation: (input: z.input<typeof getOperationSpec.input>) =>
      call(getOperationSpec, handlers.get_operation, input, context),
    listOperations: (input: z.input<typeof listOperationsSpec.input> = {}) =>
      call(listOperationsSpec, handlers.list_operations, input, context),
    setContentVersionAlias: (input: z.input<typeof setContentVersionAliasSpec.input>) =>
      call(setContentVersionAliasSpec, handlers.set_content_version_alias, input, context),
    updateContentVersion: (input: z.input<typeof updateContentVersionSpec.input>) =>
      call(updateContentVersionSpec, handlers.update_content_version, input, context),
    deleteContentVersion: (input: z.input<typeof deleteContentVersionSpec.input>) =>
      call(deleteContentVersionSpec, handlers.delete_content_version, input, context),
    restoreContentVersion: (input: z.input<typeof restoreContentVersionSpec.input>) =>
      call(restoreContentVersionSpec, handlers.restore_content_version, input, context),
    setMenu: (input: z.input<typeof setMenuSpec.input>) =>
      call(setMenuSpec, handlers.set_menu, input, context),
    deleteMenu: (input: z.input<typeof deleteMenuSpec.input>) =>
      call(deleteMenuSpec, handlers.delete_menu, input, context),
    getMenu: (input: z.input<typeof getMenuSpec.input>) =>
      call(getMenuSpec, handlers.get_menu, input, context),
  }
}

export async function warmUpComark(): Promise<void> {
  await processMarkdown('warm up', { components: [], maxMarkdownBytes: 1024, routes: {} })
  await renderHtml({ frontmatter: {}, meta: {}, nodes: [] })
}

export function blogFrontmatter(overrides: Readonly<Record<string, string | null>> = {}): string {
  const fields: Record<string, string | null> = {
    title: 'Edge caching guide',
    description: 'How to cache at the edge.',
    date: '2026-10-01',
    tags: '\n  - cloudflare\n  - cms',
    translationGroup: 'edge-caching-guide',
    ...overrides,
  }
  const lines = Object.entries(fields).flatMap(([key, value]) =>
    value === null ? [] : [value.startsWith('\n') ? `${key}:${value}` : `${key}: ${value}`],
  )
  return `---\n${lines.join('\n')}\n---\n`
}

export function blogPost(
  overrides: Readonly<Record<string, string | null>> = {},
  body = '\n# Edge caching guide\n\nWhat an edge cache keeps.\n',
): string {
  return `${blogFrontmatter(overrides)}${body}`
}

function touched(method: string): never {
  throw new Error(`the store was touched: ${method}`)
}

export const UNTOUCHED: ContentStore = {
  within: () => touched('within'),
  findEntry: () => touched('findEntry'),
  findEntryById: () => touched('findEntryById'),
  listEntries: () => touched('listEntries'),
  childrenOf: () => touched('childrenOf'),
  descendantsOf: () => touched('descendantsOf'),
  summariesBySlug: () => touched('summariesBySlug'),
  deepestDepth: () => touched('deepestDepth'),
  redirectOf: () => touched('redirectOf'),
  searchEntries: () => touched('searchEntries'),
  alternatesOf: () => touched('alternatesOf'),
  linkedPages: () => touched('linkedPages'),
  menuTargets: () => touched('menuTargets'),
  layoutNames: () => touched('layoutNames'),
  assetUsages: () => touched('assetUsages'),
  findSummaries: () => touched('findSummaries'),
  unlinked: () => touched('unlinked'),
  recordLinks: () => touched('recordLinks'),
  linksTo: () => touched('linksTo'),
  linksIn: () => touched('linksIn'),
  redirectPlan: () => touched('redirectPlan'),
  referencingIn: () => touched('referencingIn'),
  relatedOf: () => touched('relatedOf'),
  listTranslations: () => touched('listTranslations'),
  waitingTranslations: () => touched('waitingTranslations'),
  holderOfGroup: () => touched('holderOfGroup'),
  lookup: () => touched('lookup'),
  lastPublication: () => touched('lastPublication'),
  publishedAs: () => touched('publishedAs'),
  listRevisions: () => touched('listRevisions'),
  findRevision: () => touched('findRevision'),
  unitsOf: () => touched('unitsOf'),
  blocksOf: () => touched('blocksOf'),
  blockUses: () => touched('blockUses'),
  migrateBlocksIn: () => touched('migrateBlocksIn'),
  moveEntry: () => touched('moveEntry'),
  listRedirects: () => touched('listRedirects'),
  createChangeset: () => touched('createChangeset'),
  recordEvidence: () => touched('recordEvidence'),
  listEvidence: () => touched('listEvidence'),
  evidenceTally: () => touched('evidenceTally'),
  changesetContributors: () => touched('changesetContributors'),
  findChangeset: () => touched('findChangeset'),
  listChangesets: () => touched('listChangesets'),
  productionBase: () => touched('productionBase'),
  abandonChangeset: () => touched('abandonChangeset'),
  activateChangeset: () => touched('activateChangeset'),
  findOperation: () => touched('findOperation'),
  listOperations: () => touched('listOperations'),
  settleOperation: () => touched('settleOperation'),
  copyProgress: () => touched('copyProgress'),
  copiesRunning: () => touched('copiesRunning'),
  cancelJob: () => touched('cancelJob'),
  recordGrant: () => touched('recordGrant'),
  revokeGrants: () => touched('revokeGrants'),
  listGrants: () => touched('listGrants'),
  listReleases: () => touched('listReleases'),
  findRelease: () => touched('findRelease'),
  rollbackPlan: () => touched('rollbackPlan'),
  rollbackRelease: () => touched('rollbackRelease'),
  restoreEdition: () => touched('restoreEdition'),
  scheduleActivation: () => touched('scheduleActivation'),
  cancelActivation: () => touched('cancelActivation'),
  scheduledActivation: () => touched('scheduledActivation'),
  dueActivations: () => touched('dueActivations'),
  failActivation: () => touched('failActivation'),
  findChangesetReview: () => touched('findChangesetReview'),
  pendingChangesetReview: () => touched('pendingChangesetReview'),
  lastChangesetDecision: () => touched('lastChangesetDecision'),
  requestChangesetReview: () => touched('requestChangesetReview'),
  decideChangesetReview: () => touched('decideChangesetReview'),
  findEntryIn: () => touched('findEntryIn'),
  findEntryByIdIn: () => touched('findEntryByIdIn'),
  placesOf: () => touched('placesOf'),
  changesetItems: () => touched('changesetItems'),
  changesetDefinition: () => touched('changesetDefinition'),
  definitionCeiling: () => touched('definitionCeiling'),
  recordDefinitionChanges: () => touched('recordDefinitionChanges'),
  writeDefinition: () => touched('writeDefinition'),
  unmatchedPages: () => touched('unmatchedPages'),
  versionsHeld: () => touched('versionsHeld'),
  compareEditions: () => touched('compareEditions'),
  createEntryIn: () => touched('createEntryIn'),
  reviseIn: () => touched('reviseIn'),
  rebaseIn: () => touched('rebaseIn'),
  portSource: () => touched('portSource'),
  pagesOf: () => touched('pagesOf'),
  portIn: () => touched('portIn'),
  moveIn: () => touched('moveIn'),
  unpublishIn: () => touched('unpublishIn'),
  childrenIn: () => touched('childrenIn'),
  translationStates: () => touched('translationStates'),
  scheduleUnpublish: () => touched('scheduleUnpublish'),
  cancelUnpublish: () => touched('cancelUnpublish'),
  dropDueUnpublish: () => touched('dropDueUnpublish'),
  unpublishOf: () => touched('unpublishOf'),
  dueUnpublishes: () => touched('dueUnpublishes'),
  createEntry: () => touched('createEntry'),
  appendRevision: () => touched('appendRevision'),
  publish: () => touched('publish'),
  publishGroup: () => touched('publishGroup'),
  schedule: () => touched('schedule'),
  scheduleGroup: () => touched('scheduleGroup'),
  groupSchedules: () => touched('groupSchedules'),
  dueSchedules: () => touched('dueSchedules'),
  cancelSchedules: () => touched('cancelSchedules'),
  putBack: () => touched('putBack'),
  unpublish: () => touched('unpublish'),
  trashEntry: () => touched('trashEntry'),
  restoreEntry: () => touched('restoreEntry'),
  requestReview: () => touched('requestReview'),
  findReview: () => touched('findReview'),
  listReviews: () => touched('listReviews'),
  requestChanges: () => touched('requestChanges'),
  rejectReview: () => touched('rejectReview'),
  commentReview: () => touched('commentReview'),
  reviewComments: () => touched('reviewComments'),
  reviewAgentRuns: () => touched('reviewAgentRuns'),
  markAgentRun: () => touched('markAgentRun'),
  reviewItems: () => touched('reviewItems'),
  revisionMarkdown: () => touched('revisionMarkdown'),
  approveReview: () => touched('approveReview'),
}
