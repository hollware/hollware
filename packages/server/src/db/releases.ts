import { and, desc, eq, lt, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type {
  Clock,
  EditionRestore,
  EntryProduction,
  ProductionChange,
  RedirectProduction,
  RollbackAnswer,
  RollbackPlan,
  RollbackWrite,
  StoredReleaseRecord,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { definitionSince, definitionStatements } from './definitions.ts'
import { isGuardFailure, isUniqueViolation } from './errors.ts'
import { dropSchedule, dropUnpublish } from './schedules.ts'
import {
  entries,
  productionChanges,
  publications,
  redirects,
  releases,
  revisions,
  sites,
} from './site-schema.ts'
import { publicationRow, valuesOf } from './statements.ts'
import { basisGuards, guardOf, insertEventWhere, treeGuards } from './writes.ts'
import { oneOf } from './lists.ts'

const RECORD = {
  id: releases.id,
  kind: releases.kind,
  seq: releases.seq,
  previousId: releases.previousId,
  changesetId: releases.changesetId,
  generation: releases.generation,
  hash: releases.hash,
  targetId: releases.targetId,
  createdBy: releases.createdBy,
  createdAt: releases.createdAt,
  baseSeq: releases.baseSeq,
}

const KINDS = ['genesis', 'changeset', 'rollback'] as const

function recordOf(row: {
  readonly id: string
  readonly kind: string
  readonly seq: number
  readonly previousId: string | null
  readonly changesetId: string | null
  readonly generation: number | null
  readonly hash: string | null
  readonly targetId: string | null
  readonly createdBy: string | null
  readonly createdAt: string
}): StoredReleaseRecord {
  const kind = KINDS.find((known) => known === row.kind)
  if (kind === undefined) throw new Error(`a release has the kind ${row.kind}`)
  return {
    id: row.id,
    kind,
    seq: row.seq,
    previousId: row.previousId,
    changesetId: row.changesetId,
    generation: row.generation,
    hash: row.hash,
    targetId: row.targetId,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  }
}

export async function listReleases(
  db: Db,
  site: string,
  query: { readonly limit: number; readonly cursor: number | null },
): Promise<readonly StoredReleaseRecord[]> {
  const rows = await db
    .select(RECORD)
    .from(releases)
    .where(
      and(
        eq(releases.siteId, site),
        query.cursor === null ? undefined : lt(releases.seq, query.cursor),
      ),
    )
    .orderBy(desc(releases.seq))
    .limit(query.limit)
  return rows.map(recordOf)
}

export async function findRelease(
  db: Db,
  site: string,
  id: string,
): Promise<{
  readonly release: StoredReleaseRecord
  readonly changes: readonly ProductionChange[]
} | null> {
  const [row] = await db
    .select(RECORD)
    .from(releases)
    .where(and(eq(releases.siteId, site), eq(releases.id, id)))
  if (row === undefined) return null
  const field = sql`case ${productionChanges.subject} when 'redirect' then '$.fromPath' else '$.slugPath' end`
  const changes = await db
    .select({
      seq: productionChanges.seq,
      subject: productionChanges.subject,
      id: productionChanges.subjectId,
      entryId: productionChanges.entryId,
      path: sql<
        string | null
      >`coalesce(json_extract(${productionChanges.after}, ${field}), json_extract(${productionChanges.before}, ${field}))`,
      collection: entries.collection,
      locale: entries.locale,
      slugPath: entries.slugPath,
      title: sql<unknown>`json_extract(${revisions.frontmatter}, '$.title')`,
    })
    .from(productionChanges)
    .leftJoin(entries, and(eq(entries.siteId, site), eq(entries.id, productionChanges.entryId)))
    .leftJoin(
      revisions,
      eq(revisions.id, sql`coalesce(${entries.publishedRev}, ${entries.headRev})`),
    )
    .where(
      and(
        eq(productionChanges.siteId, site),
        sql`${productionChanges.seq} > ${row.baseSeq ?? row.seq}`,
        sql`${productionChanges.seq} <= ${row.seq}`,
      ),
    )
    .orderBy(productionChanges.seq)
  return {
    release: recordOf(row),
    changes: changes.map(({ collection, locale, slugPath, title, ...change }) => ({
      ...change,
      subject: change.subject === 'redirect' ? 'redirect' : 'entry',
      entry:
        collection === null || locale === null || slugPath === null
          ? null
          : { collection, locale, slugPath, title: text(title) },
    })),
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function entryProduction(json: string): EntryProduction {
  const value: unknown = JSON.parse(json)
  const field = (name: string): unknown =>
    typeof value === 'object' && value !== null ? Reflect.get(value, name) : null
  const position = field('position')
  return {
    publishedRev: text(field('publishedRev')),
    publishedAt: text(field('publishedAt')),
    publishedSortKey: text(field('publishedSortKey')),
    slug: text(field('slug')) ?? '',
    slugPath: text(field('slugPath')) ?? '',
    parentId: text(field('parentId')),
    position: typeof position === 'number' ? position : null,
  }
}

function redirectProduction(json: string | null): RedirectProduction | null {
  if (json === null) return null
  const value: unknown = JSON.parse(json)
  const field = (name: string) =>
    text(typeof value === 'object' && value !== null ? Reflect.get(value, name) : null) ?? ''
  return {
    collection: field('collection'),
    locale: field('locale'),
    fromSlug: field('fromSlug'),
    fromPath: field('fromPath'),
    entryId: field('entryId'),
  }
}

const sameEntry = (a: EntryProduction, b: EntryProduction) =>
  (Object.keys(a) as (keyof EntryProduction)[]).every((key) => a[key] === b[key])

const sameRedirect = (a: RedirectProduction | null, b: RedirectProduction | null) =>
  a === null || b === null
    ? a === b
    : (Object.keys(a) as (keyof RedirectProduction)[]).every((key) => a[key] === b[key])

export async function rollbackPlan(
  db: Db,
  site: string,
  release: StoredReleaseRecord,
): Promise<RollbackPlan> {
  const [base] = await db
    .select({ releaseId: sites.releaseId, activationSeq: sites.activationSeq })
    .from(sites)
    .where(eq(sites.id, site))
  if (base === undefined) throw new Error(`the site ${site} has no row in its store`)
  const first = await db.all<{ subject: string; subject_id: string; before: string | null }>(sql`
    select "c"."subject", "c"."subject_id", "c"."before" from "production_changes" as "c"
    where "c"."site_id" = ${site} and "c"."seq" = (
      select min("f"."seq") from "production_changes" as "f"
      where "f"."site_id" = ${site} and "f"."subject" = "c"."subject"
        and "f"."subject_id" = "c"."subject_id" and "f"."seq" > ${release.seq})`)
  const entryBefore = new Map(
    first
      .filter((row) => row.subject === 'entry' && row.before !== null)
      .map((row) => [row.subject_id, entryProduction(row.before ?? '{}')]),
  )
  const redirectBefore = new Map(
    first
      .filter((row) => row.subject === 'redirect')
      .map((row) => [row.subject_id, redirectProduction(row.before)]),
  )
  const plan: {
    entries: RollbackPlan['entries'][number][]
    redirects: RollbackPlan['redirects'][number][]
  } = { entries: [], redirects: [] }
  if (entryBefore.size > 0) {
    const rows = await db
      .select({
        id: entries.id,
        collection: entries.collection,
        locale: entries.locale,
        publishedRev: entries.publishedRev,
        publishedAt: entries.publishedAt,
        publishedSortKey: entries.publishedSortKey,
        slug: entries.slug,
        slugPath: entries.slugPath,
        parentId: entries.parentId,
        position: entries.position,
        group: entries.publishedTranslationGroup,
        deletedAt: entries.deletedAt,
      })
      .from(entries)
      .where(and(eq(entries.siteId, site), oneOf(entries.id, entryBefore.keys())))
    const revised = [...entryBefore.values()].flatMap(({ publishedRev }) => publishedRev ?? [])
    const groups = new Map(
      (
        await db
          .select({ id: revisions.id, group: revisions.translationGroup })
          .from(revisions)
          .where(and(eq(revisions.siteId, site), oneOf(revisions.id, revised)))
      ).map((row) => [row.id, row.group]),
    )
    for (const { id, collection, locale, deletedAt, group, ...now } of rows) {
      const before = entryBefore.get(id)
      if (before === undefined || sameEntry(before, now)) continue
      plan.entries.push({
        id,
        collection,
        locale,
        before,
        now: { ...now, trashed: deletedAt !== null },
        groups: {
          before: groups.get(before.publishedRev ?? '') ?? null,
          now: group,
        },
      })
    }
  }
  if (redirectBefore.size > 0) {
    const rows = await db
      .select({
        id: redirects.id,
        collection: redirects.collection,
        locale: redirects.locale,
        fromSlug: redirects.fromSlug,
        fromPath: redirects.fromPath,
        entryId: redirects.entryId,
      })
      .from(redirects)
      .where(and(eq(redirects.siteId, site), oneOf(redirects.id, redirectBefore.keys())))
    const current = new Map(rows.map(({ id, ...row }) => [id, row]))
    for (const [id, before] of redirectBefore) {
      const now = current.get(id) ?? null
      if (!sameRedirect(before, now)) plan.redirects.push({ id, before, now })
    }
  }
  return { base, ...plan, definition: await definitionSince(db, site, release) }
}

function redirectStatements(
  db: Db,
  site: string,
  write: Pick<RollbackWrite, 'redirects'>,
  now: string,
) {
  const byId = (id: string) => and(eq(redirects.siteId, site), eq(redirects.id, id))
  const statements: BatchItem<'sqlite'>[] = []
  for (const { id, before } of write.redirects) {
    if (before === null) statements.push(db.delete(redirects).where(byId(id)))
  }
  for (const { id, before, now: current } of write.redirects) {
    if (before === null) continue
    statements.push(
      current === null
        ? db
            .insert(redirects)
            .values({ id, siteId: site, ...before, createdAt: now, updatedAt: now })
        : db
            .update(redirects)
            .set({ ...before, updatedAt: now })
            .where(byId(id)),
    )
  }
  return statements
}

function entryStatements(
  db: Db,
  site: string,
  write: Pick<RollbackWrite, 'entries' | 'actor' | 'trees'>,
  now: string,
) {
  const byId = (id: string) => and(eq(entries.siteId, site), eq(entries.id, id))
  const statements: BatchItem<'sqlite'>[] = write.entries.map(({ id, before }) =>
    db
      .update(entries)
      .set({ slug: sql`'~' || ${entries.id}` })
      .where(and(byId(id), sql`${entries.slug} <> ${before.slug}`)),
  )
  for (const { id, before, published, event } of write.entries) {
    const live = before.publishedRev !== null
    statements.push(
      dropSchedule(db, site, id),
      dropUnpublish(db, site, id),
      db
        .update(entries)
        .set({
          ...before,
          publishedSortKey: live ? before.publishedSortKey : null,
          status: live ? 'published' : 'draft',
          scheduledAt: null,
          ...(live ? { deletedAt: null } : {}),
          version: sql`${entries.version} + 1`,
          updatedAt: now,
        })
        .where(byId(id)),
    )
    if (published) {
      const row = publicationRow({ site, entryId: id, now, actor: write.actor, publish: null })
      statements.push(
        live
          ? db.insert(publications).select(
              sql`select ${valuesOf(publications, {
                ...row,
                action: 'publish',
                revisionId: publications.revisionId,
                verdict: publications.verdict,
                acknowledged: publications.acknowledged,
              })} from ${publications} where ${and(
                eq(publications.siteId, site),
                eq(publications.revisionId, before.publishedRev),
              )} order by ${publications.createdAt} desc limit 1`,
            )
          : db.insert(publications).values(row),
      )
    }
    if (event !== null) {
      statements.push(
        insertEventWhere(
          db,
          site,
          id,
          event,
          live ? 'entry.published' : 'entry.unpublished',
          now,
          [],
        ),
      )
    }
  }
  for (const tree of write.trees) {
    const sameTree = sql`"entries"."site_id" = ${site} and "entries"."collection" = ${tree.collection} and "entries"."locale" = ${tree.locale} and "entries"."changeset_id" is null and "entries"."parent_id" is not null`
    const path = sql`(select "p"."slug_path" || '/' || "entries"."slug" from "entries" as "p" where "p"."id" = "entries"."parent_id" and "p"."site_id" = "entries"."site_id")`
    for (let level = 1; level < tree.maxDepth; level += 1) {
      statements.push(
        db
          .update(entries)
          .set({ slugPath: path })
          .where(sql`${sameTree} and "entries"."slug_path" is not ${path}`),
      )
    }
  }
  return statements
}

export async function rollbackRelease(
  db: Db,
  clock: Clock,
  site: string,
  write: RollbackWrite,
): Promise<RollbackAnswer> {
  const now = clock.now().toISOString()
  const atSite = eq(sites.id, site)
  const definition =
    write.definition === null ? [] : definitionStatements(db, site, write.definition, now)
  const archives =
    write.definition?.changes.some(
      ({ path, after }) => path.at(-1) === 'maintenance' && after === '"archived"',
    ) ?? false
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(
      db,
      site,
      sql`(${sites.activationSeq} <> ${write.base.activationSeq} or ${sites.releaseId} is not ${write.base.releaseId})`,
    ),
    ...basisGuards(db, site, [write.basis]),
    ...(archives ? [] : definition),
    ...redirectStatements(db, site, write, now),
    ...entryStatements(db, site, write, now),
    ...(archives ? definition : []),
    db
      .insert(releases)
      .select(
        sql`select ${write.releaseId}, ${site}, ${sites.activationSeq}, ${sites.releaseId}, 'rollback', null, null, null, null, ${write.actor.userId}, ${now}, ${now}, ${write.base.activationSeq}, ${write.target}, ${sites.operationId} from ${sites} where ${atSite}`,
      ),
    db.update(sites).set({ releaseId: write.releaseId }).where(atSite),
    ...treeGuards(db, site, write.trees),
  ]
  const [head, ...rest] = statements
  if (head === undefined) throw new Error('A rollback has no statements')
  try {
    await db.batch([head, ...rest])
  } catch (error) {
    const unique = isUniqueViolation(error)
    if (!unique && !isGuardFailure(error)) throw error
    if (unique) return { outcome: 'taken' }
    const [now] = await db
      .select({
        releaseId: sites.releaseId,
        activationSeq: sites.activationSeq,
        version: sites.version,
      })
      .from(sites)
      .where(atSite)
    const moved =
      now?.releaseId !== write.base.releaseId ||
      now.activationSeq !== write.base.activationSeq ||
      now.version !== write.basis.version
    return { outcome: moved ? 'conflict' : 'taken' }
  }
  const [release] = await db
    .select({ id: releases.id, seq: releases.seq, previousId: releases.previousId })
    .from(releases)
    .where(and(eq(releases.siteId, site), eq(releases.id, write.releaseId)))
  if (release === undefined) throw new Error(`The rollback ${write.releaseId} left no release`)
  return { outcome: 'rolled_back', release }
}

export async function restoreEdition(
  db: Db,
  clock: Clock,
  site: string,
  write: EditionRestore,
): Promise<{ readonly outcome: 'restored' | 'conflict' | 'taken' }> {
  const now = clock.now().toISOString()
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(
      db,
      site,
      sql`(${sites.activationSeq} <> ${write.base.activationSeq} or ${sites.releaseId} is not ${write.base.releaseId})`,
    ),
    ...basisGuards(db, site, [write.basis]),
    ...redirectStatements(db, site, write, now),
    ...entryStatements(db, site, write, now),
    ...treeGuards(db, site, write.trees),
  ]
  const [head, ...rest] = statements
  if (head === undefined) throw new Error('A restore has no statements')
  try {
    await db.batch([head, ...rest])
  } catch (error) {
    if (isUniqueViolation(error)) return { outcome: 'taken' }
    if (!isGuardFailure(error)) throw error
    const [now] = await db
      .select({
        releaseId: sites.releaseId,
        activationSeq: sites.activationSeq,
        version: sites.version,
      })
      .from(sites)
      .where(eq(sites.id, site))
    const moved =
      now?.releaseId !== write.base.releaseId ||
      now.activationSeq !== write.base.activationSeq ||
      now.version !== write.basis.version
    return { outcome: moved ? 'conflict' : 'taken' }
  }
  return { outcome: 'restored' }
}
