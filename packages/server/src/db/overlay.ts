import { newId } from '@hollware/core'
import type { EntryRef } from '@hollware/core'
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type {
  BlockMigrationItem,
  ChangesetEntryView,
  Clock,
  ContentStore,
  EntryView,
  NewEntry,
  NewRevision,
  NotOpen,
  PortItem,
  RebaseItem,
  WriteRefusal,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { isGuardFailure, isUniqueViolation } from './errors.ts'
import { seenIn } from './reads.ts'
import { entryFields, revisionFields, tagsOf, toEntry, toRevision } from './rows.ts'
import { changesetItems, changesets, entries, revisions } from './site-schema.ts'
import { tooLarge } from './size.ts'
import {
  distinctTags,
  insertBlocks,
  insertSections,
  insertTags,
  revisionRow,
  valuesOf,
} from './statements.ts'
import { guardOf } from './writes.ts'

const viewSlug = sql<string>`coalesce(${changesetItems.slug}, ${entries.slug})`
const viewParent = sql<
  string | null
>`case when ${changesetItems.slugPath} is null then ${entries.parentId} else ${changesetItems.parentId} end`

function overlayQuery(
  db: Db,
  site: string,
  changeset: string,
  conditions: readonly (SQL | undefined)[],
  order: readonly SQL[] = [sql`${entries.changesetId} is null`],
) {
  return db
    .select({
      entry: {
        ...entryFields,
        translationGroup: revisions.translationGroup,
      },
      revision: revisionFields,
      tags: tagsOf(revisions),
      item: changesetItems.id,
      itemVersion: changesetItems.version,
      itemRevision: changesetItems.revisionId,
      itemBase: changesetItems.baseRevisionId,
      itemBasePlace: changesetItems.baseSlugPath,
      itemSlug: changesetItems.slug,
      itemSlugPath: changesetItems.slugPath,
      itemParent: changesetItems.parentId,
      unpublish: changesetItems.unpublish,
      portBase: changesetItems.portBaseRevisionId,
      portRevision: changesetItems.portRevisionId,
      blockMigration: changesetItems.blockMigration,
      born: entries.changesetId,
      ownGroup: entries.translationGroup,
      changedAt: changesetItems.updatedAt,
    })
    .from(entries)
    .leftJoin(
      changesetItems,
      and(
        eq(changesetItems.siteId, entries.siteId),
        eq(changesetItems.changesetId, changeset),
        eq(changesetItems.entryId, entries.id),
      ),
    )
    .innerJoin(
      revisions,
      and(
        eq(revisions.siteId, entries.siteId),
        eq(revisions.id, sql`coalesce(${changesetItems.revisionId}, ${entries.headRev})`),
      ),
    )
    .where(
      and(eq(entries.siteId, site), isNull(entries.deletedAt), seenIn(changeset), ...conditions),
    )
    .orderBy(...order)
}

type OverlayRow = Awaited<ReturnType<typeof overlayQuery>>[number]

function parentSlugOf(slugPath: string): string | null {
  const parts = slugPath.split('/')
  return parts.length > 1 ? (parts.at(-2) ?? null) : null
}

function overlayView(row: OverlayRow): ChangesetEntryView {
  const entry = toEntry(row.entry)
  const moved =
    row.itemSlug === null || row.itemSlugPath === null
      ? null
      : { slug: row.itemSlug, slugPath: row.itemSlugPath, parentId: row.itemParent }
  return {
    entry: {
      ...entry,
      version: row.itemVersion ?? entry.version,
      headRevision: row.itemRevision ?? entry.headRevision,
      ...(moved === null
        ? {}
        : {
            ...moved,
            parent: parentSlugOf(moved.slugPath),
            position: moved.parentId === entry.parentId ? entry.position : null,
          }),
      ...(row.unpublish === true
        ? { status: 'draft' as const, publishedRevision: null, scheduledAt: null }
        : {}),
      ...(row.unpublish === true && row.born !== null ? { translationGroup: row.ownGroup } : {}),
    },
    revision: toRevision(row.revision, row.tags),
    born: row.born !== null,
    changed: row.item !== null,
    revised: row.itemRevision !== null,
    unpublish: row.unpublish === true,
    changedAt: row.changedAt,
    movedFrom: moved === null ? null : { slug: entry.slug, slugPath: entry.slugPath },
    baseRevision: row.itemBase,
    basePlace: row.itemBasePlace,
    port: row.portRevision === null ? null : { base: row.portBase, revision: row.portRevision },
    blockMigration: row.blockMigration,
  }
}

export async function findEntryIn(
  db: Db,
  site: string,
  changeset: string,
  ref: EntryRef,
): Promise<ChangesetEntryView | null> {
  const [row] = await overlayQuery(db, site, changeset, [
    eq(entries.collection, ref.collection),
    eq(entries.locale, ref.locale),
    eq(viewSlug, ref.slug),
  ]).limit(1)
  return row === undefined ? null : overlayView(row)
}

export async function findEntryByIdIn(
  db: Db,
  site: string,
  changeset: string,
  id: string,
): Promise<ChangesetEntryView | null> {
  const [row] = await overlayQuery(db, site, changeset, [eq(entries.id, id)]).limit(1)
  return row === undefined ? null : overlayView(row)
}

export async function itemsOf(
  db: Db,
  site: string,
  changeset: string,
): Promise<readonly ChangesetEntryView[]> {
  const rows = await overlayQuery(
    db,
    site,
    changeset,
    [sql`${changesetItems.id} is not null`],
    [desc(changesetItems.updatedAt), desc(entries.id)],
  )
  return rows.map(overlayView)
}

function openChangeset(site: string, changeset: string): SQL {
  return sql`exists (select 1 from ${changesets} where ${and(
    eq(changesets.id, changeset),
    eq(changesets.siteId, site),
    eq(changesets.status, 'open'),
  )})`
}

function itemRow(input: {
  readonly site: string
  readonly changeset: string
  readonly entryId: string
  readonly revisionId: string | null
  readonly version: number | SQL
  readonly now: string
  readonly move?: {
    readonly slug: string
    readonly slugPath: string
    readonly parentId: string | null
  }
  readonly unpublish?: boolean
}) {
  return {
    id: newId('csi'),
    siteId: input.site,
    changesetId: input.changeset,
    entryId: input.entryId,
    revisionId: input.revisionId,
    baseRevisionId: sql`(select ${entries.publishedRev} from ${entries} where ${and(
      eq(entries.id, input.entryId),
      eq(entries.siteId, input.site),
    )})`,
    baseSlugPath: sql`(select ${entries.slugPath} from ${entries} where ${and(
      eq(entries.id, input.entryId),
      eq(entries.siteId, input.site),
    )})`,
    version: input.version,
    slug: input.move?.slug ?? null,
    slugPath: input.move?.slugPath ?? null,
    parentId: input.move?.parentId ?? null,
    unpublish: input.unpublish === true ? 1 : 0,
    createdAt: input.now,
    updatedAt: input.now,
    portBaseRevisionId: null,
    portRevisionId: null,
    blockMigration: null,
  }
}

const sameItem = [changesetItems.siteId, changesetItems.changesetId, changesetItems.entryId]

function itemOf(site: string, changeset: string, entryId: string) {
  return and(
    eq(changesetItems.siteId, site),
    eq(changesetItems.changesetId, changeset),
    eq(changesetItems.entryId, entryId),
  )
}

function visibleIn(site: string, changeset: string, entryId: string) {
  return and(
    eq(entries.id, entryId),
    eq(entries.siteId, site),
    isNull(entries.deletedAt),
    seenIn(changeset),
  )
}

function versionIn(site: string, changeset: string, entryId: string): SQL {
  return sql`coalesce((select ${changesetItems.version} from ${changesetItems} where ${itemOf(
    site,
    changeset,
    entryId,
  )}), ${entries.version})`
}

async function settle(
  db: Db,
  site: string,
  changeset: string,
  view: ChangesetEntryView | null,
): Promise<WriteRefusal | NotOpen> {
  const [state] = await db
    .select({ status: changesets.status })
    .from(changesets)
    .where(and(eq(changesets.id, changeset), eq(changesets.siteId, site)))
  if (state?.status !== 'open') return { outcome: 'not_open' }
  if (view === null) return { outcome: 'not_found' }
  return {
    outcome: 'conflict',
    currentVersion: view.entry.version,
    headRevision: view.entry.headRevision,
  }
}

function revisionExists(site: string, revisionId: string): SQL {
  return sql`exists (select 1 from ${revisions} where ${and(
    eq(revisions.id, revisionId),
    eq(revisions.siteId, site),
  )})`
}

export async function createEntryIn(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  entry: NewEntry,
): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal | NotOpen> {
  const now = clock.now().toISOString()
  const entryId = newId('ent')
  const revisionId = newId('rev')
  const row = {
    ...revisionRow({
      id: revisionId,
      site,
      entryId,
      now,
      revision: entry.revision,
      translationGroup: entry.translationGroup,
    }),
    changesetId: changeset,
  }
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const sameSlug = [
    eq(entries.siteId, site),
    eq(entries.collection, entry.collection),
    eq(entries.locale, entry.locale),
    eq(entries.slug, entry.slug),
  ]
  const held = await findEntryIn(db, site, changeset, entry)
  if (held !== null) return { outcome: 'taken', field: 'slug', by: held.entry.id }
  const born = {
    id: entryId,
    siteId: site,
    collection: entry.collection,
    locale: entry.locale,
    slug: entry.slug,
    parentId: null,
    position: null,
    slugPath: entry.slug,
    translationGroup: entry.translationGroup,
    status: 'draft',
    version: 1,
    headRev: revisionId,
    publishedRev: null,
    publishedAt: null,
    publishedSortKey: null,
    publishedTranslationGroup: null,
    scheduledAt: null,
    deletedAt: null,
    changesetId: changeset,
    createdAt: now,
    updatedAt: now,
    pageKey: entryId,
  }
  try {
    await db.batch([
      db
        .insert(entries)
        .select(sql`select ${valuesOf(entries, born)} where ${openChangeset(site, changeset)}`),
      db
        .insert(revisions)
        .select(
          sql`select ${valuesOf(revisions, row)} where exists (select 1 from ${entries} where ${and(
            eq(entries.id, entryId),
            eq(entries.siteId, site),
          )})`,
        ),
      ...insertTags(db, { site, revisionId, tags: distinctTags(entry.revision.tags), now }),
      ...insertSections(db, { site, revisionId, sections: entry.revision.sections, now }),
      ...insertBlocks(db, { site, revisionId, blocks: entry.revision.blocks, now }),
      db
        .insert(changesetItems)
        .select(
          sql`select ${valuesOf(
            changesetItems,
            itemRow({ site, changeset, entryId, revisionId, version: 1, now }),
          )} where ${revisionExists(site, revisionId)}`,
        ),
    ])
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const [holder] = await db
      .select({ id: entries.id })
      .from(entries)
      .where(and(...sameSlug, eq(entries.changesetId, changeset)))
      .limit(1)
    if (holder === undefined) throw error
    return { outcome: 'taken', field: 'slug', by: holder.id }
  }
  const view = await findEntryByIdIn(db, site, changeset, entryId)
  return view === null ? { outcome: 'not_open' } : { outcome: 'saved', view }
}

export async function reviseIn(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  write: {
    readonly entryId: string
    readonly expectedVersion: number
    readonly translationGroup: string | null
    readonly revision: NewRevision
  },
): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal | NotOpen> {
  const now = clock.now().toISOString()
  const revisionId = newId('rev')
  const row = {
    ...revisionRow({
      id: revisionId,
      site,
      entryId: write.entryId,
      now,
      revision: write.revision,
      translationGroup: write.translationGroup,
    }),
    changesetId: changeset,
  }
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const visible = visibleIn(site, changeset, write.entryId)
  const atVersion = sql`${versionIn(site, changeset, write.entryId)} = ${write.expectedVersion}`
  await db.batch([
    db
      .insert(revisions)
      .select(
        sql`select ${valuesOf(revisions, row)} from ${entries} where ${and(
          visible,
          atVersion,
        )} and ${openChangeset(site, changeset)}`,
      ),
    ...insertTags(db, { site, revisionId, tags: distinctTags(write.revision.tags), now }),
    ...insertSections(db, { site, revisionId, sections: write.revision.sections, now }),
    ...insertBlocks(db, { site, revisionId, blocks: write.revision.blocks, now }),
    db
      .insert(changesetItems)
      .select(
        sql`select ${valuesOf(
          changesetItems,
          itemRow({
            site,
            changeset,
            entryId: write.entryId,
            revisionId,
            version: write.expectedVersion + 1,
            now,
          }),
        )} where ${revisionExists(site, revisionId)}`,
      )
      .onConflictDoUpdate({
        target: sameItem,
        set: {
          revisionId: sql`excluded.revision_id`,
          version: sql`excluded.version`,
          updatedAt: sql`excluded.updated_at`,
        },
      }),
  ])
  const view = await findEntryByIdIn(db, site, changeset, write.entryId)
  if (view !== null && view.revision.id === revisionId) return { outcome: 'saved', view }
  return settle(db, site, changeset, view)
}

export async function moveIn(
  db: Db,
  clock: Clock,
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
> {
  const now = clock.now().toISOString()
  const version = write.expectedVersion + 1
  const move = { slug: write.slug, slugPath: write.slugPath, parentId: write.parentId }
  const written = await db
    .insert(changesetItems)
    .select(
      sql`select ${valuesOf(
        changesetItems,
        itemRow({ site, changeset, entryId: write.entryId, revisionId: null, version, now, move }),
      )} from ${entries} where ${and(
        visibleIn(site, changeset, write.entryId),
        sql`${versionIn(site, changeset, write.entryId)} = ${write.expectedVersion}`,
      )} and ${openChangeset(site, changeset)}`,
    )
    .onConflictDoUpdate({
      target: sameItem,
      set: {
        slug: sql`excluded.slug`,
        slugPath: sql`excluded.slug_path`,
        parentId: sql`excluded.parent_id`,
        version: sql`excluded.version`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .returning({ id: changesetItems.id })
  const view = await findEntryByIdIn(db, site, changeset, write.entryId)
  if (view !== null && written.length > 0) return { outcome: 'moved', view }
  return settle(db, site, changeset, view)
}

export async function unpublishIn(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  entryId: string,
): Promise<
  { readonly outcome: 'unpublished'; readonly view: ChangesetEntryView } | WriteRefusal | NotOpen
> {
  const now = clock.now().toISOString()
  const version = sql`${versionIn(site, changeset, entryId)} + 1`
  const written = await db
    .insert(changesetItems)
    .select(
      sql`select ${valuesOf(
        changesetItems,
        itemRow({ site, changeset, entryId, revisionId: null, version, now, unpublish: true }),
      )} from ${entries} where ${visibleIn(site, changeset, entryId)} and ${openChangeset(
        site,
        changeset,
      )}`,
    )
    .onConflictDoUpdate({
      target: sameItem,
      set: {
        unpublish: true,
        version: sql`excluded.version`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .returning({ id: changesetItems.id })
  const view = await findEntryByIdIn(db, site, changeset, entryId)
  if (view !== null && written.length > 0) return { outcome: 'unpublished', view }
  return settle(db, site, changeset, null)
}

export async function childrenIn(
  db: Db,
  site: string,
  changeset: string,
  parentId: string,
): Promise<readonly ChangesetEntryView[]> {
  const rows = await overlayQuery(
    db,
    site,
    changeset,
    [eq(viewParent, parentId)],
    [sql`${entries.position} is null`, sql`${entries.position}`, viewSlug],
  )
  return rows.map(overlayView)
}

function rebaseStatements(
  db: Db,
  site: string,
  changeset: string,
  item: RebaseItem,
  revisionId: string,
  now: string,
): BatchItem<'sqlite'>[] {
  const atItem = itemOf(site, changeset, item.entryId)
  const guard = guardOf(
    db,
    site,
    sql`not exists (select 1 from ${entries} where ${and(
      eq(entries.id, item.entryId),
      eq(entries.siteId, site),
      sql`${entries.publishedRev} is ${item.base}`,
      eq(entries.slugPath, item.basePlace),
    )})`,
  )
  const bumped = sql`${changesetItems.version} + 1`
  const based = {
    baseRevisionId: item.base,
    baseSlugPath: item.basePlace,
    updatedAt: now,
    ...(item.dropMove ? { slug: null, slugPath: null, parentId: null, version: bumped } : {}),
  }
  if (item.revision === null) {
    return [guard, db.update(changesetItems).set(based).where(atItem)]
  }
  const row = {
    ...revisionRow({
      id: revisionId,
      site,
      entryId: item.entryId,
      now,
      revision: item.revision,
      translationGroup: item.translationGroup,
    }),
    changesetId: changeset,
  }
  return [
    guard,
    db.insert(revisions).values(row),
    ...insertTags(db, { site, revisionId, tags: distinctTags(item.revision.tags), now }),
    ...insertSections(db, { site, revisionId, sections: item.revision.sections, now }),
    ...insertBlocks(db, { site, revisionId, blocks: item.revision.blocks, now }),
    db
      .update(changesetItems)
      .set({ ...based, revisionId, version: bumped })
      .where(atItem),
  ]
}

export async function rebaseIn(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  write: Parameters<ContentStore['rebaseIn']>[2],
): ReturnType<ContentStore['rebaseIn']> {
  const now = clock.now().toISOString()
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(
      db,
      site,
      sql`not exists (select 1 from ${changesets} where ${and(
        eq(changesets.id, changeset),
        eq(changesets.siteId, site),
        eq(changesets.status, 'open'),
        eq(changesets.generation, write.generation),
      )})`,
    ),
  ]
  for (const item of write.items) {
    const revisionId = newId('rev')
    if (item.revision !== null) {
      const refusal = tooLarge(
        revisionRow({
          id: revisionId,
          site,
          entryId: item.entryId,
          now,
          revision: item.revision,
          translationGroup: item.translationGroup,
        }),
      )
      if (refusal !== null) return { ...refusal, entryId: item.entryId }
    }
    statements.push(...rebaseStatements(db, site, changeset, item, revisionId, now))
  }
  const [first, ...rest] = statements
  if (first === undefined) throw new Error('A rebase has no statements')
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    if (!isGuardFailure(error)) throw error
    const [state] = await db
      .select({ status: changesets.status })
      .from(changesets)
      .where(and(eq(changesets.id, changeset), eq(changesets.siteId, site)))
    return { outcome: state?.status === 'open' ? 'conflict' : 'not_open' }
  }
  return { outcome: 'rebased' }
}

function portStatements(
  db: Db,
  site: string,
  changeset: string,
  item: PortItem,
  revisionId: string,
  now: string,
): BatchItem<'sqlite'>[] {
  const port = {
    portBaseRevisionId: item.port?.base ?? null,
    portRevisionId: item.port?.revision ?? null,
  }
  const version = sql`${versionIn(site, changeset, item.entryId)} + 1`
  const upsert = (revision: string | null) =>
    db
      .insert(changesetItems)
      .select(
        sql`select ${valuesOf(changesetItems, {
          ...itemRow({
            site,
            changeset,
            entryId: item.entryId,
            revisionId: revision,
            version,
            now,
          }),
          ...port,
        })} from ${entries} where ${visibleIn(site, changeset, item.entryId)}`,
      )
      .onConflictDoUpdate({
        target: sameItem,
        set: {
          ...(revision === null ? {} : { revisionId: sql`excluded.revision_id` }),
          version: sql`excluded.version`,
          portBaseRevisionId: sql`excluded.port_base_revision_id`,
          portRevisionId: sql`excluded.port_revision_id`,
          updatedAt: sql`excluded.updated_at`,
        },
      })
  const guard = guardOf(
    db,
    site,
    sql`not exists (select 1 from ${entries} where ${and(
      visibleIn(site, changeset, item.entryId),
      sql`${versionIn(site, changeset, item.entryId)} = ${item.expectedVersion}`,
    )})`,
  )
  if (item.revision === null) return [guard, upsert(null)]
  const row = {
    ...revisionRow({
      id: revisionId,
      site,
      entryId: item.entryId,
      now,
      revision: item.revision,
      translationGroup: item.translationGroup,
    }),
    changesetId: changeset,
  }
  return [
    guard,
    db.insert(revisions).values(row),
    ...insertTags(db, { site, revisionId, tags: distinctTags(item.revision.tags), now }),
    ...insertSections(db, { site, revisionId, sections: item.revision.sections, now }),
    ...insertBlocks(db, { site, revisionId, blocks: item.revision.blocks, now }),
    upsert(revisionId),
  ]
}

export async function portIn(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  write: Parameters<ContentStore['portIn']>[2],
): ReturnType<ContentStore['portIn']> {
  const now = clock.now().toISOString()
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(
      db,
      site,
      sql`not exists (select 1 from ${changesets} where ${and(
        eq(changesets.id, changeset),
        eq(changesets.siteId, site),
        eq(changesets.status, 'open'),
        eq(changesets.generation, write.generation),
      )})`,
    ),
  ]
  for (const item of write.items) {
    const revisionId = newId('rev')
    if (item.revision !== null) {
      const refusal = tooLarge(
        revisionRow({
          id: revisionId,
          site,
          entryId: item.entryId,
          now,
          revision: item.revision,
          translationGroup: item.translationGroup,
        }),
      )
      if (refusal !== null) return { ...refusal, entryId: item.entryId }
    }
    statements.push(...portStatements(db, site, changeset, item, revisionId, now))
  }
  const [first, ...rest] = statements
  if (first === undefined) throw new Error('A port has no statements')
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    if (!isGuardFailure(error)) throw error
    const [state] = await db
      .select({ status: changesets.status })
      .from(changesets)
      .where(and(eq(changesets.id, changeset), eq(changesets.siteId, site)))
    return { outcome: state?.status === 'open' ? 'conflict' : 'not_open' }
  }
  return { outcome: 'ported' }
}

function migrationStatements(
  db: Db,
  site: string,
  changeset: string,
  block: string,
  item: BlockMigrationItem,
  revisionId: string,
  now: string,
): BatchItem<'sqlite'>[] {
  const elsewhere = sql`exists (select 1 from ${changesetItems} join ${changesets} on ${and(
    eq(changesets.id, changesetItems.changesetId),
    eq(changesets.siteId, changesetItems.siteId),
  )} where ${and(
    eq(changesetItems.siteId, site),
    eq(changesetItems.entryId, item.entryId),
    eq(changesets.status, 'open'),
  )})`
  const guard = guardOf(
    db,
    site,
    sql`not exists (select 1 from ${entries} where ${and(
      eq(entries.id, item.entryId),
      eq(entries.siteId, site),
      isNull(entries.deletedAt),
      isNull(entries.changesetId),
      eq(entries.publishedRev, item.published),
      eq(entries.headRev, item.published),
    )} and not ${elsewhere})`,
  )
  const row = {
    ...revisionRow({
      id: revisionId,
      site,
      entryId: item.entryId,
      now,
      revision: item.revision,
      translationGroup: item.translationGroup,
    }),
    changesetId: changeset,
  }
  return [
    guard,
    db.insert(revisions).values(row),
    ...insertTags(db, { site, revisionId, tags: distinctTags(item.revision.tags), now }),
    ...insertSections(db, { site, revisionId, sections: item.revision.sections, now }),
    ...insertBlocks(db, { site, revisionId, blocks: item.revision.blocks, now }),
    db.insert(changesetItems).select(
      sql`select ${valuesOf(changesetItems, {
        ...itemRow({
          site,
          changeset,
          entryId: item.entryId,
          revisionId,
          version: sql`${entries.version} + 1`,
          now,
        }),
        blockMigration: block,
      })} from ${entries} where ${and(eq(entries.id, item.entryId), eq(entries.siteId, site))}`,
    ),
  ]
}

export async function migrateBlocksIn(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  write: Parameters<ContentStore['migrateBlocksIn']>[2],
): ReturnType<ContentStore['migrateBlocksIn']> {
  const now = clock.now().toISOString()
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(
      db,
      site,
      sql`not exists (select 1 from ${changesets} where ${and(
        eq(changesets.id, changeset),
        eq(changesets.siteId, site),
        eq(changesets.status, 'open'),
        eq(changesets.generation, write.generation),
      )})`,
    ),
  ]
  for (const item of write.items) {
    const revisionId = newId('rev')
    const refusal = tooLarge(
      revisionRow({
        id: revisionId,
        site,
        entryId: item.entryId,
        now,
        revision: item.revision,
        translationGroup: item.translationGroup,
      }),
    )
    if (refusal !== null) return { ...refusal, entryId: item.entryId }
    statements.push(...migrationStatements(db, site, changeset, write.block, item, revisionId, now))
  }
  const [first, ...rest] = statements
  if (first === undefined) throw new Error('A migration has no statements')
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    if (!isGuardFailure(error)) throw error
    const [state] = await db
      .select({ status: changesets.status })
      .from(changesets)
      .where(and(eq(changesets.id, changeset), eq(changesets.siteId, site)))
    return { outcome: state?.status === 'open' ? 'conflict' : 'not_open' }
  }
  return { outcome: 'migrated' }
}
