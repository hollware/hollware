import type { Clock, ContentStore, StoredReview, StoredReviewComment } from '../ports.ts'
import * as activationJobs from './activation-jobs.ts'
import * as activations from './activations.ts'
import * as changesetReviews from './changeset-reviews.ts'
import * as changesets from './changesets.ts'
import { connect, type D1Like } from './d1.ts'
import * as history from './history.ts'
import * as overlay from './overlay.ts'
import { People } from './people.ts'
import * as reads from './reads.ts'
import * as releases from './releases.ts'
import * as reviews from './reviews.ts'
import * as schedules from './schedules.ts'
import * as writes from './writes.ts'

export interface StoreOptions {
  readonly clock?: Clock
  readonly people?: D1Like
}

type ReviewRequest = Parameters<ContentStore['requestReview']>[1]

export type SiteContent = Omit<ContentStore, 'requestReview'> & {
  requestReview(
    site: string,
    write: ReviewRequest & { readonly requesterName: string | null },
  ): ReturnType<ContentStore['requestReview']>
}

const systemClock: Clock = { now: () => new Date() }

export function createSiteStore(db: D1Like, options: { readonly clock?: Clock } = {}): SiteContent {
  const database = connect(db)
  const clock = options.clock ?? systemClock
  return {
    findEntry: (site, ref, view) => reads.findEntry(database, site, ref, view),
    findEntryById: (site, id, view) => reads.findEntryById(database, site, id, view),
    listEntries: (site, query) => reads.listEntries(database, site, query),
    childrenOf: (site, ref, view) => reads.childrenOf(database, site, ref, view),
    descendantsOf: (site, ref) => reads.descendantsOf(database, site, ref),
    summariesBySlug: (site, ref, slugs, view) =>
      reads.summariesBySlug(database, site, ref, slugs, view),
    deepestDepth: (site, collection) => reads.deepestDepth(database, site, collection),
    redirectOf: (site, ref) => reads.redirectOf(database, site, ref),
    searchEntries: (site, query) => reads.searchEntries(database, site, query),
    findSummaries: (site, ids, view) => reads.findSummaries(database, site, ids, view),
    referrers: (site, needles) => reads.referrers(database, site, needles),
    relatedOf: (site, entryId) => reads.relatedOf(database, site, entryId),
    listTranslations: (site, collection, translationGroup, view) =>
      reads.listTranslations(database, site, collection, translationGroup, view),
    lookup: (site, changeset) => reads.lookup(database, site, changeset ?? null),
    lastPublication: (site, entryId) => reads.lastPublication(database, site, entryId),
    listRevisions: (site, entryId, limit, cursor) =>
      history.listRevisions(database, site, entryId, limit, cursor),
    findRevision: (site, id) => history.findRevision(database, site, id),
    sourceHeadTimes: (site, sourceLocale, pairs) =>
      history.sourceHeadTimes(database, site, sourceLocale, pairs),
    revisionTimes: (site, ids) => history.revisionTimes(database, site, ids),
    createEntry: (site, entry) => writes.createEntry(database, clock, site, entry),
    appendRevision: (site, write) => writes.appendRevision(database, clock, site, write),
    publish: (site, write) => writes.publish(database, clock, site, write),
    publishGroup: (site, group) => writes.publishGroup(database, clock, site, group),
    schedule: (site, write) => schedules.schedule(database, clock, site, write),
    scheduleGroup: (site, write) => schedules.scheduleGroup(database, clock, site, write),
    groupSchedules: (site, group) => schedules.groupSchedules(database, site, group),
    dueSchedules: (site, now) => schedules.dueSchedules(database, site, now),
    cancelSchedule: (site, entryId) => schedules.cancelSchedule(database, clock, site, entryId),
    scheduleUnpublish: (site, write) => schedules.scheduleUnpublish(database, clock, site, write),
    cancelUnpublish: (site, entryId) => schedules.cancelUnpublish(database, site, entryId),
    unpublishOf: (site, entryId) => schedules.unpublishOf(database, site, entryId),
    dueUnpublishes: (site, now) => schedules.dueUnpublishes(database, site, now),
    unpublish: (site, write) => writes.unpublish(database, clock, site, write),
    trashEntry: (site, write) => writes.trashEntry(database, clock, site, write),
    moveEntry: (site, write) => writes.moveEntry(database, clock, site, write),
    listRedirects: (site, query) => writes.listRedirects(database, site, query),
    createChangeset: (site, write) => changesets.createChangeset(database, clock, site, write),
    findChangeset: (site, id) => changesets.findChangeset(database, site, id),
    listChangesets: (site, query) => changesets.listChangesets(database, site, query),
    productionBase: (site) => changesets.productionBase(database, site),
    abandonChangeset: (site, id) => changesets.abandonChangeset(database, clock, site, id),
    activateChangeset: (site, write) => activations.activateChangeset(database, clock, site, write),
    activationOf: (site, key) => activations.activationOf(database, site, key),
    listReleases: (site, query) => releases.listReleases(database, site, query),
    findRelease: (site, id) => releases.findRelease(database, site, id),
    rollbackPlan: (site, release) => releases.rollbackPlan(database, site, release),
    rollbackRelease: (site, write) => releases.rollbackRelease(database, clock, site, write),
    rollbackOf: (site, key) => releases.rollbackOf(database, site, key),
    scheduleActivation: (site, job) =>
      activationJobs.scheduleActivation(database, clock, site, job),
    cancelActivation: (site, changeset, generation) =>
      activationJobs.cancelActivation(database, clock, site, changeset, generation),
    scheduledActivation: (site, changeset) =>
      activationJobs.scheduledActivation(database, site, changeset),
    dueActivations: (site, now) => activationJobs.dueActivations(database, site, now),
    failActivation: (site, id, failure) =>
      activationJobs.failActivation(database, clock, site, id, failure),
    findChangesetReview: (site, id) => changesetReviews.findChangesetReview(database, site, id),
    pendingChangesetReview: (site, changeset) =>
      changesetReviews.pendingChangesetReview(database, site, changeset),
    lastChangesetDecision: (site, changeset) =>
      changesetReviews.lastChangesetDecision(database, site, changeset),
    requestChangesetReview: (site, write) =>
      changesetReviews.requestChangesetReview(database, clock, site, write),
    decideChangesetReview: (site, write) =>
      changesetReviews.decideChangesetReview(database, clock, site, write),
    findEntryIn: (site, changeset, ref) => overlay.findEntryIn(database, site, changeset, ref),
    findEntryByIdIn: (site, changeset, id) =>
      overlay.findEntryByIdIn(database, site, changeset, id),
    changesetItems: (site, changeset) => overlay.itemsOf(database, site, changeset),
    createEntryIn: (site, changeset, entry) =>
      overlay.createEntryIn(database, clock, site, changeset, entry),
    reviseIn: (site, changeset, write) => overlay.reviseIn(database, clock, site, changeset, write),
    moveIn: (site, changeset, write) => overlay.moveIn(database, clock, site, changeset, write),
    unpublishIn: (site, changeset, entryId) =>
      overlay.unpublishIn(database, clock, site, changeset, entryId),
    childrenIn: (site, changeset, parentId) =>
      overlay.childrenIn(database, site, changeset, parentId),
    restoreEntry: (site, entryId, depths) =>
      writes.restoreEntry(database, clock, site, entryId, depths),
    requestReview: (site, write) =>
      reviews.requestReview(database, clock, site, write, (entryId) =>
        writes.whyNothingChanged(database, site, entryId),
      ),
    reviewItems: (site, reviewIds) => reviews.reviewItemsOf(database, site, reviewIds),
    revisionMarkdown: (site, ids) => reviews.revisionMarkdown(database, site, ids),
    approveReview: (site, write) => writes.approveReview(database, clock, site, write),
    findReview: (site, id) => reviews.findReview(database, site, id),
    listReviews: (site, query) => reviews.listReviews(database, site, query),
    requestChanges: (site, write) => reviews.requestChanges(database, clock, site, write),
    rejectReview: (site, write) => reviews.rejectReview(database, clock, site, write),
    commentReview: (site, write) => reviews.commentReview(database, clock, site, write),
    reviewComments: (site, reviewIds) => reviews.reviewCommentsOf(database, site, reviewIds),
    reviewAgentRuns: (site, reviewIds) => reviews.agentRunsOf(database, site, reviewIds),
    markAgentRun: (site, run) => reviews.markAgentRun(database, clock, site, run),
  }
}

function isReview(value: unknown): value is StoredReview {
  return typeof value === 'object' && value !== null && 'requestedBy' in value
}

export function withPeople(store: SiteContent, db: D1Like): ContentStore {
  const people = new People(connect(db))
  const named = async <Result extends object>(result: Result): Promise<Result> =>
    'review' in result && isReview(result.review)
      ? { ...result, review: await people.review(result.review) }
      : result
  return {
    ...store,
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

export function createD1Store(db: D1Like, options: StoreOptions = {}): ContentStore {
  return withPeople(createSiteStore(db, options), options.people ?? db)
}
