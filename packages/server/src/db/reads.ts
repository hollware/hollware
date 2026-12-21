import { HollwareError } from '@hollware/core'
import type { EntryFacts, EntryLookup, EntryRef } from '@hollware/core'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import type {
  ContentStore,
  MoveWrite,
  RedirectPlaces,
  PublishedStamp,
  EntrySummaryView,
  EntryView,
  ListQuery,
  RelatedEntry,
  SearchHit,
  SearchQuery,
  StoredPublication,
  StoredRedirect,
  SiblingsRef,
  StoredRevision,
  TreeNode,
  View,
} from '../ports.ts'
import { chunk, rowsPerStatement } from './chunks.ts'
import { decodeCursor, encodeCursor, type CursorPosition } from './cursor.ts'
import type { Db } from './d1.ts'
import {
  entryFields,
  entryStatus,
  publicationFields,
  revisionFields,
  revisionSummaryFields,
  tagsOf,
  toEntry,
  toPublication,
  toRevision,
  toRevisionSummary,
} from './rows.ts'
import {
  changesetItems,
  entries,
  entryEmbeddings,
  publications,
  redirects,
  revisions,
  revisionTags,
  sites,
  unpublishes,
} from './site-schema.ts'
import { oneOf } from './lists.ts'

type Staging = NonNullable<Parameters<ContentStore['waitingTranslations']>[3]>

const publishedOnly = sql`${entries.status} = 'published'`

function changesetOf(view: View): string | null {
  if (typeof view === 'string') return null
  return 'entry' in view ? view.entry : view.changeset
}

function itemsOf(view: View) {
  if (typeof view === 'string' || !('entry' in view)) return changesetItems
  return sql`(select ${entries.id} as "id", ${entries.siteId} as "site_id", ${view.entry} as "changeset_id", ${entries.id} as "entry_id", ${entries.headRev} as "revision_id", null as "slug", null as "slug_path", null as "parent_id", 0 as "unpublish" from ${entries} where ${entries.id} = ${view.entry}) as ${changesetItems}`
}

const candidateRevision = sql<string>`coalesce(${changesetItems.revisionId}, ${entries.publishedRev}, ${entries.headRev})`

const candidateStatus = sql<string>`case when coalesce(${changesetItems.unpublish}, 0) then 'draft' when ${changesetItems.revisionId} is not null then 'published' else ${entries.status} end`

function columnsOf(view: View) {
  if (changesetOf(view) === null) {
    return {
      slug: sql<string>`${entries.slug}`,
      slugPath: sql<string>`${entries.slugPath}`,
      position: sql<number | null>`${entries.position}`,
    }
  }
  return {
    slug: sql<string>`coalesce(${changesetItems.slug}, ${entries.slug})`,
    slugPath: sql<string>`coalesce(${changesetItems.slugPath}, ${entries.slugPath})`,
    position: sql<
      number | null
    >`case when ${changesetItems.slugPath} is null or ${changesetItems.parentId} is ${entries.parentId} then ${entries.position} end`,
  }
}

const candidateGroup = sql<
  string | null
>`case when ${changesetItems.unpublish} then ${entries.translationGroup} when ${changesetItems.revisionId} is not null then ${revisions.translationGroup} when ${entries.publishedRev} is not null then ${entries.publishedTranslationGroup} else ${entries.translationGroup} end`

export function groupOf(view: View) {
  if (changesetOf(view) !== null) return candidateGroup
  return sql<
    string | null
  >`${view === 'published' ? entries.publishedTranslationGroup : entries.translationGroup}`
}

export const pageKey = sql<string>`coalesce(${entries.pageKey}, ${entries.id})`

export async function pagesOf(db: Db, site: string, ids: readonly string[], view: View) {
  const changeset = changesetOf(view)
  const query = db
    .select({
      id: entries.id,
      collection: entries.collection,
      locale: entries.locale,
      pageKey,
      group: groupOf(view),
    })
    .from(entries)
    .$dynamic()
  return (changeset === null ? query : query.leftJoin(itemsOf(view), itemJoin(changeset)))
    .leftJoin(revisions, revisionOf(view))
    .where(and(eq(entries.siteId, site), oneOf(entries.id, ids)))
}

function entryFieldsOf(view: View) {
  const columns = columnsOf(view)
  return {
    ...entryFields,
    slug: columns.slug,
    slugPath: columns.slugPath,
    position: columns.position,
    translationGroup: groupOf(view),
    status: changesetOf(view) === null ? sql<string>`${entries.status}` : sql<string>`'published'`,
  }
}

function revisionOf(view: View) {
  const revisionId =
    changesetOf(view) !== null
      ? candidateRevision
      : view === 'head'
        ? entries.headRev
        : entries.publishedRev
  return and(eq(revisions.id, revisionId), eq(revisions.siteId, entries.siteId))
}

function viewWhere(view: View, conditions: readonly (SQL | undefined)[], trashed = false) {
  const changeset = changesetOf(view)
  if (changeset !== null) {
    return and(...conditions, isNull(entries.deletedAt), sql`${candidateStatus} = 'published'`)
  }
  if (view === 'published') return and(...conditions, publishedOnly, isNull(entries.changesetId))
  return and(
    ...conditions,
    trashed ? isNotNull(entries.deletedAt) : isNull(entries.deletedAt),
    isNull(entries.changesetId),
  )
}

function sortKeyOf(view: View, sortField: string | null) {
  if (changesetOf(view) === null) return sql<string | null>`${entries.publishedSortKey}`
  const field = `$."${sortField}"`
  const own =
    sortField === null
      ? sql`null`
      : sql`case when json_type(${revisions.frontmatter}, ${field}) = 'text' then json_extract(${revisions.frontmatter}, ${field}) end`
  return sql<string>`coalesce(case when ${changesetItems.revisionId} is null then ${entries.publishedSortKey} else ${own} end, ${entries.publishedAt}, '~')`
}

function viewQuery(db: Db, view: View, conditions: readonly (SQL | undefined)[]) {
  const changeset = changesetOf(view)
  const query = db
    .select({ entry: entryFieldsOf(view), revision: revisionFields, tags: tagsOf(revisions) })
    .from(entries)
    .$dynamic()
  return (changeset === null ? query : query.leftJoin(itemsOf(view), itemJoin(changeset)))
    .innerJoin(revisions, revisionOf(view))
    .where(viewWhere(view, conditions))
}

type ViewRow = Awaited<ReturnType<typeof viewQuery>>[number]

function toEntryView(row: ViewRow): EntryView {
  return { entry: toEntry(row.entry), revision: toRevision(row.revision, row.tags) }
}

export function summaryQuery(
  db: Db,
  view: View,
  conditions: readonly (SQL | undefined)[],
  trashed = false,
  sortField: string | null = null,
  key?: SQL<string | number | null>,
) {
  const changeset = changesetOf(view)
  const query = db
    .select({
      entry: entryFieldsOf(view),
      revision: revisionSummaryFields,
      tags: tagsOf(revisions),
      sortKey: key ?? sortKeyOf(view, sortField),
    })
    .from(entries)
    .$dynamic()
  return (changeset === null ? query : query.leftJoin(itemsOf(view), itemJoin(changeset)))
    .innerJoin(revisions, revisionOf(view))
    .where(viewWhere(view, conditions, trashed))
}

export type SummaryRow = Awaited<ReturnType<typeof summaryQuery>>[number]

export function translationKeyOf(view: View): SQL<string> {
  return sql<string>`coalesce('g:' || ${groupOf(view)}, 'p:' || ${columnsOf(view).slugPath})`
}

export function translationKeysIn(db: Db, view: View, conditions: readonly (SQL | undefined)[]) {
  const changeset = changesetOf(view)
  const query = db
    .select({ key: translationKeyOf(view) })
    .from(entries)
    .$dynamic()
  return (changeset === null ? query : query.leftJoin(itemsOf(view), itemJoin(changeset)))
    .innerJoin(revisions, revisionOf(view))
    .where(viewWhere(view, conditions))
}

export function toEntrySummaryView(row: SummaryRow): EntrySummaryView {
  return { entry: toEntry(row.entry), revision: toRevisionSummary(row.revision, row.tags) }
}

export async function findEntry(
  db: Db,
  site: string,
  ref: EntryRef,
  view: View,
): Promise<EntryView | null> {
  const [row] = await viewQuery(db, view, [
    eq(entries.siteId, site),
    eq(entries.collection, ref.collection),
    eq(entries.locale, ref.locale),
    eq(columnsOf(view).slug, ref.slug),
  ]).limit(1)
  return row === undefined ? null : toEntryView(row)
}

export async function findEntryById(
  db: Db,
  site: string,
  id: string,
  view: View,
): Promise<EntryView | null> {
  const [row] = await viewQuery(db, view, [eq(entries.siteId, site), eq(entries.id, id)]).limit(1)
  return row === undefined ? null : toEntryView(row)
}

export async function findRevision(
  db: Db,
  site: string,
  revisionId: string,
): Promise<StoredRevision | null> {
  const [row] = await db
    .select({ revision: revisionFields, tags: tagsOf(revisions) })
    .from(revisions)
    .where(and(eq(revisions.id, revisionId), eq(revisions.siteId, site)))
    .limit(1)
  return row === undefined ? null : toRevision(row.revision, row.tags)
}

function hasTag(site: string, tag: string): SQL {
  return sql`exists (select 1 from ${revisionTags} where ${and(
    eq(revisionTags.revisionId, revisions.id),
    eq(revisionTags.siteId, site),
    eq(revisionTags.tag, tag),
  )})`
}

export interface ListOrder {
  readonly conditions: readonly SQL[]
  readonly key?: SQL<string | number | null>
  readonly id?: SQL<string>
  readonly ascending?: boolean
}

export function listEntriesQuery(
  db: Db,
  site: string,
  query: ListQuery,
  cursor: CursorPosition | null,
  order: ListOrder = { conditions: [] },
) {
  const sortField = query.sortField ?? null
  const sortKey =
    order.key ?? (query.view === 'head' ? entries.updatedAt : sortKeyOf(query.view, sortField))
  const by = order.ascending === true ? asc : desc
  const id = order.id ?? entries.id
  return summaryQuery(
    db,
    query.view,
    [
      eq(entries.siteId, site),
      eq(entries.collection, query.collection),
      query.locale === undefined ? undefined : eq(entries.locale, query.locale),
      query.locale !== undefined || query.locales === undefined
        ? undefined
        : oneOf(entries.locale, query.locales),
      query.view === 'head' && query.status !== undefined
        ? eq(entries.status, query.status)
        : undefined,
      query.tag === undefined ? undefined : hasTag(site, query.tag),
      query.changedSince === undefined
        ? undefined
        : query.view === 'head'
          ? gte(entries.updatedAt, query.changedSince)
          : sql`+${entries.updatedAt} >= ${query.changedSince}`,
      cursor === null
        ? undefined
        : sql`(${sortKey}, ${id}) ${sql.raw(order.ascending === true ? '>' : '<')} (${cursor.key}, ${cursor.id})`,
      ...order.conditions,
    ],
    query.trashed === true,
    sortField,
    order.key,
  )
    .orderBy(by(sortKey), by(id))
    .limit(query.limit + 1)
}

export function ftsQuery(text: string): string {
  const words = text.match(/[\p{L}\p{N}_]+/gu) ?? []
  return words.map((word) => `"${word}"`).join(' ')
}

const BM25 = sql.raw('bm25(entries_fts, 10.0, 4.0, 1.0)')

export async function searchEntries(
  db: Db,
  site: string,
  query: SearchQuery,
): Promise<readonly SearchHit[]> {
  const match = ftsQuery(query.text)
  if (match === '') return []
  const hits = await db.all<{ entry_id: string; snippet: string; rank: number }>(sql`
    select entry_id, snippet(entries_fts, 2, '[', ']', '…', 16) as snippet, ${BM25} as rank
    from entries_fts
    where entries_fts match ${match} and site_id = ${site}
      ${query.collections === undefined ? sql`` : sql`and ${oneOf(sql`collection`, query.collections)}`}
      ${query.locale === undefined ? sql`` : sql`and locale = ${query.locale}`}
      ${query.locales === undefined ? sql`` : sql`and ${oneOf(sql`locale`, query.locales)}`}
    order by rank
    limit ${query.limit}
  `)
  if (hits.length === 0) return []
  const rows = await summaryQuery(db, 'published', [
    eq(entries.siteId, site),
    oneOf(
      entries.id,
      hits.map((hit) => hit.entry_id),
    ),
  ])
  const byId = new Map(rows.map((row) => [row.entry.id, toEntrySummaryView(row)]))
  return hits.flatMap((hit) => {
    const entry = byId.get(hit.entry_id)
    return entry === undefined ? [] : [{ entry, snippet: hit.snippet, score: -hit.rank }]
  })
}

export async function findSummaries(
  db: Db,
  site: string,
  ids: readonly string[],
  view: View,
): Promise<readonly EntrySummaryView[]> {
  if (ids.length === 0) return []
  const rows = await summaryQuery(db, view, [eq(entries.siteId, site), oneOf(entries.id, ids)])
  const byId = new Map(rows.map((row) => [row.entry.id, toEntrySummaryView(row)]))
  return ids.flatMap((id) => {
    const entry = byId.get(id)
    return entry === undefined ? [] : [entry]
  })
}

export async function childrenOf(
  db: Db,
  site: string,
  ref: SiblingsRef,
  view: View,
): Promise<readonly EntrySummaryView[]> {
  const rows = await summaryQuery(db, view, [
    eq(entries.siteId, site),
    eq(entries.collection, ref.collection),
    eq(entries.locale, ref.locale),
    ref.parentId === null ? isNull(entries.parentId) : eq(entries.parentId, ref.parentId),
  ]).orderBy(entries.position, entries.id)
  return rows.map(toEntrySummaryView)
}

export function descendantRange(slugPath: string): SQL | undefined {
  return and(gte(entries.slugPath, `${slugPath}/`), sql`${entries.slugPath} < ${`${slugPath}0`}`)
}

export async function descendantsOf(
  db: Db,
  site: string,
  ref: { readonly collection: string; readonly locale: string; readonly slugPath: string },
): Promise<readonly TreeNode[]> {
  const rows = await db
    .select({ entry: entryFields })
    .from(entries)
    .where(
      and(
        eq(entries.siteId, site),
        eq(entries.collection, ref.collection),
        eq(entries.locale, ref.locale),
        descendantRange(ref.slugPath),
      ),
    )
    .orderBy(entries.slugPath)
  return rows.map((row) => toEntry(row.entry))
}

export async function summariesBySlug(
  db: Db,
  site: string,
  ref: { readonly collection: string; readonly locale: string },
  slugs: readonly string[],
  view: View,
): Promise<readonly EntrySummaryView[]> {
  if (slugs.length === 0) return []
  const rows = await summaryQuery(db, view, [
    eq(entries.siteId, site),
    eq(entries.collection, ref.collection),
    eq(entries.locale, ref.locale),
    oneOf(columnsOf(view).slug, slugs),
  ])
  const bySlug = new Map(rows.map((row) => [row.entry.slug, toEntrySummaryView(row)]))
  return slugs.flatMap((slug) => {
    const entry = bySlug.get(slug)
    return entry === undefined ? [] : [entry]
  })
}

export async function redirectOf(
  db: Db,
  site: string,
  ref: Parameters<ContentStore['redirectOf']>[1],
): ReturnType<ContentStore['redirectOf']> {
  const [row] = await db
    .select({
      entryId: redirects.entryId,
      fromPath: redirects.fromPath,
      fromSlug: redirects.fromSlug,
    })
    .from(redirects)
    .where(
      and(
        eq(redirects.siteId, site),
        eq(redirects.collection, ref.collection),
        eq(redirects.locale, ref.locale),
        ref.excluding?.length ? sql`not ${oneOf(redirects.fromPath, ref.excluding)}` : undefined,
        or(eq(redirects.fromPath, ref.slugPath), eq(redirects.fromSlug, ref.slug)),
      ),
    )
    .orderBy(
      desc(sql`${redirects.fromPath} = ${ref.slugPath}`),
      desc(redirects.updatedAt),
      desc(redirects.id),
    )
    .limit(1)
  return row === undefined ? null : { ...row, exact: row.fromPath === ref.slugPath }
}

export async function deepestDepth(db: Db, site: string, collection: string): Promise<number> {
  const [row] = await db
    .select({
      depth: sql<
        number | null
      >`max(length(${entries.slugPath}) - length(replace(${entries.slugPath}, '/', '')) + 1)`,
    })
    .from(entries)
    .where(and(eq(entries.siteId, site), eq(entries.collection, collection)))
  return row?.depth ?? 0
}

export async function relatedOf(
  db: Db,
  site: string,
  entryId: string,
): Promise<readonly RelatedEntry[]> {
  const [row] = await db
    .select({ related: entryEmbeddings.related })
    .from(entryEmbeddings)
    .where(and(eq(entryEmbeddings.siteId, site), eq(entryEmbeddings.entryId, entryId)))
    .limit(1)
  if (row === undefined) return []
  const parsed: unknown = JSON.parse(row.related)
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((item: unknown) =>
    typeof item === 'object' &&
    item !== null &&
    'id' in item &&
    'score' in item &&
    typeof item.id === 'string' &&
    typeof item.score === 'number'
      ? [{ id: item.id, score: item.score }]
      : [],
  )
}

export async function listEntries(
  db: Db,
  site: string,
  query: ListQuery,
): Promise<{ readonly entries: readonly EntrySummaryView[]; readonly nextCursor: string | null }> {
  if (!Number.isInteger(query.limit) || query.limit < 1) {
    throw new HollwareError(
      'invalid_input',
      `The limit ${query.limit} is not a whole number of at least 1.`,
      'Ask for at least one entry per page.',
    )
  }
  if (
    query.view !== 'head' &&
    (query.trashed === true || (query.status !== undefined && query.status !== 'published'))
  ) {
    return { entries: [], nextCursor: null }
  }
  if (query.where !== undefined || query.orderBy !== undefined) {
    return (await import('./indexed.ts')).listIndexed(db, site, query)
  }
  const cursor =
    query.cursor === undefined ? null : decodeCursor(query.cursor, query.view, '', query.collection)
  if ((query.fallbacks ?? []).length > 0) {
    return (await import('./fallbacks.ts')).pageFallingBack(
      db,
      site,
      query,
      '',
      (one, conditions) => listEntriesQuery(db, site, one, cursor, { conditions }),
    )
  }
  return pageOf(query, await listEntriesQuery(db, site, query, cursor))
}

export function pageOf(
  query: ListQuery,
  rows: readonly SummaryRow[],
  order = '',
): { readonly entries: readonly EntrySummaryView[]; readonly nextCursor: string | null } {
  const page = rows.slice(0, query.limit)
  const last = page.at(-1)
  if (last === undefined || rows.length === page.length) {
    return { entries: page.map(toEntrySummaryView), nextCursor: null }
  }
  const key = query.view === 'head' ? last.entry.updatedAt : last.sortKey
  if (key === null) {
    throw new Error(`The published entry ${last.entry.id} has no published_sort_key`)
  }
  return {
    entries: page.map(toEntrySummaryView),
    nextCursor: encodeCursor(query.view, { key, id: last.entry.id }, order, query.collection),
  }
}

export function byPlace({ entry: a }: EntrySummaryView, { entry: b }: EntrySummaryView): number {
  if (a.locale !== b.locale) return a.locale < b.locale ? -1 : 1
  return a.id < b.id ? -1 : 1
}

export function listTranslationsQuery(
  db: Db,
  site: string,
  collection: string,
  translationGroup: string,
  view: View,
) {
  const changeset = changesetOf(view)
  const staged =
    typeof view === 'object' && 'entry' in view
      ? sql`select e.id from entries as e
            cross join revisions as r on r.site_id = e.site_id and r.id = e.head_rev
            where e.site_id = ${site} and e.id = ${view.entry} and r.translation_group = ${translationGroup}`
      : sql`select i.entry_id from changeset_items as i
            cross join revisions as r on r.site_id = i.site_id and r.id = i.revision_id
            where i.site_id = ${site} and i.changeset_id = ${changeset} and r.translation_group = ${translationGroup}`
  return summaryQuery(db, view, [
    eq(entries.siteId, site),
    changeset === null
      ? eq(entries.collection, collection)
      : sql`+${entries.collection} = ${collection}`,
    eq(groupOf(view), translationGroup),
    changeset === null
      ? undefined
      : sql`${entries.id} in (
          select e.id from entries as e where e.site_id = ${site} and e.collection = ${collection} and e.translation_group = ${translationGroup} and e.changeset_id is null
          union all select e.id from entries as e where e.site_id = ${site} and e.collection = ${collection} and e.published_translation_group = ${translationGroup} and e.status = 'published'
          union all ${staged})`,
  ]).orderBy(entries.locale, ...stagedFirst(view))
}

export function stands({ changeset, entry }: Staging): SQL {
  const kept = (at: SQL) =>
    sql`${entry === undefined ? sql`` : sql` and ${at} is not ${entry}`}${
      changeset === undefined
        ? sql``
        : sql` and not exists (select 1 from changeset_items as o
        where o.site_id = s.site_id and o.changeset_id = ${changeset} and o.entry_id = ${at})`
    }`
  return sql`s.version = w.version${kept(sql`w.entry_id`)} and (w.group_id is null or (w.group_size = (select count(*) from schedules as c
    where c.site_id = w.site_id and c.group_id = w.group_id${kept(sql`c.entry_id`)}) and not exists (select 1 from schedules as g
    cross join entries as m on m.site_id = g.site_id and m.id = g.entry_id
    where g.site_id = w.site_id and g.group_id = w.group_id and m.version <> g.version)))`
}

export function waitingQuery(
  db: Db,
  site: string,
  collection: string,
  translationGroup: string,
  within: Staging = {},
) {
  return summaryQuery(db, 'head', [
    eq(entries.siteId, site),
    eq(entries.collection, collection),
    sql`${entries.id} in (select w.entry_id from schedules as w
      cross join entries as s on s.site_id = w.site_id and s.id = w.entry_id
      cross join revisions as v on v.site_id = s.site_id and v.id = s.head_rev
      where w.site_id = ${site} and case when v.translation_group = ${translationGroup} and s.collection = ${collection} then ${stands(within)} end)`,
  ])
}

function scheduledIn(translationGroup: string) {
  return (row: SummaryRow): SummaryRow => ({ ...row, entry: { ...row.entry, translationGroup } })
}

export async function waitingTranslations(
  db: Db,
  site: string,
  collection: string,
  translationGroup: string,
  within?: Staging,
): Promise<readonly EntrySummaryView[]> {
  const waiting = await waitingQuery(db, site, collection, translationGroup, within)
  return waiting.map(scheduledIn(translationGroup)).map(toEntrySummaryView).toSorted(byPlace)
}

const PRECEDENCE = ['published', 'scheduled', 'draft']

function byPrecedence(waits: ReadonlySet<string>) {
  const rank = ({ entry }: EntrySummaryView) =>
    PRECEDENCE.indexOf(
      entry.status === 'scheduled' && !waits.has(entry.id) ? 'draft' : entry.status,
    )
  return (a: EntrySummaryView, b: EntrySummaryView): number => {
    if (a.entry.locale !== b.entry.locale) return byPlace(a, b)
    const apart = rank(a) - rank(b)
    return apart === 0 ? byPlace(a, b) : apart
  }
}

export function stagedFirst(view: View): readonly SQL[] {
  return changesetOf(view) === null
    ? []
    : [sql`${changesetItems.revisionId} is null`, sql`${entries.id}`]
}

export async function listTranslations(
  db: Db,
  site: string,
  collection: string,
  translationGroup: string,
  view: View,
  within?: Staging,
): Promise<readonly EntrySummaryView[]> {
  const asked = listTranslationsQuery(db, site, collection, translationGroup, view)
  if (view === 'head') {
    const [held, waiting] = await Promise.all([
      asked,
      waitingQuery(db, site, collection, translationGroup, within),
    ])
    const found = new Map(
      [...held, ...waiting.map(scheduledIn(translationGroup))].map((row) => [row.entry.id, row]),
    )
    const waits = new Set(waiting.map((row) => row.entry.id))
    return [...found.values()].map(toEntrySummaryView).toSorted(byPrecedence(waits))
  }
  const members = (await asked).map(toEntrySummaryView)
  return view === 'published' ? members.toSorted(byPlace) : members
}

export async function lastPublication(
  db: Db,
  site: string,
  entryId: string,
): Promise<StoredPublication | null> {
  const [row] = await db
    .select(publicationFields)
    .from(publications)
    .where(and(eq(publications.siteId, site), eq(publications.entryId, entryId)))
    .orderBy(desc(publications.createdAt), sql`${publications}.rowid desc`)
    .limit(1)
  return row === undefined ? null : toPublication(row)
}

export async function publishedAs(
  db: Db,
  site: string,
  revisionId: string,
): Promise<PublishedStamp> {
  const [[base], [revision]] = await Promise.all([
    db.select({ release: sites.releaseId }).from(sites).where(eq(sites.id, site)),
    db
      .select({ schemaVersion: revisions.schemaVersion })
      .from(revisions)
      .where(and(eq(revisions.siteId, site), eq(revisions.id, revisionId)))
      .limit(1),
  ])
  return { release: base?.release ?? null, schemaVersion: revision?.schemaVersion ?? null }
}

const factFields = {
  id: entries.id,
  collection: entries.collection,
  locale: entries.locale,
  slug: entries.slug,
  status: entries.status,
  translationGroup: entries.translationGroup,
  slugPath: entries.slugPath,
}

function refKey(ref: EntryRef): string {
  return JSON.stringify([ref.collection, ref.locale, ref.slug])
}

export function seenIn(changeset: string | null): SQL | undefined {
  return changeset === null
    ? isNull(entries.changesetId)
    : or(isNull(entries.changesetId), eq(entries.changesetId, changeset))
}

function itemJoin(changeset: string | null): SQL | undefined {
  return changeset === null
    ? sql`0`
    : and(
        eq(changesetItems.siteId, entries.siteId),
        eq(changesetItems.changesetId, changeset),
        eq(changesetItems.entryId, entries.id),
      )
}

export async function holderOfGroup(
  db: Db,
  site: string,
  changeset: string | null,
  place: Parameters<ContentStore['holderOfGroup']>[2],
): Promise<string | null> {
  const { collection, locale, translationGroup, except } = place
  const onSite = and(
    eq(entries.siteId, site),
    eq(entries.collection, collection),
    eq(entries.translationGroup, translationGroup),
    eq(entries.locale, locale),
    isNull(entries.changesetId),
  )
  const other = except === null ? undefined : ne(entries.id, except)
  if (changeset === null) {
    const [row] = await db
      .select({ id: entries.id })
      .from(entries)
      .where(and(onSite, other))
      .limit(1)
    return row?.id ?? null
  }
  const staged = sql`${changesetItems.revisionId} is not null and not ${changesetItems.unpublish} and ${entries.deletedAt} is null`
  const held = sql`case when ${staged} then ${revisions.translationGroup} else ${entries.translationGroup} end`
  const named = sql`select ${entries.id} as id from ${entries} where ${onSite}
    union select i.entry_id from changeset_items as i
      where i.site_id = ${site} and i.changeset_id = ${changeset}`
  const [row] = await db
    .select({ id: entries.id })
    .from(sql`(${named}) as named`)
    .crossJoin(entries)
    .leftJoin(changesetItems, itemJoin(changeset))
    .leftJoin(
      revisions,
      and(eq(revisions.id, changesetItems.revisionId), eq(revisions.siteId, entries.siteId)),
    )
    .where(
      and(
        sql`${entries.id} = named.id`,
        eq(entries.siteId, site),
        eq(entries.collection, collection),
        eq(entries.locale, locale),
        eq(held, translationGroup),
        other,
        seenIn(changeset),
      ),
    )
    .orderBy(entries.id)
    .limit(1)
  return row?.id ?? null
}

const lookupFields = {
  ...factFields,
  slug: sql<string>`coalesce(${changesetItems.slug}, ${entries.slug})`.as('slug'),
  slugPath: sql<string>`coalesce(${changesetItems.slugPath}, ${entries.slugPath})`.as('slug_path'),
  status: candidateStatus.as('status'),
  translationGroup: candidateGroup.as('translation_group'),
}

export function lookup(db: Db, site: string, changeset: string | null = null): EntryLookup {
  const select = () =>
    db
      .select(
        changeset === null
          ? { ...lookupFields, translationGroup: groupOf('head').as('translation_group') }
          : lookupFields,
      )
      .from(entries)
      .leftJoin(changesetItems, itemJoin(changeset))
      .leftJoin(
        revisions,
        and(eq(revisions.id, changesetItems.revisionId), eq(revisions.siteId, entries.siteId)),
      )
  const slugOf = sql`coalesce(${changesetItems.slug}, ${entries.slug})`
  const refMatches = (ref: EntryRef) =>
    and(
      eq(entries.collection, ref.collection),
      eq(entries.locale, ref.locale),
      ref.slug === '' ? undefined : eq(slugOf, ref.slug),
    )
  return {
    async lookupMany(refs) {
      const distinct = new Map(refs.map((ref) => [refKey(ref), ref]))
      const [first, ...rest] = chunk([...distinct.values()], rowsPerStatement(1, 3)).map((group) =>
        select().where(
          and(
            eq(entries.siteId, site),
            isNull(entries.deletedAt),
            seenIn(changeset),
            or(...group.map(refMatches)),
          ),
        ),
      )
      if (first === undefined) return []
      const found = new Map<string, EntryFacts>()
      for (const row of (await db.batch([first, ...rest])).flat()) {
        const facts = {
          id: row.id,
          status: entryStatus(row.status),
          translationGroup: row.translationGroup,
          slugPath: row.slugPath,
        }
        found.set(refKey(row), facts)
        found.set(refKey({ ...row, slug: '' }), facts)
      }
      return refs.map((ref) => found.get(refKey(ref)) ?? null)
    },
    async translations(collection, translationGroup) {
      const rows = await select()
        .where(
          and(
            eq(entries.siteId, site),
            eq(entries.collection, collection),
            eq(changeset === null ? groupOf('head') : candidateGroup, translationGroup),
            isNull(entries.deletedAt),
            seenIn(changeset),
          ),
        )
        .orderBy(
          entries.locale,
          sql`${candidateStatus} <> 'published'`,
          sql`${changesetItems.revisionId} is null`,
          entries.id,
        )
      const onePerLocale = rows.filter((row, at) => rows[at - 1]?.locale !== row.locale)
      return onePerLocale.map((row) => ({
        collection: row.collection,
        locale: row.locale,
        slug: row.slug,
        id: row.id,
        status: entryStatus(row.status),
        translationGroup: row.translationGroup,
      }))
    },
  }
}

function naming(
  site: string,
  fields: Parameters<ContentStore['referencingIn']>[1],
  keys: readonly string[],
): SQL | undefined {
  return and(
    sql`+${entries.siteId} = ${site}`,
    isNull(entries.deletedAt),
    isNull(entries.changesetId),
    oneOf(
      entries.collection,
      fields.map(([collection]) => collection),
    ),
    sql`exists (select 1 from json_each(${JSON.stringify(fields)}) p, json_each(${revisions.frontmatter}) j, json_each(iif(j.type = 'array', j.value, json_array(j.value))) v where v.type = 'text' and p.value ->> 0 = ${entries.collection} and j.key = p.value ->> 1 and ${oneOf(sql`p.value ->> 2 || '/' || coalesce(p.value ->> 3, ${entries.locale}) || '/' || v.value`, keys)})`,
  )
}

const PUBLISHED_REVISION = and(
  eq(revisions.siteId, entries.siteId),
  eq(revisions.id, entries.publishedRev),
)

export async function referencingIn(
  db: Db,
  site: string,
  fields: Parameters<ContentStore['referencingIn']>[1],
  keys: readonly string[],
  after: string,
  limit: number,
): ReturnType<ContentStore['referencingIn']> {
  return db
    .select({
      id: entries.id,
      collection: entries.collection,
      locale: entries.locale,
      frontmatter: revisions.frontmatter,
    })
    .from(entries)
    .innerJoin(revisions, PUBLISHED_REVISION)
    .where(and(naming(site, fields, keys), gt(entries.id, after)))
    .orderBy(asc(entries.id))
    .limit(limit)
}

export function referenced(db: Db, site: string, held: NonNullable<MoveWrite['naming']>): SQL {
  return sql`exists ${db
    .select({ one: sql`1` })
    .from(entries)
    .innerJoin(revisions, PUBLISHED_REVISION)
    .where(and(naming(site, held.fields, held.keys), oneOf(entries.locale, held.locales)))}`
}

export function redirectsQuery(
  db: Db,
  site: string,
  query: {
    readonly collection?: string
    readonly locale?: string
    readonly within?: RedirectPlaces
    readonly limit: number
    readonly cursor: { readonly createdAt: string; readonly id: string } | null
    readonly view: View
  },
) {
  const { slug, slugPath } = columnsOf(query.view)
  const changeset = changesetOf(query.view)
  const rows = db
    .select({
      id: redirects.id,
      collection: redirects.collection,
      locale: redirects.locale,
      from: redirects.fromSlug,
      entryId: redirects.entryId,
      to: slug,
      toCollection: entries.collection,
      toLocale: entries.locale,
      fromSlugPath: redirects.fromPath,
      toSlugPath: slugPath,
      createdAt: redirects.createdAt,
    })
    .from(redirects)
    .innerJoin(
      entries,
      and(eq(entries.id, redirects.entryId), eq(entries.siteId, redirects.siteId)),
    )
    .$dynamic()
  return (changeset === null ? rows : rows.leftJoin(itemsOf(query.view), itemJoin(changeset)))
    .where(
      viewWhere(query.view, [
        eq(redirects.siteId, site),
        query.collection === undefined ? undefined : eq(redirects.collection, query.collection),
        query.locale === undefined ? undefined : eq(redirects.locale, query.locale),
        ...(query.within === undefined
          ? []
          : [
              oneOf(redirects.collection, query.within.from),
              oneOf(redirects.locale, query.within.locales),
              oneOf(entries.collection, query.within.to),
              oneOf(entries.locale, query.within.locales),
            ]),
        query.cursor === null
          ? undefined
          : or(
              lt(redirects.createdAt, query.cursor.createdAt),
              and(
                eq(redirects.createdAt, query.cursor.createdAt),
                lt(redirects.id, query.cursor.id),
              ),
            ),
      ]),
    )
    .orderBy(desc(redirects.createdAt), desc(redirects.id))
    .limit(query.limit)
}

const placeOf = (one: {
  readonly collection: string
  readonly locale: string
  readonly path: string
}) => `${one.collection}/${one.locale}/${one.path}`

export function servedPathsQuery(
  db: Db,
  site: string,
  view: View,
  redirects: readonly StoredRedirect[],
) {
  const { slugPath } = columnsOf(view)
  const changeset = changesetOf(view)
  const query = db
    .select({ collection: entries.collection, locale: entries.locale, path: slugPath })
    .from(entries)
    .$dynamic()
  const sources = redirects.map(
    (one) => sql`(${one.collection}, ${one.locale}, ${one.fromSlugPath})`,
  )
  return (changeset === null ? query : query.leftJoin(itemsOf(view), itemJoin(changeset))).where(
    viewWhere(view, [
      eq(entries.siteId, site),
      sql`(${entries.collection}, ${entries.locale}, ${slugPath}) in (values ${sql.join(sources, sql`, `)})`,
    ]),
  )
}

export async function listRedirects(
  db: Db,
  site: string,
  query: Parameters<typeof redirectsQuery>[2],
): Promise<readonly StoredRedirect[]> {
  const rows: readonly StoredRedirect[] = await redirectsQuery(db, site, query)
  if (query.view === 'head') return rows
  const served = new Set<string>()
  for (const some of chunk(rows, rowsPerStatement(6, 3))) {
    for (const one of await servedPathsQuery(db, site, query.view, some)) served.add(placeOf(one))
  }
  return rows.map((row) => ({
    ...row,
    served: served.has(placeOf({ ...row, path: row.fromSlugPath })),
  }))
}

async function unpublishOf(db: Db, site: string, entryId: string): Promise<string | null> {
  const [row] = await db
    .select({ at: unpublishes.unpublishAt })
    .from(unpublishes)
    .where(and(eq(unpublishes.siteId, site), eq(unpublishes.entryId, entryId)))
  return row?.at ?? null
}

export function publishedQueries(
  database: Db,
): Pick<
  ContentStore,
  | 'alternatesOf'
  | 'menuTargets'
  | 'blocksOf'
  | 'linkedPages'
  | 'translationStates'
  | 'unitsOf'
  | 'unpublishOf'
> {
  return {
    alternatesOf: async (site, query) =>
      (await import('./alternates.ts')).alternatesOf(database, site, query),
    menuTargets: async (site, query, view) =>
      (await import('./menu-targets.ts')).menuTargets(database, site, query, view),
    blocksOf: async (site, revisionId) =>
      (await import('./block-reads.ts')).blocksOf(database, site, revisionId),
    linkedPages: async (site, query) =>
      (await import('./alternates.ts')).linkedPages(database, site, query),
    translationStates: async (site, revisionIds, against) =>
      (await import('./translation-states.ts')).translationStates(
        database,
        site,
        revisionIds,
        against,
      ),
    unitsOf: async (site, revisionId) =>
      (await import('./revision-reads.ts')).unitsOf(database, site, revisionId),
    unpublishOf: (site, entryId) => unpublishOf(database, site, entryId),
  }
}
