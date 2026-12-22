import type {
  Clock,
  ContentStore,
  OperationStamp,
  StoredReview,
  StoredReviewComment,
} from '../ports.ts'
import { sql } from 'drizzle-orm'

import { connect, type D1Like } from './d1.ts'
import { People } from './people.ts'
import * as reads from './reads.ts'

type ReviewRequest = Parameters<ContentStore['requestReview']>[1]

export type SiteContent = Omit<ContentStore, 'requestReview' | 'within'> & {
  requestReview(
    site: string,
    write: ReviewRequest & { readonly requesterName: string | null },
  ): ReturnType<ContentStore['requestReview']>
}

const editorial = () => import('./editorial.ts')

const receipts = () => import('./operations.ts')

const grants = () => import('./grants.ts')

const evidence = () => import('./evidence.ts')

const links = () => import('./links.ts')

const systemClock: Clock = { now: () => new Date() }

export function createSiteStore(db: D1Like, options: { readonly clock?: Clock } = {}): SiteContent {
  const database = connect(db)
  const clock = options.clock ?? systemClock
  return {
    findEntry: (site, ref, view) => reads.findEntry(database, site, ref, view),
    findEntryById: (site, id, view) => reads.findEntryById(database, site, id, view),
    placesOf: (site, id) =>
      database.all(sql`with ids(id) as (select ${id} union select entry_id from revisions where id = ${id} and site_id = ${site}),
        held as (select e.collection as collection, i.slug_path as current, i.base_slug_path as base
          from ids cross join entries as e cross join changesets as c cross join changeset_items as i
          where e.id = ids.id and e.site_id = ${site} and c.site_id = ${site} and c.status = 'open'
            and i.site_id = ${site} and i.changeset_id = c.id and i.entry_id = ids.id)
        select e.collection as "collection", e.slug_path as "slugPath" from ids cross join entries as e where e.id = ids.id and e.site_id = ${site}
        union all select collection, current from held where current is not null
        union all select collection, base from held where base is not null`),
    listEntries: (site, query) => reads.listEntries(database, site, query),
    childrenOf: (site, ref, view) => reads.childrenOf(database, site, ref, view),
    descendantsOf: (site, ref) => reads.descendantsOf(database, site, ref),
    summariesBySlug: (site, ref, slugs, view) =>
      reads.summariesBySlug(database, site, ref, slugs, view),
    deepestDepth: (site, collection) => reads.deepestDepth(database, site, collection),
    redirectOf: (site, ref) => reads.redirectOf(database, site, ref),
    searchEntries: (site, query) => reads.searchEntries(database, site, query),
    findSummaries: (site, ids, view) => reads.findSummaries(database, site, ids, view),
    unlinked: async (...args) => (await links()).unlinked(db, ...args),
    recordLinks: async (site, routes, read) =>
      (await links()).recordLinks(db, site, routes, read, clock.now().toISOString()),
    linksTo: async (site, query) => (await links()).linksTo(db, site, query),
    linksIn: async (site, query) => (await links()).linksIn(db, site, query),
    referencingIn: (site, fields, slugs, after, limit) =>
      reads.referencingIn(database, site, fields, slugs, after, limit),
    relatedOf: (site, entryId) => reads.relatedOf(database, site, entryId),
    ...reads.publishedQueries(database),
    layoutNames: async (site, query, view) =>
      (await import('./recipes.ts')).layoutNames(database, site, query, view),
    blockUses: async (site, query) =>
      (await import('./block-reads.ts')).blockUses(database, site, query),
    assetUsages: async (site, query) =>
      (await import('./asset-usages.ts')).assetUsages(database, site, query),
    listTranslations: (site, collection, translationGroup, view, within) =>
      reads.listTranslations(database, site, collection, translationGroup, view, within),
    waitingTranslations: (site, collection, translationGroup, within) =>
      reads.waitingTranslations(database, site, collection, translationGroup, within),
    holderOfGroup: (site, changeset, place) =>
      reads.holderOfGroup(database, site, changeset, place),
    lookup: (site, changeset) => reads.lookup(database, site, changeset ?? null),
    lastPublication: (site, entryId) => reads.lastPublication(database, site, entryId),
    publishedAs: (site, revisionId) => reads.publishedAs(database, site, revisionId),
    listRevisions: async (site, entryId, limit, cursor) =>
      (await editorial()).history.listRevisions(database, site, entryId, limit, cursor),
    findRevision: async (site, id) => (await editorial()).history.findRevision(database, site, id),
    createEntry: async (site, entry) =>
      (await editorial()).writes.createEntry(database, clock, site, entry),
    appendRevision: async (site, write) =>
      (await editorial()).writes.appendRevision(database, clock, site, write),
    publish: async (site, write) =>
      (await editorial()).writes.publish(database, clock, site, write),
    publishGroup: async (site, group) =>
      (await editorial()).writes.publishGroup(database, clock, site, group),
    schedule: async (site, write) =>
      (await editorial()).schedules.schedule(database, clock, site, write),
    scheduleGroup: async (site, write) =>
      (await editorial()).schedules.scheduleGroup(database, clock, site, write),
    groupSchedules: async (site, group) =>
      (await editorial()).schedules.groupSchedules(database, site, group),
    dueSchedules: async (site, now) =>
      (await editorial()).schedules.dueSchedules(database, site, now),
    putBack: async (site, work) =>
      (await editorial()).schedules.putBack(database, clock, site, work),
    cancelSchedules: async (site, ids, judgedBy) =>
      (await editorial()).schedules.cancelSchedules(database, clock, site, ids, judgedBy),
    scheduleUnpublish: async (site, write) =>
      (await editorial()).schedules.scheduleUnpublish(database, clock, site, write),
    cancelUnpublish: async (site, entryId) =>
      (await editorial()).schedules.cancelUnpublish(database, site, entryId),
    dropDueUnpublish: async (site, id, judgedBy) =>
      (await editorial()).schedules.dropDueUnpublish(database, site, id, judgedBy),
    dueUnpublishes: async (site, now) =>
      (await editorial()).schedules.dueUnpublishes(database, site, now),
    unpublish: async (site, write) =>
      (await editorial()).writes.unpublish(database, clock, site, write),
    trashEntry: async (site, write) =>
      (await editorial()).writes.trashEntry(database, clock, site, write),
    moveEntry: async (site, write) =>
      (await editorial()).writes.moveEntry(database, clock, site, write),
    listRedirects: (site, query) => reads.listRedirects(database, site, query),
    createChangeset: async (site, write) =>
      (await editorial()).changesets.createChangeset(database, clock, site, write),
    findChangeset: async (site, id) =>
      (await editorial()).changesets.findChangeset(database, site, id),
    listChangesets: async (site, query) =>
      (await editorial()).changesets.listChangesets(database, site, query),
    productionBase: async (site) => (await editorial()).changesets.productionBase(database, site),
    abandonChangeset: async (site, id) =>
      (await editorial()).changesets.abandonChangeset(database, clock, site, id),
    activateChangeset: async (site, write) =>
      (await editorial()).activations.activateChangeset(database, clock, site, write),
    listReleases: async (site, query) =>
      (await editorial()).releases.listReleases(database, site, query),
    findRelease: async (site, id) => (await editorial()).releases.findRelease(database, site, id),
    rollbackPlan: async (site, release) =>
      (await editorial()).releases.rollbackPlan(database, site, release),
    rollbackRelease: async (site, write) =>
      (await editorial()).releases.rollbackRelease(database, clock, site, write),
    restoreEdition: async (site, write) =>
      (await editorial()).releases.restoreEdition(database, clock, site, write),
    scheduleActivation: async (site, job) =>
      (await editorial()).activationJobs.scheduleActivation(database, clock, site, job),
    cancelActivation: async (site, changeset, generation) =>
      (await editorial()).activationJobs.cancelActivation(
        database,
        clock,
        site,
        changeset,
        generation,
      ),
    scheduledActivation: async (site, changeset) =>
      (await editorial()).activationJobs.scheduledActivation(database, site, changeset),
    dueActivations: async (site, now) =>
      (await editorial()).activationJobs.dueActivations(database, site, now),
    failActivation: async (site, id, failure, judgedBy) =>
      (await editorial()).activationJobs.failActivation(
        database,
        clock,
        site,
        id,
        failure,
        judgedBy,
      ),
    findChangesetReview: async (site, id) =>
      (await editorial()).changesetReviews.findChangesetReview(database, site, id),
    pendingChangesetReview: async (site, changeset) =>
      (await editorial()).changesetReviews.pendingChangesetReview(database, site, changeset),
    lastChangesetDecision: async (site, changeset) =>
      (await editorial()).changesetReviews.lastChangesetDecision(database, site, changeset),
    requestChangesetReview: async (site, write) =>
      (await editorial()).changesetReviews.requestChangesetReview(database, clock, site, write),
    decideChangesetReview: async (site, write) =>
      (await editorial()).changesetReviews.decideChangesetReview(database, clock, site, write),
    findEntryIn: async (site, changeset, ref) =>
      (await editorial()).overlay.findEntryIn(database, site, changeset, ref),
    findEntryByIdIn: async (site, changeset, id) =>
      (await editorial()).overlay.findEntryByIdIn(database, site, changeset, id),
    changesetItems: async (site, changeset) =>
      (await editorial()).overlay.itemsOf(database, site, changeset),
    changesetDefinition: async (site, changeset) =>
      (await editorial()).definitions.changesetDefinition(database, site, changeset),
    definitionCeiling: async (site, path) =>
      (await editorial()).definitions.definitionCeiling(database, site, path),
    redirectPlan: async (site, query) =>
      (await editorial()).definitions.redirectPlan(database, site, query),
    writeDefinition: async (site, write) =>
      (await editorial()).definitions.writeDefinition(database, clock, site, write),
    unmatchedPages: async (site, from, to) =>
      (await editorial()).definitions.unmatchedPages(database, site, from, to),
    versionsHeld: async (site, family) =>
      (await editorial()).definitions.versionsHeld(database, site, family),
    compareEditions: async (site, query) =>
      (await editorial()).compare.compareEditions(database, site, query),
    recordDefinitionChanges: async (site, changeset, changes) =>
      (await editorial()).definitions.recordDefinitionChanges(
        database,
        clock,
        site,
        changeset,
        changes,
      ),
    rebaseIn: async (site, changeset, write) =>
      (await editorial()).overlay.rebaseIn(database, clock, site, changeset, write),
    portSource: async (site, revision, changeset) =>
      (await editorial()).port.portSource(database, site, revision, changeset),
    pagesOf: async (site, changeset, page) =>
      (await editorial()).port.pagesOf(database, site, changeset, page),
    migrateBlocksIn: async (site, changeset, write) =>
      (await editorial()).overlay.migrateBlocksIn(database, clock, site, changeset, write),
    portIn: async (site, changeset, write) =>
      (await editorial()).overlay.portIn(database, clock, site, changeset, write),
    createEntryIn: async (site, changeset, entry) =>
      (await editorial()).overlay.createEntryIn(database, clock, site, changeset, entry),
    reviseIn: async (site, changeset, write) =>
      (await editorial()).overlay.reviseIn(database, clock, site, changeset, write),
    moveIn: async (site, changeset, write) =>
      (await editorial()).overlay.moveIn(database, clock, site, changeset, write),
    unpublishIn: async (site, changeset, entryId) =>
      (await editorial()).overlay.unpublishIn(database, clock, site, changeset, entryId),
    childrenIn: async (site, changeset, parentId) =>
      (await editorial()).overlay.childrenIn(database, site, changeset, parentId),
    restoreEntry: async (site, entryId, depths) =>
      (await editorial()).writes.restoreEntry(database, clock, site, entryId, depths),
    requestReview: async (site, write) =>
      (await editorial()).reviews.requestReview(database, clock, site, write, async (entryId) =>
        (await editorial()).writes.whyNothingChanged(database, site, entryId),
      ),
    reviewItems: async (site, reviewIds) =>
      (await editorial()).reviews.reviewItemsOf(database, site, reviewIds),
    revisionMarkdown: async (site, ids) =>
      (await editorial()).reviews.revisionMarkdown(database, site, ids),
    approveReview: async (site, write) =>
      (await editorial()).writes.approveReview(database, clock, site, write),
    findReview: async (site, id) => (await editorial()).reviews.findReview(database, site, id),
    listReviews: async (site, query) =>
      (await editorial()).reviews.listReviews(database, site, query),
    requestChanges: async (site, write) =>
      (await editorial()).reviews.requestChanges(database, clock, site, write),
    rejectReview: async (site, write) =>
      (await editorial()).reviews.rejectReview(database, clock, site, write),
    commentReview: async (site, write) =>
      (await editorial()).reviews.commentReview(database, clock, site, write),
    reviewComments: async (site, reviewIds) =>
      (await editorial()).reviews.reviewCommentsOf(database, site, reviewIds),
    reviewAgentRuns: async (site, reviewIds) =>
      (await editorial()).reviews.agentRunsOf(database, site, reviewIds),
    markAgentRun: async (site, run) =>
      (await editorial()).reviews.markAgentRun(database, clock, site, run),
    findOperation: async (site, ref) => (await receipts()).findOperation(db, site, ref),
    listOperations: async (site, query) => (await receipts()).listOperations(db, site, query),
    settleOperation: async (site, settled) =>
      (await receipts()).settleOperation(db, clock, site, settled),
    copyProgress: async (site, operation) => (await receipts()).copyProgress(db, site, operation),
    copiesRunning: async (site) => (await receipts()).copiesRunning(db, site),
    cancelJob: async (site, operation, at) => (await receipts()).cancelJob(db, site, operation, at),
    recordGrant: async (site, grant) => (await grants()).recordGrant(db, site, grant),
    revokeGrants: async (site, ids, at) => (await grants()).revokeGrants(db, site, ids, at),
    listGrants: async (site, query) => (await grants()).listGrants(db, site, query),
    recordEvidence: async (site, write) =>
      (await evidence()).recordEvidence(db, site, write, clock.now().toISOString()),
    listEvidence: async (site, query) => (await evidence()).listEvidence(db, site, query),
    evidenceTally: async (site, changeset, current, only) =>
      (await evidence()).evidenceTally(db, site, changeset, current, only),
    changesetContributors: async (site, changeset) =>
      (await evidence()).changesetContributors(db, site, changeset),
  }
}

function isReview(value: unknown): value is StoredReview {
  return typeof value === 'object' && value !== null && 'requestedBy' in value
}

export function withPeople(
  store: SiteContent,
  db: D1Like,
  within: (operation: OperationStamp) => SiteContent = () => store,
): ContentStore {
  const people = new People(connect(db))
  const named = async <Result extends object>(result: Result): Promise<Result> =>
    'review' in result && isReview(result.review)
      ? { ...result, review: await people.review(result.review) }
      : result
  return {
    ...store,
    within: (operation) => withPeople(within(operation), db),
    listRevisions: async (site, entryId, limit, cursor) =>
      people.revisions(await store.listRevisions(site, entryId, limit, cursor)),
    findRevision: async (site, id) => {
      const revision = await store.findRevision(site, id)
      return revision === null ? null : ((await people.revisions([revision]))[0] ?? null)
    },
    requestReview: async (site, write) =>
      named(
        await store.requestReview(site, {
          ...write,
          requesterName: await people.nameOf(write.actor.userId),
        }),
      ),
    approveReview: async (site, write) => named(await store.approveReview(site, write)),
    findReview: async (site, id) => {
      const review = await store.findReview(site, id)
      return review === null ? null : people.review(review)
    },
    listReviews: async (site, query) => people.reviews(await store.listReviews(site, query)),
    requestChanges: async (site, write) => named(await store.requestChanges(site, write)),
    rejectReview: async (site, write) => named(await store.rejectReview(site, write)),
    commentReview: async (site, write) => {
      const result = await store.commentReview(site, write)
      if (result.outcome !== 'commented') return result
      const [comment] = await people.comments([result.comment])
      return comment === undefined ? result : { ...result, comment }
    },
    reviewComments: async (site, reviewIds) => {
      const byReview = await store.reviewComments(site, reviewIds)
      const named = new Map<string, StoredReviewComment[]>()
      for (const comment of await people.comments([...byReview.values()].flat())) {
        named.set(comment.reviewId, [...(named.get(comment.reviewId) ?? []), comment])
      }
      return named
    },
  }
}
