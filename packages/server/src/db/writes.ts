import { newId } from '@hollware/core'
import type { EntryRef } from '@hollware/core'
import { and, eq, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { alias } from 'drizzle-orm/sqlite-core'

import type {
  DefinitionBasis,
  Actor,
  Clock,
  EntryParent,
  EntryView,
  InTrash,
  MoveWrite,
  NewEntry,
  NewRevision,
  OutboxEvent,
  PublishWrite,
  StoredReview,
  StoredRevision,
  TreeScope,
  UnpublishWrite,
  WriteRefusal,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { GUARD_FAILED, isGuardFailure, isUniqueViolation } from './errors.ts'
import { descendantRange, findEntryById, findRevision, referenced } from './reads.ts'
import { approvePendingReview, cancelPendingReview, findReview } from './reviews.ts'
import { dropSchedule, dropUnpublish } from './schedules.ts'
import { entryFields, toEntry } from './rows.ts'
import {
  entries,
  outbox,
  publications,
  redirects,
  reviewItems,
  reviews,
  revisions,
  schedules,
  sites,
  unpublishes,
} from './site-schema.ts'
import { tooLarge } from './size.ts'
import { valuesOf } from './statements.ts'
import { chunk, rowsPerStatement } from './chunks.ts'
import {
  distinctTags,
  insertPublishAtVersion,
  insertRevisionAtVersion,
  insertBlocks,
  insertSections,
  insertTags,
  insertUnpublishIfPublished,
  publicationRow,
  revisionRow,
} from './statements.ts'
import { listsOf, oneOf } from './lists.ts'

type Taken = Extract<WriteRefusal, { outcome: 'taken' }>

async function attempt<Results, Refusal extends Taken | InTrash = Taken>(
  batch: Promise<Results>,
  holder: () => Promise<Refusal | null>,
): Promise<{ readonly written: Results } | { readonly taken: Refusal }> {
  try {
    return { written: await batch }
  } catch (error) {
    const taken = isUniqueViolation(error) ? await holder() : null
    if (taken === null) throw error
    return { taken }
  }
}

async function holderOfNewEntry(
  db: Db,
  site: string,
  entry: EntryRef & { readonly translationGroup: string | null },
): Promise<Taken | InTrash | null> {
  const rows = await db
    .select({ id: entries.id, slug: entries.slug, deletedAt: entries.deletedAt })
    .from(entries)
    .where(
      and(
        eq(entries.siteId, site),
        eq(entries.collection, entry.collection),
        eq(entries.locale, entry.locale),
        or(
          eq(entries.slug, entry.slug),
          entry.translationGroup === null
            ? undefined
            : eq(entries.translationGroup, entry.translationGroup),
        ),
      ),
    )
  const holder = rows.find((row) => row.slug === entry.slug) ?? rows[0]
  if (holder === undefined) return null
  if (holder.deletedAt !== null) {
    const view = await findTrashed(db, site, holder.id)
    if (view !== null) return { outcome: 'in_trash', view }
  }
  return holder.slug === entry.slug
    ? { outcome: 'taken', field: 'slug', by: holder.id }
    : { outcome: 'taken', field: 'translationGroup', by: holder.id }
}

async function holderOfTranslation(
  db: Db,
  site: string,
  entryId: string,
  translationGroup: string | null,
): Promise<Taken | null> {
  if (translationGroup === null) return null
  const other = alias(entries, 'other')
  const [row] = await db
    .select({ id: other.id })
    .from(entries)
    .innerJoin(
      other,
      and(
        eq(other.siteId, entries.siteId),
        eq(other.collection, entries.collection),
        eq(other.locale, entries.locale),
        eq(other.translationGroup, translationGroup),
        ne(other.id, entries.id),
      ),
    )
    .where(and(eq(entries.siteId, site), eq(entries.id, entryId)))
    .limit(1)
  return row === undefined ? null : { outcome: 'taken', field: 'translationGroup', by: row.id }
}

export async function whyNothingChanged(
  db: Db,
  site: string,
  entryId: string,
): Promise<Extract<WriteRefusal, { outcome: 'conflict' | 'not_found' }>> {
  const [row] = await db
    .select({ version: entries.version, headRev: entries.headRev })
    .from(entries)
    .where(and(eq(entries.siteId, site), eq(entries.id, entryId)))
    .limit(1)
  return row === undefined
    ? { outcome: 'not_found' }
    : { outcome: 'conflict', currentVersion: row.version, headRevision: row.headRev }
}

function storedRevision(input: {
  readonly id: string
  readonly entryId: string
  readonly now: string
  readonly revision: NewRevision
  readonly translationGroup: string | null
  readonly tags: readonly string[]
}): StoredRevision {
  const { revision } = input
  return {
    id: input.id,
    entryId: input.entryId,
    markdown: revision.markdown,
    frontmatter: revision.frontmatter,
    document: revision.document,
    comarkVersion: revision.comarkVersion,
    pipelineVersion: revision.pipelineVersion,
    wordCount: revision.wordCount,
    codeWords: revision.codeWords,
    verdict: revision.verdict,
    tags: input.tags,
    actor: revision.actor,
    translationGroup: input.translationGroup,
    translatedFrom: revision.translatedFrom,
    createdAt: input.now,
  }
}

function parentMoved(db: Db, site: string, parent: EntryParent) {
  return guardOf(
    db,
    site,
    sql`not exists (select 1 from ${entries} where ${and(
      eq(entries.id, parent.id),
      eq(entries.siteId, site),
      eq(entries.slugPath, parent.slugPath),
      isNull(entries.deletedAt),
    )})`,
  )
}

function lastPosition(site: string, entry: EntryRef, parentId: string | null) {
  return sql<number>`(select coalesce(max(${entries.position}) + 1, 0) from ${entries} where ${and(
    eq(entries.siteId, site),
    eq(entries.collection, entry.collection),
    eq(entries.locale, entry.locale),
    sql`${entries.parentId} is ${parentId}`,
  )})`
}

function hasChildren(db: Db, site: string, entryId: string, published: boolean) {
  return guardOf(
    db,
    site,
    sql`exists (select 1 from "entries" as "child" where "child"."site_id" = ${site} and "child"."parent_id" = ${entryId} and "child"."deleted_at" is null${published ? sql` and "child"."status" = 'published'` : sql``})`,
  )
}

async function guarded<Result>(
  run: Promise<Result>,
): Promise<{ readonly done: Result } | { readonly guardFailed: true }> {
  try {
    return { done: await run }
  } catch (error) {
    if (isGuardFailure(error)) return { guardFailed: true }
    throw error
  }
}

export async function createEntry(
  db: Db,
  clock: Clock,
  site: string,
  entry: NewEntry,
): Promise<
  | { readonly outcome: 'saved'; readonly view: EntryView }
  | WriteRefusal
  | InTrash
  | { readonly outcome: 'tree_changed' }
> {
  const now = clock.now().toISOString()
  const entryId = newId('ent')
  const revisionId = newId('rev')
  const row = revisionRow({
    id: revisionId,
    site,
    entryId,
    now,
    revision: entry.revision,
    translationGroup: entry.translationGroup,
  })
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const tags = distinctTags(entry.revision.tags)
  const parent = entry.parent ?? null
  const slugPath = parent === null ? entry.slug : `${parent.slugPath}/${entry.slug}`
  const insert = db.insert(entries).values({
    id: entryId,
    siteId: site,
    collection: entry.collection,
    locale: entry.locale,
    slug: entry.slug,
    parentId: parent?.id ?? null,
    position:
      entry.tree === null || entry.tree === undefined
        ? null
        : lastPosition(site, entry, parent?.id ?? null),
    slugPath,
    translationGroup: entry.translationGroup,
    status: 'draft',
    version: 1,
    headRev: revisionId,
    publishedRev: null,
    publishedAt: null,
    publishedSortKey: null,
    scheduledAt: null,
    createdAt: now,
    updatedAt: now,
    pageKey: entryId,
  })
  const statements: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [
    insert,
    ...(parent === null ? [] : [parentMoved(db, site, parent)]),
    db.insert(revisions).values(row),
    ...insertTags(db, { site, revisionId, tags, now }),
    ...insertSections(db, { site, revisionId, sections: entry.revision.sections, now }),
    ...insertBlocks(db, { site, revisionId, blocks: entry.revision.blocks, now }),
    ...treeGuards(db, site, [entry.tree]),
  ]
  const outcome = await guarded(
    attempt(db.batch(statements), () => holderOfNewEntry(db, site, entry)),
  )
  if ('guardFailed' in outcome) return { outcome: 'tree_changed' }
  const result = outcome.done
  if ('taken' in result) return result.taken
  const stored = await findEntryById(db, site, entryId, 'head')
  if (stored === null) throw new Error(`The entry ${entryId} is not there after its creation`)
  return { outcome: 'saved', view: stored }
}

export async function appendRevision(
  db: Db,
  clock: Clock,
  site: string,
  write: {
    readonly entryId: string
    readonly expectedVersion: number
    readonly translationGroup: string | null
    readonly revision: NewRevision
  },
): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal> {
  const now = clock.now().toISOString()
  const revisionId = newId('rev')
  const row = revisionRow({
    id: revisionId,
    site,
    entryId: write.entryId,
    now,
    revision: write.revision,
    translationGroup: write.translationGroup,
  })
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const tags = distinctTags(write.revision.tags)
  const result = await attempt(
    db.batch([
      insertRevisionAtVersion(db, row, write.expectedVersion),
      ...insertTags(db, { site, revisionId, tags, now }),
      ...insertSections(db, { site, revisionId, sections: write.revision.sections, now }),
      ...insertBlocks(db, { site, revisionId, blocks: write.revision.blocks, now }),
      cancelPendingReview(db, site, write.entryId, write.expectedVersion, now),
      db
        .update(entries)
        .set({
          version: sql`${entries.version} + 1`,
          headRev: revisionId,
          translationGroup: write.translationGroup,
          updatedAt: now,
        })
        .where(
          and(
            eq(entries.id, write.entryId),
            eq(entries.siteId, site),
            eq(entries.version, write.expectedVersion),
          ),
        )
        .returning(entryFields),
    ]),
    () => holderOfTranslation(db, site, write.entryId, write.translationGroup),
  )
  if ('taken' in result) return result.taken
  const updated = result.written.at(-1)
  const [changed] = Array.isArray(updated) ? updated : []
  if (changed === undefined) return whyNothingChanged(db, site, write.entryId)
  return {
    outcome: 'saved',
    view: {
      entry: toEntry(changed),
      revision: storedRevision({
        id: revisionId,
        entryId: write.entryId,
        now,
        revision: write.revision,
        translationGroup: write.translationGroup,
        tags,
      }),
    },
  }
}

function beforePublish(
  db: Db,
  site: string,
  write: PublishWrite,
  now: string,
  closesReviews: boolean,
): BatchItem<'sqlite'>[] {
  return [
    dropScheduleAtVersion(db, site, write.entryId, write.expectedVersion),
    insertEventWhere(db, site, write.entryId, write.event ?? null, 'entry.published', now, [
      eq(entries.version, write.expectedVersion),
    ]),
    ...(closesReviews
      ? [
          approvePendingReview(
            db,
            site,
            write.entryId,
            write.expectedVersion,
            write.actor.userId,
            now,
          ),
          cancelPendingReview(db, site, write.entryId, write.expectedVersion, now),
        ]
      : []),
  ]
}

function publishedAt(db: Db, site: string, write: PublishWrite, now: string) {
  return db
    .update(entries)
    .set({
      status: 'published',
      scheduledAt: null,
      publishedRev: entries.headRev,
      publishedAt: sql`coalesce(${entries.publishedAt}, ${now})`,
      publishedSortKey: write.sortKey,
      version: sql`${entries.version} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(entries.id, write.entryId),
        eq(entries.siteId, site),
        eq(entries.version, write.expectedVersion),
      ),
    )
    .returning(entryFields)
}

export function groupsHeld(db: Db, site: string, ids: readonly string[]) {
  const other = alias(entries, 'other')
  const together = and(
    eq(other.siteId, entries.siteId),
    eq(other.collection, entries.collection),
    eq(other.publishedTranslationGroup, entries.publishedTranslationGroup),
    eq(other.locale, entries.locale),
    eq(other.status, 'published'),
    ne(other.id, entries.id),
  )
  return guardOf(
    db,
    site,
    sql`exists (select 1 from ${entries} join ${entries} as "other" on ${together} where ${and(eq(entries.siteId, site), oneOf(entries.id, ids))})`,
  )
}

function publicationOf(site: string, write: PublishWrite, now: string) {
  return publicationRow({
    site,
    entryId: write.entryId,
    now,
    actor: write.actor,
    publish: { revisionId: newId('rev'), verdict: write.verdict, acknowledged: write.acknowledged },
  })
}

export async function publish(
  db: Db,
  clock: Clock,
  site: string,
  write: PublishWrite,
): Promise<
  | { readonly outcome: 'published'; readonly view: EntryView }
  | WriteRefusal
  | { readonly outcome: 'tree_changed' | 'definition_changed' }
> {
  const now = clock.now().toISOString()
  const row = publicationOf(site, write, now)
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const writes: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [
    insertPublishAtVersion(db, row, write.expectedVersion),
    ...beforePublish(db, site, write, now, true),
    publishedAt(db, site, write, now),
  ]
  const done = await guarded(
    db.batch([
      ...writes,
      groupsHeld(db, site, [write.entryId]),
      ...placeGuards(db, site, [write]),
      ...targetGuards(db, site, [write]),
      ...treeGuards(db, site, [write.tree]),
      ...basisGuards(db, site, [write.basis]),
    ]),
  )
  if ('guardFailed' in done) {
    if (await definitionMoved(db, site, [write.basis])) return { outcome: 'definition_changed' }
    const why = await whyNothingChanged(db, site, write.entryId)
    return why.outcome === 'conflict' && why.currentVersion === write.expectedVersion
      ? { outcome: 'tree_changed' }
      : why
  }
  const [changed] = done.done[writes.length - 1] ?? []
  if (changed === undefined) return whyNothingChanged(db, site, write.entryId)
  const entry = toEntry(changed)
  const revision =
    entry.publishedRevision === null ? null : await findRevision(db, site, entry.publishedRevision)
  if (revision === null) {
    throw new Error(`The revision that entry ${entry.id} was published at is not there`)
  }
  const { translationGroup } = revision
  return {
    outcome: 'published',
    view: { entry: { ...entry, translationGroup, publishedGroup: translationGroup }, revision },
  }
}

export function unpublishStatements(db: Db, site: string, write: UnpublishWrite, now: string) {
  const atVersion = and(
    eq(entries.id, write.entryId),
    eq(entries.siteId, site),
    eq(entries.version, write.expectedVersion),
    eq(entries.status, 'published'),
  )
  const row = publicationRow({
    site,
    entryId: write.entryId,
    now,
    actor: write.actor,
    publish: null,
  })
  return {
    id: row.id,
    statements: [
      db
        .insert(publications)
        .select(sql`select ${valuesOf(publications, row)} from ${entries} where ${atVersion}`),
      insertEventWhere(db, site, write.entryId, write.event, 'entry.unpublished', now, [
        eq(entries.version, write.expectedVersion),
        eq(entries.status, 'published'),
      ]),
      dropSchedule(db, site, write.entryId),
      dropUnpublish(db, site, write.entryId),
      db
        .update(entries)
        .set({
          status: 'draft',
          scheduledAt: null,
          publishedRev: null,
          publishedSortKey: null,
          version: sql`${entries.version} + 1`,
          updatedAt: now,
        })
        .where(atVersion),
    ],
  }
}

export function guardOf(db: Db, site: string, failed: SQL) {
  return db
    .select({ failed: sql`json(${GUARD_FAILED})` })
    .from(sites)
    .where(and(eq(sites.id, site), failed))
}

function depthLimit(site: string, tree: TreeScope): SQL {
  return sql`(select case when ${sites.definition} is null then ${tree.maxDepth} else coalesce(json_extract(${sites.definition}, ${`$.collections."${tree.collection}".nesting.maxDepth`}), 1) end from ${sites} where ${sites.id} = ${site})`
}

export function treeBroken(site: string, tree: TreeScope): SQL {
  const scope = sql`"e"."site_id" = ${site} and "e"."collection" = ${tree.collection} and "e"."locale" = ${tree.locale}`
  return sql`(exists (select 1 from "entries" as "e" left join "entries" as "p" on "p"."id" = "e"."parent_id" and "p"."site_id" = "e"."site_id" where ${scope} and (("e"."parent_id" is null and "e"."slug_path" <> "e"."slug") or ("e"."parent_id" is not null and ("p"."id" is null or "p"."collection" <> "e"."collection" or "p"."locale" <> "e"."locale" or "e"."slug_path" <> "p"."slug_path" || '/' || "e"."slug")) or ("e"."status" = 'published' and "p"."id" is not null and "p"."status" <> 'published') or (length("e"."slug_path") - length(replace("e"."slug_path", '/', '')) + 1 > ${depthLimit(site, tree)}))) or exists (select 1 from "entries" as "e" where ${scope} and "e"."deleted_at" is null and "e"."position" is not null group by "e"."parent_id", "e"."position" having count(*) > 1))`
}

export function basisGuards(
  db: Db,
  site: string,
  bases: readonly (DefinitionBasis | undefined)[],
): BatchItem<'sqlite'>[] {
  const given = new Map(
    bases.flatMap((basis) => (basis === undefined ? [] : [[JSON.stringify(basis), basis]])),
  )
  return [...given.values()].map((basis) => guardOf(db, site, movedFrom(basis)))
}

function movedFrom({ version, seq }: DefinitionBasis): SQL {
  return seq === undefined
    ? sql`(${sites.version} <> ${version} or ${sites.deletedAt} is not null)`
    : sql`(${sites.version} <> ${version} or ${sites.deletedAt} is not null or ${sites.activationSeq} <> ${seq})`
}

async function definitionMoved(
  db: Db,
  site: string,
  bases: readonly (DefinitionBasis | undefined)[],
): Promise<boolean> {
  const versions = bases.flatMap((basis) => (basis === undefined ? [] : [basis.version]))
  if (versions.length === 0) return false
  const [row] = await db
    .select({ version: sites.version, deletedAt: sites.deletedAt })
    .from(sites)
    .where(eq(sites.id, site))
  return row?.deletedAt !== null || versions.some((version) => row.version !== version)
}

export function treeGuards(
  db: Db,
  site: string,
  trees: readonly (TreeScope | null | undefined)[],
): BatchItem<'sqlite'>[] {
  const seen = new Map<string, TreeScope>()
  for (const tree of trees) {
    if (tree !== null && tree !== undefined)
      seen.set(`${tree.collection}\u0000${tree.locale}`, tree)
  }
  return [...seen.values()].map((tree) => guardOf(db, site, treeBroken(site, tree)))
}

function placeGuards(db: Db, site: string, writes: readonly PublishWrite[]): BatchItem<'sqlite'>[] {
  return writes.flatMap(({ entryId, place }) =>
    place === undefined
      ? []
      : [
          guardOf(
            db,
            site,
            sql`exists (select 1 from ${entries} where ${and(
              eq(entries.siteId, site),
              eq(entries.id, entryId),
              sql`(${entries.slugPath} <> ${place.slugPath} or ${entries.position} is not ${place.position})`,
            )})`,
          ),
        ],
  )
}

function targetGuards(
  db: Db,
  site: string,
  writes: readonly PublishWrite[],
): BatchItem<'sqlite'>[] {
  const targets = writes.flatMap((write) =>
    (write.targets ?? []).map(({ id, slugPath }) => JSON.stringify([id, slugPath])),
  )
  if (targets.length === 0) return []
  return listsOf(targets).map((list) =>
    guardOf(
      db,
      site,
      sql`exists (select 1 from json_each(${list}) as "target" where not exists (select 1 from ${entries} where ${and(
        eq(entries.siteId, site),
        sql`${entries.id} = json_extract("target"."value", '$[0]')`,
        eq(entries.status, 'published'),
        isNull(entries.deletedAt),
        sql`${entries.slugPath} = json_extract("target"."value", '$[1]')`,
      )}))`,
    ),
  )
}

function publicationsMissing(site: string, ids: readonly string[]) {
  return sql`(select count(*) from ${publications} where ${publications.siteId} = ${site} and ${publications.id} in (select "value" from json_each(${JSON.stringify(ids)}))) < ${ids.length}`
}

async function movedOf(
  db: Db,
  site: string,
  writes: readonly { readonly entryId: string; readonly expectedVersion: number }[],
): Promise<(WriteRefusal & { readonly entryId: string }) | null> {
  for (const write of writes) {
    const why = await whyNothingChanged(db, site, write.entryId)
    if (why.outcome === 'not_found' || why.currentVersion !== write.expectedVersion) {
      return { ...why, entryId: write.entryId }
    }
  }
  return null
}

export async function publishGroup(
  db: Db,
  clock: Clock,
  site: string,
  group: readonly PublishWrite[],
): Promise<
  | { readonly outcome: 'published'; readonly first: EntryView }
  | (WriteRefusal & { readonly entryId: string })
  | { readonly outcome: 'tree_changed' | 'definition_changed' }
> {
  const now = clock.now().toISOString()
  const statements: BatchItem<'sqlite'>[] = []
  const appended: string[] = []
  for (const write of group) {
    const row = publicationOf(site, write, now)
    const refusal = tooLarge(row)
    if (refusal !== null) return { ...refusal, entryId: write.entryId }
    appended.push(row.id)
    statements.push(
      insertPublishAtVersion(db, row, write.expectedVersion),
      ...beforePublish(db, site, write, now, true),
      publishedAt(db, site, write, now),
    )
  }
  try {
    const [first, ...rest]: BatchItem<'sqlite'>[] = [
      ...statements,
      guardOf(db, site, publicationsMissing(site, appended)),
      groupsHeld(
        db,
        site,
        group.map((write) => write.entryId),
      ),
      ...placeGuards(db, site, group),
      ...targetGuards(db, site, group),
      ...treeGuards(
        db,
        site,
        group.map((write) => write.tree),
      ),
      ...basisGuards(
        db,
        site,
        group.map((write) => write.basis),
      ),
    ]
    if (first !== undefined) await db.batch([first, ...rest])
  } catch (error) {
    if (!isGuardFailure(error)) throw error
    if (
      await definitionMoved(
        db,
        site,
        group.map((write) => write.basis),
      )
    ) {
      return { outcome: 'definition_changed' }
    }
    const moved = await movedOf(db, site, group)
    if (moved !== null) return moved
    return { outcome: 'tree_changed' }
  }
  const id = group[0]?.entryId ?? ''
  const first = await findEntryById(db, site, id, 'published')
  if (first === null) throw new Error(`Entry ${id} is not published after its group`)
  return { outcome: 'published', first }
}

export async function approveReview(
  db: Db,
  clock: Clock,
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
> {
  const now = clock.now().toISOString()
  const bases = [write.basis, ...write.publishes.map((one) => one.basis)]
  const pending = and(
    eq(reviews.id, write.reviewId),
    eq(reviews.siteId, site),
    eq(reviews.status, 'pending'),
  )
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(db, site, sql`not exists (select 1 from ${reviews} where ${pending})`),
    ...basisGuards(db, site, bases),
  ]
  const appended: string[] = []
  for (const publish of write.publishes) {
    const row = publicationOf(site, publish, now)
    const refusal = tooLarge(row)
    if (refusal !== null) return { ...refusal, entryId: publish.entryId }
    appended.push(row.id)
    statements.push(
      insertPublishAtVersion(db, row, publish.expectedVersion),
      ...beforePublish(db, site, publish, now, false),
      publishedAt(db, site, publish, now),
    )
  }
  for (const unpublish of write.unpublishes) {
    const written = unpublishStatements(db, site, unpublish, now)
    appended.push(written.id)
    statements.push(...written.statements)
  }
  const [first, ...rest]: BatchItem<'sqlite'>[] = [
    ...statements,
    db
      .update(reviewItems)
      .set({ excluded: 1, updatedAt: now })
      .where(
        and(
          eq(reviewItems.siteId, site),
          eq(reviewItems.reviewId, write.reviewId),
          sql`${reviewItems.entryId} in (select "value" from json_each(${JSON.stringify(write.excluded)}))`,
        ),
      ),
    db
      .update(reviews)
      .set({ status: 'approved', decidedBy: write.userId, decidedAt: now, updatedAt: now })
      .where(pending),
    guardOf(db, site, publicationsMissing(site, appended)),
    groupsHeld(
      db,
      site,
      write.publishes.map((one) => one.entryId),
    ),
    ...placeGuards(db, site, write.publishes),
    ...targetGuards(db, site, write.publishes),
    ...treeGuards(db, site, [
      ...write.publishes.map((one) => one.tree),
      ...write.unpublishes.map((one) => one.tree),
    ]),
  ]
  try {
    if (first !== undefined) await db.batch([first, ...rest])
  } catch (error) {
    if (!isGuardFailure(error)) throw error
    const review = await findReview(db, site, write.reviewId)
    if (review === null) return { outcome: 'not_found' }
    if (review.status !== 'pending') return { outcome: 'not_pending', review }
    if (await definitionMoved(db, site, bases)) return { outcome: 'definition_changed' }
    const moved = await movedOf(db, site, [...write.publishes, ...write.unpublishes])
    if (moved !== null) return moved
    return { outcome: 'tree_changed' }
  }
  const review = await findReview(db, site, write.reviewId)
  if (review === null) throw new Error(`The review ${write.reviewId} is gone after its approval`)
  return { outcome: 'approved', review }
}

export async function unpublish(
  db: Db,
  clock: Clock,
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
> {
  const now = clock.now().toISOString()
  const row = publicationRow({
    site,
    entryId: write.entryId,
    now,
    actor: write.actor,
    publish: null,
  })
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const { due } = write
  const isDue =
    due === undefined
      ? sql`1`
      : sql`exists (select 1 from ${unpublishes} where ${and(eq(unpublishes.siteId, site), eq(unpublishes.id, due))})`
  const done = await guarded(
    db.batch([
      guardOf(db, site, sql`not ${isDue}`),
      guardOf(
        db,
        site,
        sql`exists (select 1 from ${entries} where ${and(eq(entries.id, write.entryId), eq(entries.siteId, site), ne(entries.version, write.expectedVersion))})`,
      ),
      ...basisGuards(db, site, [write.basis]),
      hasChildren(db, site, write.entryId, true),
      insertUnpublishIfPublished(db, row),
      insertEventWhere(db, site, write.entryId, write.event ?? null, 'entry.unpublished', now, [
        eq(entries.status, 'published'),
      ]),
      dropSchedule(db, site, write.entryId),
      dropUnpublish(db, site, write.entryId),
      db
        .update(entries)
        .set({
          status: 'draft',
          scheduledAt: null,
          publishedRev: null,
          publishedSortKey: null,
          version: sql`${entries.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(entries.id, write.entryId),
            eq(entries.siteId, site),
            oneOf(entries.status, ['published', 'scheduled']),
          ),
        ),
      ...treeGuards(db, site, [write.tree]),
    ]),
  )
  if ('guardFailed' in done) {
    const [held] = await db
      .select({ due: isDue, seq: sites.activationSeq })
      .from(sites)
      .where(eq(sites.id, site))
    if (held?.due !== 1) return { outcome: 'superseded' }
    if (await definitionMoved(db, site, [write.basis])) return { outcome: 'definition_changed' }
    const seq = write.basis?.seq
    if (seq !== undefined && held.seq !== seq) return { outcome: 'production_changed' }
  }
  const view = await findEntryById(db, site, write.entryId, 'head')
  if (view === null) return { outcome: 'not_found' }
  if (!('guardFailed' in done)) return { outcome: 'unpublished', view }
  const { version: currentVersion, headRevision, status } = view.entry
  if (status === 'draft') return { outcome: 'unpublished', view }
  return currentVersion === write.expectedVersion
    ? { outcome: 'has_children', view }
    : { outcome: 'conflict', currentVersion, headRevision }
}

export async function trashEntry(
  db: Db,
  clock: Clock,
  site: string,
  write: {
    readonly entryId: string
    readonly expectedVersion: number
    readonly tree?: TreeScope | null
  },
): Promise<
  | { readonly outcome: 'trashed' | 'not_draft' | 'has_children'; readonly view: EntryView }
  | Extract<WriteRefusal, { readonly outcome: 'conflict' | 'not_found' }>
> {
  const now = clock.now().toISOString()
  const trashable = [
    eq(entries.status, 'draft'),
    isNull(entries.deletedAt),
    isNull(entries.changesetId),
  ]
  const done = await guarded(
    db.batch([
      hasChildren(db, site, write.entryId, false),
      cancelPendingReview(db, site, write.entryId, write.expectedVersion, now, trashable),
      db
        .update(entries)
        .set({ deletedAt: now, version: sql`${entries.version} + 1`, updatedAt: now })
        .where(
          and(
            eq(entries.id, write.entryId),
            eq(entries.siteId, site),
            eq(entries.version, write.expectedVersion),
            ...trashable,
          ),
        )
        .returning({ id: entries.id }),
      ...treeGuards(db, site, [write.tree]),
    ]),
  )
  if ('guardFailed' in done || done.done[2].length === 0) {
    const view = await findEntryById(db, site, write.entryId, 'head')
    if (view === null) return { outcome: 'not_found' }
    if (view.entry.version !== write.expectedVersion) {
      return {
        outcome: 'conflict',
        currentVersion: view.entry.version,
        headRevision: view.entry.headRevision,
      }
    }
    return { outcome: 'guardFailed' in done ? 'has_children' : 'not_draft', view }
  }
  const view = await findTrashed(db, site, write.entryId)
  if (view === null)
    throw new Error(`Entry ${write.entryId} is not in the trash after its trashing`)
  return { outcome: 'trashed', view }
}

export async function restoreEntry(
  db: Db,
  clock: Clock,
  site: string,
  entryId: string,
  depths: Readonly<Record<string, number>> = {},
): Promise<
  | { readonly outcome: 'restored' | 'not_trashed' | 'parent_in_trash'; readonly view: EntryView }
  | { readonly outcome: 'not_found' }
> {
  const now = clock.now().toISOString()
  const inTrash = await findTrashed(db, site, entryId)
  const maxDepth = inTrash === null ? undefined : depths[inTrash.entry.collection]
  const tree: TreeScope | null =
    inTrash === null || maxDepth === undefined
      ? null
      : { collection: inTrash.entry.collection, locale: inTrash.entry.locale, maxDepth }
  const done = await guarded(
    db.batch([
      db
        .update(entries)
        .set({
          deletedAt: null,
          position: sql`case when "entries"."position" is null then null else (select coalesce(max("s"."position") + 1, 0) from "entries" as "s" where "s"."site_id" = ${site} and "s"."collection" = "entries"."collection" and "s"."locale" = "entries"."locale" and "s"."parent_id" is "entries"."parent_id" and "s"."deleted_at" is null and "s"."id" <> "entries"."id") end`,
          version: sql`${entries.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(entries.id, entryId),
            eq(entries.siteId, site),
            isNotNull(entries.deletedAt),
            sql`("entries"."parent_id" is null or exists (select 1 from "entries" as "parent" where "parent"."id" = "entries"."parent_id" and "parent"."site_id" = ${site} and "parent"."deleted_at" is null))`,
          ),
        )
        .returning({ id: entries.id }),
      ...treeGuards(db, site, [tree]),
    ]),
  )
  const updated = 'guardFailed' in done ? [] : done.done[0]
  if (updated.length > 0) {
    const view = await findEntryById(db, site, entryId, 'head')
    if (view === null) throw new Error(`Entry ${entryId} is not there after its restoring`)
    return { outcome: 'restored', view }
  }
  const view = await findEntryById(db, site, entryId, 'head')
  if (view !== null) return { outcome: 'not_trashed', view }
  const trashed = await findTrashed(db, site, entryId)
  return trashed === null ? { outcome: 'not_found' } : { outcome: 'parent_in_trash', view: trashed }
}

async function findTrashed(db: Db, site: string, entryId: string): Promise<EntryView | null> {
  const [row] = await db
    .select({ entry: entryFields, headRev: entries.headRev })
    .from(entries)
    .where(and(eq(entries.id, entryId), eq(entries.siteId, site), isNotNull(entries.deletedAt)))
    .limit(1)
  if (row === undefined) return null
  const revision = await findRevision(db, site, row.headRev)
  if (revision === null) throw new Error(`The head revision of entry ${entryId} is not there`)
  return { entry: toEntry(row.entry), revision }
}

export function dropScheduleAtVersion(db: Db, site: string, entryId: string, version: number) {
  return db
    .delete(schedules)
    .where(
      and(
        eq(schedules.siteId, site),
        eq(schedules.entryId, entryId),
        sql`exists (select 1 from ${entries} where ${and(eq(entries.id, entryId), eq(entries.siteId, site), eq(entries.version, version))})`,
      ),
    )
}

export function insertEventWhere(
  db: Db,
  site: string,
  entryId: string,
  event: OutboxEvent | null,
  kind: 'entry.published' | 'entry.unpublished',
  now: string,
  conditions: SQL[],
) {
  const row = {
    id: event?.id ?? 'evt_none',
    siteId: site,
    kind,
    entryId,
    payload: event?.payload ?? '{}',
    sentAt: null,
    abandonedAt: null,
    createdAt: now,
    updatedAt: now,
    generation: 0,
    state: 'pending',
  }
  return db
    .insert(outbox)
    .select(
      sql`select ${valuesOf(outbox, row)} from ${entries} where ${and(eq(entries.id, entryId), eq(entries.siteId, site), sql`${event === null ? 0 : 1} = 1`, ...conditions)}`,
    )
}

function descendantsChanged(site: string, entry: EntryRef, slugPath: string, expected: string) {
  return sql`(select coalesce(group_concat("x", ','), '') from (select "d"."id" || ':' || "d"."status" || ':' || coalesce("d"."published_rev", '') || ':' || coalesce("d"."deleted_at", '') as "x" from "entries" as "d" where "d"."site_id" = ${site} and "d"."collection" = ${entry.collection} and "d"."locale" = ${entry.locale} and "d"."slug_path" >= ${`${slugPath}/`} and "d"."slug_path" < ${`${slugPath}0`} order by "x")) <> ${expected}`
}

export function moveStatements(
  db: Db,
  site: string,
  entry: {
    readonly collection: string
    readonly locale: string
    readonly slug: string
    readonly slugPath: string
  },
  write: MoveWrite,
  now: string,
): BatchItem<'sqlite'>[] {
  const renamed = write.slug !== entry.slug
  const atVersion = and(
    eq(entries.id, write.entryId),
    eq(entries.siteId, site),
    eq(entries.version, write.expectedVersion),
    isNull(entries.deletedAt),
  )
  const sameRef = [
    eq(entries.siteId, site),
    eq(entries.collection, entry.collection),
    eq(entries.locale, entry.locale),
  ]
  const sameRedirects = [
    eq(redirects.siteId, site),
    eq(redirects.collection, entry.collection),
    eq(redirects.locale, entry.locale),
  ]
  const livePaths = write.livePaths
  return [
    guardOf(db, site, sql`not exists (select 1 from ${entries} where ${atVersion})`),
    guardOf(db, site, descendantsChanged(site, entry, entry.slugPath, write.descendants)),
    ...(write.parent === null ? [] : [parentMoved(db, site, write.parent)]),
    ...(renamed
      ? [db.delete(redirects).where(and(...sameRedirects, eq(redirects.fromSlug, write.slug)))]
      : []),
    ...(livePaths.length === 0
      ? []
      : [db.delete(redirects).where(and(...sameRedirects, oneOf(redirects.fromPath, livePaths)))]),
    ...write.redirects.map((redirect) =>
      db
        .insert(redirects)
        .values({
          id: newId('rdr'),
          siteId: site,
          collection: entry.collection,
          locale: entry.locale,
          fromSlug: redirect.fromSlug,
          fromPath: redirect.fromPath,
          entryId: redirect.entryId,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [redirects.siteId, redirects.collection, redirects.locale, redirects.fromPath],
          set: { entryId: redirect.entryId, fromSlug: redirect.fromSlug, updatedAt: now },
        }),
    ),
    ...write.events.map(({ entryId, event }) =>
      insertEventWhere(db, site, entryId, event, 'entry.published', now, [
        eq(entries.status, 'published'),
      ]),
    ),
    ...(write.subtree === null
      ? []
      : [
          db
            .update(entries)
            .set({
              slugPath: sql`${write.subtree.to} || substr(${entries.slugPath}, ${write.subtree.from.length + 1})`,
              updatedAt: now,
            })
            .where(and(...sameRef, descendantRange(write.subtree.from))),
        ]),
    ...chunk(write.positions, rowsPerStatement(4, 3)).map((some) =>
      db
        .update(entries)
        .set({
          position: sql`case ${entries.id} ${sql.join(
            some.map(({ id, position }) => sql`when ${id} then ${position}`),
            sql` `,
          )} else ${entries.position} end`,
        })
        .where(
          and(
            ...sameRef,
            oneOf(
              entries.id,
              some.map(({ id }) => id),
            ),
          ),
        ),
    ),
    db
      .update(entries)
      .set({
        slug: write.slug,
        parentId: write.parent?.id ?? null,
        slugPath: write.slugPath,
        position: write.position,
        version: sql`${entries.version} + 1`,
        updatedAt: now,
      })
      .where(atVersion),
  ]
}

export async function moveEntry(
  db: Db,
  clock: Clock,
  site: string,
  write: MoveWrite,
): Promise<
  | { readonly outcome: 'moved'; readonly view: EntryView }
  | WriteRefusal
  | { readonly outcome: 'tree_changed' | 'definition_changed' }
> {
  const now = clock.now().toISOString()
  const before = await findEntryById(db, site, write.entryId, 'head')
  if (before === null) return { outcome: 'not_found' }
  const { entry } = before
  if (entry.version !== write.expectedVersion) {
    return { outcome: 'conflict', currentVersion: entry.version, headRevision: entry.headRevision }
  }
  const renamed = write.slug !== entry.slug
  const holderOfSlug = async (): Promise<Taken | null> => {
    const [holder] = await db
      .select({ id: entries.id })
      .from(entries)
      .where(
        and(
          eq(entries.siteId, site),
          eq(entries.collection, entry.collection),
          eq(entries.locale, entry.locale),
          eq(entries.slug, write.slug),
          ne(entries.id, write.entryId),
        ),
      )
    return holder === undefined ? null : { outcome: 'taken', field: 'slug', by: holder.id }
  }
  if (renamed) {
    const taken = await holderOfSlug()
    if (taken !== null) return taken
  }
  const statements: BatchItem<'sqlite'>[] = [
    ...moveStatements(db, site, entry, write, now),
    ...treeGuards(db, site, [write.tree]),
    ...(write.naming === undefined
      ? []
      : [
          guardOf(db, site, referenced(db, site, write.naming)),
          ...basisGuards(db, site, [write.naming.basis]),
        ]),
  ]
  const [first, ...rest] = statements
  if (first === undefined) throw new Error('A move has no statements')
  const done = await guarded(attempt(db.batch([first, ...rest]), holderOfSlug))
  if ('guardFailed' in done) {
    if (await definitionMoved(db, site, [write.naming?.basis])) {
      return { outcome: 'definition_changed' }
    }
    const why = await whyNothingChanged(db, site, write.entryId)
    if (why.outcome === 'not_found' || why.currentVersion !== write.expectedVersion) return why
    return { outcome: 'tree_changed' }
  }
  if ('taken' in done.done) return done.done.taken
  const view = await findEntryById(db, site, write.entryId, 'head')
  if (view === null) return { outcome: 'not_found' }
  return { outcome: 'moved', view }
}
