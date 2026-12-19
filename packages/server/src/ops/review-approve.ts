import { HollwareError, type Scope } from '@hollware/core'
import type { StoredReview, StoredReviewItem } from '../ports.ts'
import { actorOf } from './actor.ts'
import { conflictAt, refusalVerdict, reviewView, verdictView, violationOf } from './answers.ts'
import { checkChangeset } from './changeset.ts'
import { approveChangesetReview } from './changeset-review.ts'
import { unexpectedAnswer } from './errors.ts'
import { definitionChanged, productionChanged, withLiveDefinition } from './layout-basis.ts'
import { requiredAgents } from './review-agents.ts'
import { TREE_ATTEMPTS } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

async function itemsOf(context: OperationContext, review: StoredReview) {
  const items = (await context.store.reviewItems(context.site.key, [review.id])).get(review.id)
  return items ?? []
}

async function pendingAgents(context: OperationContext, review: StoredReview, override: boolean) {
  const required = requiredAgents(context)
  if (required.length === 0) return []
  const scopes: readonly Scope[] = context.principal.scopes
  if (override && scopes.includes('schema:admin')) return []
  const runs = (await context.store.reviewAgentRuns(context.site.key, [review.id])).get(review.id)
  return required.flatMap((agent) => {
    const status = runs?.find((run) => run.agent === agent.name)?.status ?? 'queued'
    return status === 'commented' ? [] : [{ name: agent.name, status, required: true }]
  })
}

export const approveReview: OperationHandler<'approve_review'> = async (input, context) => {
  const site = context.site.key
  const ofChangeset = await context.store.findChangesetReview(site, input.id)
  if (ofChangeset !== null) return approveChangesetReview(context, ofChangeset, input)
  const review = await context.store.findReview(site, input.id)
  if (review === null) return { outcome: 'not_found' }
  if (review.status !== 'pending') return { outcome: 'not_pending', review: reviewView(review) }
  const items = await itemsOf(context, review)
  const outside = input.exclude.find((id) => !items.some((item) => item.entryId === id))
  if (outside !== undefined) {
    throw new HollwareError(
      'invalid_input',
      `The entry ${outside} is not in the review ${review.id}.`,
      'Exclude only entries that get_review lists for this review.',
    )
  }
  return approveItems(input, context, review, items)
}

async function approveItems(
  input: Parameters<typeof approveReview>[0],
  context: OperationContext,
  review: StoredReview,
  items: readonly StoredReviewItem[],
  attempts = TREE_ATTEMPTS,
): ReturnType<OperationHandler<'approve_review'>> {
  const waiting = await pendingAgents(context, review, input.override)
  if (waiting.length > 0) {
    return { outcome: 'agents_pending', review: reviewView(review), agents: waiting }
  }
  const excluded = new Set(input.exclude)
  const included = items.filter((item) => !excluded.has(item.entryId))
  if (included.length === 0) {
    throw new HollwareError(
      'invalid_input',
      'Every entry of the review is excluded, so approving it would change nothing.',
      'Leave at least one entry out of exclude, or close the review with reject_review.',
    )
  }
  const member = (item: StoredReviewItem) => ({
    id: item.entryId,
    revision: item.action === 'publish' ? item.revisionId : item.baseRevisionId,
  })
  const found = await checkChangeset(context, {
    publish: included.filter((item) => item.action === 'publish').map(member),
    unpublish: included.filter((item) => item.action === 'unpublish').map(member),
    acknowledgeWarnings: [...review.acknowledged, ...input.acknowledgeWarnings],
  })
  if (found.outcome !== 'checked') {
    const now = (await context.store.findReview(context.site.key, review.id)) ?? review
    if (now.status !== 'pending') return { outcome: 'not_pending', review: reviewView(now) }
    return { ...found, review: reviewView(now) }
  }
  const written = await context.store.approveReview(context.site.key, {
    reviewId: review.id,
    userId: actorOf(context).userId,
    publishes: found.checked.map(({ write }) => write),
    unpublishes: found.unpublishes,
    excluded: [...excluded],
    basis: found.basis,
  })
  switch (written.outcome) {
    case 'tree_changed': {
      if (attempts > 1) return approveItems(input, context, review, items, attempts - 1)
      throw productionChanged(`the approval of ${review.id}`)
    }
    case 'definition_changed': {
      if (attempts === 1) throw definitionChanged(`the approval of ${review.id}`)
      const live = await withLiveDefinition(context)
      return approveItems(input, live, review, items, attempts - 1)
    }
    case 'approved': {
      context.notify?.([
        ...found.checked.flatMap(({ write }) => (write.event ? [write.event.id] : [])),
        ...found.unpublishes.flatMap((write) => (write.event ? [write.event.id] : [])),
      ])
      const [main] = found.checked
      const at = written.review.decidedAt ?? context.clock.now().toISOString()
      return {
        outcome: 'published' as const,
        review: reviewView(written.review),
        ...(main === undefined
          ? {}
          : {
              entry: {
                ...main.summary,
                translationGroup: main.published,
                status: 'published' as const,
                version: main.write.expectedVersion + 1,
                hasUnpublishedChanges: false,
                publishedAt: main.summary.publishedAt ?? at,
                scheduledAt: null,
                updatedAt: at,
              },
              verdict: verdictView(main.verdict),
            }),
      }
    }
    case 'not_pending':
      return { outcome: 'not_pending' as const, review: reviewView(written.review) }
    case 'not_found':
      return { outcome: 'not_found' as const }
    case 'conflict':
      return {
        outcome: 'conflict' as const,
        review: reviewView(review),
        conflict: conflictAt(written.currentVersion, written.headRevision),
        failedEntry: written.entryId,
      }
    case 'too_large': {
      const failed = found.checked.find(({ write }) => write.entryId === written.entryId)
      if (failed === undefined) throw unexpectedAnswer(context, 'approve_review', written)
      return {
        outcome: 'blocked' as const,
        review: reviewView(review),
        entry: failed.summary,
        verdict: refusalVerdict('publish', [violationOf(written, failed.collection)]),
        failedEntry: written.entryId,
      }
    }
    case 'taken':
      throw unexpectedAnswer(context, 'approve_review', written)
  }
}
