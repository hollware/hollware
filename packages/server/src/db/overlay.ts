import { newId } from '@hollware/core'
import type { EntryRef } from '@hollware/core'
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm'
import type {
  ChangesetEntryView,
  Clock,
  EntryView,
  NewEntry,
  NewRevision,
  NotOpen,
  WriteRefusal,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { isUniqueViolation } from './errors.ts'
import { seenIn } from './reads.ts'
import { entryFields, revisionFields, tagsOf, toEntry, toRevision } from './rows.ts'
import { changesetItems, changesets, entries, revisions } from './schema.ts'
import { tooLarge } from './size.ts'
import { distinctTags, insertTags, revisionRow, valuesOf } from './statements.ts'

function overlayQuery(
  db: Db,
  site: string,
  changeset: string,
  conditions: readonly SQL[],
  order: readonly SQL[] = [sql`${entries.changesetId} is null`],
) {
  return db
    .select({
      entry: entryFields,
      revision: revisionFields,
      tags: tagsOf(revisions),
      itemVersion: changesetItems.version,
      itemRevision: changesetItems.revisionId,
      born: entries.changesetId,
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

function overlayView(row: OverlayRow): ChangesetEntryView {
  const entry = toEntry(row.entry)
  return {
    entry: {
      ...entry,
      version: row.itemVersion ?? entry.version,
      headRevision: row.itemRevision ?? entry.headRevision,
    },
    revision: toRevision(row.revision, row.tags),
    born: row.born !== null,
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
    eq(entries.slug, ref.slug),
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
    [desc(changesetItems.updatedAt), desc(changesetItems.id)],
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
  readonly revisionId: string
  readonly version: number
  readonly now: string
}) {
  return {
    id: newId('csi'),
    siteId: input.site,
    changesetId: input.changeset,
    entryId: input.entryId,
    revisionId: input.revisionId,
    version: input.version,
    createdAt: input.now,
    updatedAt: input.now,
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
    ...revisionRow({ id: revisionId, site, entryId, now, revision: entry.revision }),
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
  const [held] = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(...sameSlug, isNull(entries.changesetId)))
    .limit(1)
  if (held !== undefined) return { outcome: 'taken', field: 'slug', by: held.id }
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
    scheduledAt: null,
    deletedAt: null,
    changesetId: changeset,
    createdAt: now,
    updatedAt: now,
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
    readonly revision: NewRevision
  },
): Promise<{ readonly outcome: 'saved'; readonly view: EntryView } | WriteRefusal | NotOpen> {
  const now = clock.now().toISOString()
  const revisionId = newId('rev')
  const row = {
    ...revisionRow({ id: revisionId, site, entryId: write.entryId, now, revision: write.revision }),
    changesetId: changeset,
  }
  const refusal = tooLarge(row)
  if (refusal !== null) return refusal
  const item = and(
    eq(changesetItems.siteId, site),
    eq(changesetItems.changesetId, changeset),
    eq(changesetItems.entryId, write.entryId),
  )
  const visible = and(
    eq(entries.id, write.entryId),
    eq(entries.siteId, site),
    isNull(entries.deletedAt),
    seenIn(changeset),
  )
  const atVersion = sql`coalesce((select ${changesetItems.version} from ${changesetItems} where ${item}), ${entries.version}) = ${write.expectedVersion}`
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
        target: [changesetItems.siteId, changesetItems.changesetId, changesetItems.entryId],
        set: {
          revisionId: sql`excluded.revision_id`,
          version: sql`excluded.version`,
          updatedAt: sql`excluded.updated_at`,
        },
      }),
  ])
  const view = await findEntryByIdIn(db, site, changeset, write.entryId)
  if (view !== null && view.revision.id === revisionId) return { outcome: 'saved', view }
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
