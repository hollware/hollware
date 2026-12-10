import type { Clock, ContentStore, StoredReview, StoredReviewComment } from '../ports.ts'
import { connect, type D1Like } from './d1.ts'
import * as history from './history.ts'
import { People } from './people.ts'
import * as reads from './reads.ts'
import * as reviews from './reviews.ts'
import * as schedules from './schedules.ts'
import * as writes from './writes.ts'

export interface StoreOptions {
  readonly clock?: Clock
  readonly people?: D1Like
}

const systemClock: Clock = { now: () => new Date() }

export function createD1Store(db: D1Like, options: StoreOptions = {}): ContentStore {
  const database = connect(db)
  const clock = options.clock ?? systemClock
  const people = new People(connect(options.people ?? db))
  const named = async <Result extends object>(result: Result): Promise<Result> =>
    'review' in result && isReview(result.review)
      ? { ...result, review: await people.review(result.review) }
      : result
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
    relatedOf: (site, entryId) => reads.relatedOf(database, site, entryId),
    listTranslations: (site, collection, translationGroup, view) =>
      reads.listTranslations(database, site, collection, translationGroup, view),
    lookup: (site) => reads.lookup(database, site),
    lastPublication: (site, entryId) => reads.lastPublication(database, site, entryId),
    listRevisions: async (site, entryId, limit, cursor) =>
      people.revisions(await history.listRevisions(database, site, entryId, limit, cursor)),
    findRevision: async (site, id) => {
      const revision = await history.findRevision(database, site, id)
      return revision === null ? null : ((await people.revisions([revision]))[0] ?? null)
    },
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
    restoreEntry: (site, entryId, treeOf) =>
      writes.restoreEntry(database, clock, site, entryId, treeOf),
    requestReview: async (site, write) =>
      named(
        await reviews.requestReview(
          database,
          clock,
          site,
          { ...write, requesterName: await people.nameOf(write.actor.userId) },
          (entryId) => writes.whyNothingChanged(database, site, entryId),
        ),
      ),
    reviewItems: (site, reviewIds) => reviews.reviewItemsOf(database, site, reviewIds),
    revisionMarkdown: (site, ids) => reviews.revisionMarkdown(database, site, ids),
    approveReview: async (site, write) =>
      named(await writes.approveReview(database, clock, site, write)),
    findReview: async (site, id) => {
      const review = await reviews.findReview(database, site, id)
      return review === null ? null : people.review(review)
    },
    listReviews: async (site, query) =>
      people.reviews(await reviews.listReviews(database, site, query)),
    requestChanges: async (site, write) =>
      named(await reviews.requestChanges(database, clock, site, write)),
    rejectReview: async (site, write) =>
      named(await reviews.rejectReview(database, clock, site, write)),
    commentReview: async (site, write) => {
      const result = await reviews.commentReview(database, clock, site, write)
      if (result.outcome !== 'commented') return result
      const [comment] = await people.comments([result.comment])
      return comment === undefined ? result : { ...result, comment }
    },
    reviewComments: async (site, reviewIds) => {
      const byReview = await reviews.reviewCommentsOf(database, site, reviewIds)
      const all = await people.comments([...byReview.values()].flat())
      const named = new Map<string, StoredReviewComment[]>()
      for (const comment of all)
        named.set(comment.reviewId, [...(named.get(comment.reviewId) ?? []), comment])
      return named
    },
    reviewAgentRuns: (site, reviewIds) => reviews.agentRunsOf(database, site, reviewIds),
    markAgentRun: (site, run) => reviews.markAgentRun(database, clock, site, run),
  }
}

function isReview(value: unknown): value is StoredReview {
  return typeof value === 'object' && value !== null && 'requestedBy' in value
}
