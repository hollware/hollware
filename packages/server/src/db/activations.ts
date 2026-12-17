import { and, eq, type SQL, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ActivationAnswer, ActivationItem, ActivationWrite, Clock } from '../ports.ts'
import { revisionBlocks } from './blocks-schema.ts'
import type { Db } from './d1.ts'
import { definitionStatements, pathsOfPromoted } from './definitions.ts'
import { isGuardFailure, isUniqueViolation } from './errors.ts'
import { oneOf } from './lists.ts'
import { cancelPendingReview } from './reviews.ts'
import { dropSchedule, dropUnpublish } from './schedules.ts'
import {
  activationJobs,
  changesetReviews,
  changesets,
  entries,
  publications,
  releases,
  revisions,
  revisionSections,
  revisionTags,
  sites,
} from './site-schema.ts'
import { publicationRow } from './statements.ts'
import {
  basisGuards,
  guardOf,
  insertEventWhere,
  moveStatements,
  treeGuards,
  unpublishStatements,
} from './writes.ts'

function copyRevision(db: Db, site: string, from: string, id: string, now: string) {
  const source = and(eq(revisions.siteId, site), eq(revisions.id, from))
  return [
    db
      .insert(revisions)
      .select(
        sql`select ${id}, ${revisions.siteId}, ${revisions.entryId}, ${revisions.markdown}, ${revisions.frontmatter}, ${revisions.document}, ${revisions.comarkVersion}, ${revisions.pipelineVersion}, ${revisions.wordCount}, ${revisions.codeWords}, ${revisions.verdict}, ${revisions.actorKind}, ${revisions.actorUserId}, ${revisions.actorTokenId}, ${revisions.actorMeta}, null, ${revisions.translationGroup}, ${revisions.schemaVersion}, ${revisions.fieldHashes}, ${revisions.sourceLocale}, ${revisions.sourceRevisionId}, ${now}, ${now} from ${revisions} where ${source}`,
      ),
    db
      .insert(revisionTags)
      .select(
        sql`select 'tag_' || upper(hex(randomblob(13))), ${site}, ${id}, ${revisionTags.tag}, ${now}, ${now} from ${revisionTags} where ${and(eq(revisionTags.siteId, site), eq(revisionTags.revisionId, from))}`,
      ),
    db
      .insert(revisionSections)
      .select(
        sql`select 'rsc_' || upper(hex(randomblob(13))), ${site}, ${id}, ${revisionSections.position}, ${revisionSections.sectionId}, ${revisionSections.heading}, ${revisionSections.level}, ${revisionSections.hash}, ${revisionSections.mdStart}, ${revisionSections.mdEnd}, ${revisionSections.nodeStart}, ${revisionSections.nodeEnd}, ${now}, ${now} from ${revisionSections} where ${and(eq(revisionSections.siteId, site), eq(revisionSections.revisionId, from))}`,
      ),
    db
      .insert(revisionBlocks)
      .select(
        sql`select 'rbk_' || upper(hex(randomblob(13))), ${site}, ${id}, ${revisionBlocks.position}, ${revisionBlocks.blockId}, ${revisionBlocks.name}, ${revisionBlocks.parentBlockId}, ${revisionBlocks.slot}, ${revisionBlocks.hash}, ${revisionBlocks.line}, ${revisionBlocks.path}, ${now}, ${now} from ${revisionBlocks} where ${and(eq(revisionBlocks.siteId, site), eq(revisionBlocks.revisionId, from))} order by ${revisionBlocks.position}`,
      ),
  ]
}

function unscheduled(db: Db, entry: SQL | undefined, now: string) {
  return db
    .update(entries)
    .set({
      status: 'draft',
      scheduledAt: null,
      version: sql`${entries.version} + 1`,
      updatedAt: now,
    })
    .where(and(entry, eq(entries.status, 'scheduled')))
}

function itemStatements(
  db: Db,
  site: string,
  write: ActivationWrite,
  item: ActivationItem,
  now: string,
): BatchItem<'sqlite'>[] {
  const statements: BatchItem<'sqlite'>[] = []
  const entry = and(eq(entries.id, item.entryId), eq(entries.siteId, site))
  if (item.revision !== null) {
    statements.push(...copyRevision(db, site, item.revision.from, item.revision.id, now))
  }
  const published =
    item.revision === null || item.unpublish
      ? {}
      : {
          status: 'published',
          scheduledAt: null,
          publishedRev: item.revision.id,
          publishedAt: sql`coalesce(${entries.publishedAt}, ${now})`,
          publishedSortKey: item.revision.sortKey,
        }
  const head =
    item.revision === null
      ? {}
      : {
          headRev: item.revision.id,
          translationGroup: sql`(select ${revisions.translationGroup} from ${revisions} where ${and(eq(revisions.siteId, site), eq(revisions.id, item.revision.from))})`,
        }
  if (item.born) {
    const born = and(entry, eq(entries.changesetId, write.changeset))
    statements.push(
      db
        .update(entries)
        .set({
          changesetId: null,
          ...(item.place === null ? {} : item.place),
          ...head,
          ...published,
          version: sql`${entries.version} + 1`,
          updatedAt: now,
        })
        .where(born),
    )
  } else {
    let at = item.version ?? 0
    if (item.move !== null) {
      statements.push(
        ...moveStatements(db, site, { ...item, ...item.move.from }, item.move.write, now),
      )
      at += 1
    }
    if (item.unpublish) {
      statements.push(
        ...unpublishStatements(
          db,
          site,
          { entryId: item.entryId, expectedVersion: at, actor: write.actor, event: item.event },
          now,
        ).statements,
      )
      at += 1
    }
    if (item.revision !== null) {
      statements.push(
        db
          .update(entries)
          .set({ ...head, ...published, version: sql`${entries.version} + 1`, updatedAt: now })
          .where(and(entry, eq(entries.version, at))),
      )
    }
    statements.push(
      dropSchedule(db, site, item.entryId),
      dropUnpublish(db, site, item.entryId),
      unscheduled(db, entry, now),
    )
  }
  if (item.revision !== null && !item.unpublish) {
    const row = publicationRow({
      site,
      entryId: item.entryId,
      now,
      actor: write.actor,
      publish: {
        revisionId: item.revision.id,
        verdict: item.revision.verdict,
        acknowledged: item.revision.acknowledged,
      },
    })
    statements.push(
      db.insert(publications).values(row),
      insertEventWhere(db, site, item.entryId, item.event, 'entry.published', now, []),
    )
  }
  return statements
}

function takeOver(db: Db, site: string, items: readonly ActivationItem[], now: string) {
  return items
    .filter((item) => !item.born)
    .flatMap(({ entryId, version }) => {
      const at = version ?? 0
      const entry = and(eq(entries.id, entryId), eq(entries.siteId, site), eq(entries.version, at))
      return [
        guardOf(db, site, sql`not exists (select 1 from ${entries} where ${entry})`),
        cancelPendingReview(db, site, entryId, at, now),
      ]
    })
}

function jobStatements(db: Db, site: string, job: string, release: string, now: string) {
  const scheduled = and(
    eq(activationJobs.siteId, site),
    eq(activationJobs.id, job),
    eq(activationJobs.state, 'scheduled'),
  )
  return [
    guardOf(db, site, sql`not exists (select 1 from ${activationJobs} where ${scheduled})`),
    db
      .update(sites)
      .set({
        operationId: sql`(select ${activationJobs.operationId} from ${activationJobs} where ${scheduled})`,
      })
      .where(eq(sites.id, site)),
    db
      .update(activationJobs)
      .set({ state: 'done', releaseId: release, updatedAt: now })
      .where(scheduled),
  ]
}

function lastApproval(site: string, write: ActivationWrite) {
  return sql`not exists (select 1 from ${changesetReviews} where ${and(
    eq(changesetReviews.siteId, site),
    eq(changesetReviews.id, write.review),
    eq(changesetReviews.status, 'approved'),
    sql`${changesetReviews.decision} = (select max("d"."decision") from "changeset_reviews" as "d" where "d"."site_id" = ${site} and "d"."changeset_id" = ${write.changeset})`,
  )})`
}

function freeGroups(db: Db, site: string, items: readonly ActivationItem[]) {
  const revised = items.filter(({ revision }) => revision !== null).map(({ entryId }) => entryId)
  return db
    .update(entries)
    .set({ translationGroup: null })
    .where(and(eq(entries.siteId, site), oneOf(entries.id, revised)))
}

export async function activateChangeset(
  db: Db,
  clock: Clock,
  site: string,
  write: ActivationWrite,
): Promise<ActivationAnswer> {
  const now = clock.now().toISOString()
  const outgoing = await pathsOfPromoted(db, site, write.definition?.promotions ?? [])
  const open = and(
    eq(changesets.id, write.changeset),
    eq(changesets.siteId, site),
    eq(changesets.status, 'open'),
  )
  const atSite = eq(sites.id, site)
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(
      db,
      site,
      sql`not exists (select 1 from ${changesets} where ${and(open, eq(changesets.generation, write.generation))})`,
    ),
    guardOf(db, site, sql`${sites.activationSeq} <> ${write.baseSeq}`),
    ...basisGuards(db, site, [write.basis]),
    guardOf(db, site, lastApproval(site, write)),
    ...(write.job === undefined ? [] : jobStatements(db, site, write.job, write.releaseId, now)),
    db
      .insert(releases)
      .select(
        sql`select ${write.genesisId}, ${site}, ${sites.activationSeq}, null, 'genesis', null, null, null, null, null, ${now}, ${now}, ${sites.activationSeq}, null, ${sites.operationId} from ${sites} where ${and(atSite, sql`${sites.releaseId} is null`)}`,
      ),
    db
      .update(sites)
      .set({ releaseId: write.genesisId })
      .where(and(atSite, sql`${sites.releaseId} is null`)),
    ...takeOver(db, site, write.items, now),
    freeGroups(db, site, write.items),
    ...write.items.flatMap((item) => itemStatements(db, site, write, item, now)),
    ...(write.definition === null
      ? []
      : definitionStatements(db, site, write.definition, now, outgoing)),
    db
      .insert(releases)
      .select(
        sql`select ${write.releaseId}, ${site}, ${sites.activationSeq}, ${sites.releaseId}, 'changeset', ${write.changeset}, ${write.review}, ${write.generation}, ${write.hash}, ${write.actor.userId}, ${now}, ${now}, ${write.baseSeq}, null, ${sites.operationId} from ${sites} where ${atSite}`,
      ),
    db.update(sites).set({ releaseId: write.releaseId }).where(atSite),
    db
      .update(changesets)
      .set({ status: 'activated', activatedAt: now, releaseId: write.releaseId, updatedAt: now })
      .where(open),
    ...treeGuards(db, site, write.trees),
    ...(write.job === undefined ? [] : [db.update(sites).set({ operationId: null }).where(atSite)]),
  ]
  const [first, ...rest] = statements
  if (first === undefined) throw new Error('An activation has no statements')
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    const unique = isUniqueViolation(error)
    if (!unique && !isGuardFailure(error)) throw error
    if (unique) return { outcome: 'taken' }
    const [state] = await db
      .select({ status: changesets.status })
      .from(changesets)
      .where(and(eq(changesets.id, write.changeset), eq(changesets.siteId, site)))
    return { outcome: state?.status === 'open' ? 'conflict' : 'not_open' }
  }
  const [release] = await db
    .select({ id: releases.id, seq: releases.seq, previousId: releases.previousId })
    .from(releases)
    .where(and(eq(releases.siteId, site), eq(releases.id, write.releaseId)))
  if (release === undefined) throw new Error(`The activation ${write.releaseId} left no release`)
  return { outcome: 'activated', release, replacedDrafts: write.replacedDrafts }
}
