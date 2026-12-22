import { newId } from '@hollware/core'
import { and, asc, eq, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type {
  Clock,
  ContentStore,
  DefinitionChange,
  DefinitionWrite,
  EditionDeletion,
  HeldDefinition,
  PlannedRedirect,
  RecordedDefinitionChange,
  Retarget,
  StoredReleaseRecord,
  UnmatchedPage,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { isGuardFailure } from './errors.ts'
import { listsOf, oneOf } from './lists.ts'
import { changesets, outbox, redirects, sites } from './site-schema.ts'
import { valuesOf } from './statements.ts'
import { changesetVersions, definitionChanges } from './versions-schema.ts'
import { guardOf } from './writes.ts'

function pathOf(text: string): readonly string[] {
  const value: unknown = JSON.parse(text)
  if (!Array.isArray(value) || !value.every((part) => typeof part === 'string')) {
    throw new Error(`A change of the definition has the path ${text}`)
  }
  return value
}

async function held(db: Db, site: string) {
  const [row] = await db
    .select({ version: sites.version, definition: sites.definition })
    .from(sites)
    .where(eq(sites.id, site))
  if (row === undefined) throw new Error(`the site ${site} has no row in its store`)
  return row
}

export async function changesetDefinition(
  db: Db,
  site: string,
  changeset: string | null,
): Promise<HeldDefinition> {
  if (changeset === null) return { ...(await held(db, site)), changes: [] }
  const rows = await db
    .select({
      path: changesetVersions.path,
      value: changesetVersions.value,
      base: changesetVersions.base,
      revision: changesetVersions.revision,
    })
    .from(changesetVersions)
    .where(and(eq(changesetVersions.siteId, site), eq(changesetVersions.changesetId, changeset)))
    .orderBy(asc(changesetVersions.path))
  return {
    ...(await held(db, site)),
    changes: rows.map((row) => ({
      path: pathOf(row.path),
      value: row.value,
      base: row.base,
      revision: row.revision,
    })),
  }
}

function jsonPath(path: readonly string[]): string {
  return `$${path.map((part) => `.${part}`).join('')}`
}

function ceilingOf(site: string, path: readonly string[]): SQL {
  const at = JSON.stringify(path)
  return sql`(select coalesce(max(r), 0) from (
    select json_extract(${sites.definition}, ${`${jsonPath(path)}.revision`}) as r from ${sites} where ${sites.id} = ${site}
    union all select json_extract(c."before", '$.revision') from ${definitionChanges} as c where c.site_id = ${site} and c."path" = ${at}
    union all select json_extract(c."after", '$.revision') from ${definitionChanges} as c where c.site_id = ${site} and c."path" = ${at}
    union all select max(v."ceiling", coalesce(json_extract(v."value", '$.revision'), 0)) from ${changesetVersions} as v where v.site_id = ${site} and v."path" = ${at}))`
}

export async function definitionCeiling(
  db: Db,
  site: string,
  path: readonly string[],
): Promise<number> {
  const [row] = await db.all<{ ceiling: number }>(sql`select ${ceilingOf(site, path)} as "ceiling"`)
  return row?.ceiling ?? 0
}

function revisionOf(value: string | null): number | null {
  if (value === null) return null
  const parsed: unknown = JSON.parse(value)
  if (typeof parsed !== 'object' || parsed === null) return null
  const revision: unknown = Reflect.get(parsed, 'revision')
  return typeof revision === 'number' ? revision : null
}

export function freshRevisions(
  db: Db,
  site: string,
  changes: readonly { readonly path: readonly string[]; readonly value: string | null }[],
): BatchItem<'sqlite'>[] {
  return changes.flatMap(({ path, value }) => {
    const revision = revisionOf(value)
    return revision === null
      ? []
      : [guardOf(db, site, sql`${ceilingOf(site, path)} >= ${revision}`)]
  })
}

export async function recordDefinitionChanges(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  changes: readonly RecordedDefinitionChange[],
): Promise<'recorded' | 'not_open' | 'conflict'> {
  const now = clock.now().toISOString()
  const open = and(
    eq(changesets.id, changeset),
    eq(changesets.siteId, site),
    eq(changesets.status, 'open'),
  )
  const pendingAt = (path: readonly string[]) =>
    sql`coalesce((select ${changesetVersions.revision} from ${changesetVersions} where ${changesetVersions.siteId} = ${site} and ${changesetVersions.changesetId} = ${changeset} and ${changesetVersions.path} = ${JSON.stringify(path)}), 0)`
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(db, site, sql`not exists (select 1 from ${changesets} where ${open})`),
    ...changes.map((change) =>
      guardOf(db, site, sql`${pendingAt(change.path)} <> ${change.expected}`),
    ),
    ...freshRevisions(db, site, changes),
    ...changes.flatMap(({ path, live }) =>
      live === undefined
        ? []
        : [
            guardOf(
              db,
              site,
              sql`coalesce(json_extract(${sites.definition}, ${`${jsonPath(path)}.revision`}), 0) <> coalesce(json_extract(${live}, '$[0].revision'), 0)`,
            ),
          ],
    ),
    ...changes.map((change) =>
      db
        .insert(changesetVersions)
        .values({
          id: newId('csv'),
          siteId: site,
          changesetId: changeset,
          path: JSON.stringify(change.path),
          value: change.value,
          base: change.base,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [changesetVersions.siteId, changesetVersions.changesetId, changesetVersions.path],
          set: {
            value: change.value,
            ceiling: sql`max(${changesetVersions.ceiling}, coalesce(json_extract(${changesetVersions.value}, '$.revision'), 0))`,
            ...(change.reconciled === true ? { base: change.base } : {}),
            revision: sql`${changesetVersions.revision} + 1`,
            updatedAt: now,
          },
        }),
    ),
  ]
  const [first, ...rest] = statements
  if (first === undefined) return 'recorded'
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    if (!isGuardFailure(error)) throw error
    const [row] = await db.select({ id: changesets.id }).from(changesets).where(open)
    return row === undefined ? 'not_open' : 'conflict'
  }
  return 'recorded'
}

const live = (alias: string) =>
  sql.raw(
    `${alias}.status = 'published' and ${alias}.changeset_id is null and ${alias}.deleted_at is null`,
  )

const item = (alias: string, changeset: string, value: string) =>
  sql`(select ${sql.raw(value)} from changeset_items as c where c.site_id = ${sql.raw(`${alias}.site_id`)} and c.changeset_id = ${changeset} and c.entry_id = ${sql.raw(`${alias}.id`)})`

const after = (alias: string, changeset: string | null, column: string) =>
  changeset === null
    ? sql.raw(`${alias}.${column}`)
    : sql`coalesce(${item(alias, changeset, `c.${column}`)}, ${sql.raw(`${alias}.${column}`)})`

const liveAfter = (alias: string, changeset: string | null) =>
  changeset === null
    ? live(alias)
    : sql`(${sql.raw(`${alias}.deleted_at`)} is null and coalesce(${item(alias, changeset, `case when c.unpublish then 0 when c.revision_id is not null then 1 end`)}, ${live(alias)}))`

function landing(to: EditionDeletion['to'], changeset: string | null = null) {
  if ('entry' in to) {
    return sql`(select x.id from entries as x where x.site_id = o.site_id and x.id = ${to.entry} and ${liveAfter('x', changeset)})`
  }
  const same = (match: SQL) =>
    sql`(select n.id from entries as n where n.site_id = o.site_id and n.collection = ${to.collection}
      and n.locale = o.locale and ${match} and ${liveAfter('n', changeset)} order by n.id limit 1)`
  const path = after('o', changeset, 'slug_path')
  if (changeset === null) {
    return sql`coalesce(${same(sql`n.page_key = o.page_key`)}, ${same(sql`n.slug_path = ${path}`)})`
  }
  const staged = sql`(select min(m.id) from changeset_items as c cross join entries as m
    where c.site_id = o.site_id and c.changeset_id = ${changeset} and c.slug_path = ${path} and m.site_id = c.site_id
      and m.id = c.entry_id and m.collection = ${to.collection} and m.locale = o.locale and ${liveAfter('m', changeset)})`
  return sql`coalesce(${same(sql`n.page_key = o.page_key`)}, (select min(v) from (select ${same(sql`n.slug_path = ${path} and ${item('n', changeset, 'c.slug_path')} is null`)} as v union all select ${staged})))`
}

type PlanRow = Omit<PlannedRedirect, 'collection' | 'entryId'> & { readonly entryId: string | null }

export async function redirectPlan(
  db: Db,
  site: string,
  query: Parameters<ContentStore['redirectPlan']>[1],
): ReturnType<ContentStore['redirectPlan']> {
  const { changeset } = query
  const [at] = await db.all<{ seq: number }>(
    sql`select activation_seq as seq from sites where id = ${site}`,
  )
  if (at === undefined) return null
  const redirects: PlannedRedirect[] = []
  const retargets: Retarget[] = []
  const kept = listsOf(query.kept.map((pair) => JSON.stringify(pair)))
  const survives =
    query.dropped.length === 0
      ? sql``
      : sql`and not ${oneOf(sql`r.collection || '/' || r.locale || '/slug:' || r.from_slug`, query.dropped)} and not ${oneOf(sql`r.collection || '/' || r.locale || '/path:' || r.from_path`, query.dropped)}`
  for (const { from, to } of query.promotions) {
    const rows = await db.all<PlanRow>(sql`
      with paths as (
        select e.id,e.site_id,e.locale,e.page_key,e.slug,e.slug_path from entries e
        where e.site_id=${site} and e.collection=${from} and ${live('e')}
        union all
        select e.id,r.site_id,r.locale,e.page_key,r.from_slug,r.from_path from redirects r
        join entries e on e.site_id=r.site_id and e.id=r.entry_id
        where r.site_id=${site} and r.collection=${from} and ${live('e')}
          and not exists (select 1 from entries a where a.site_id=r.site_id and a.collection=r.collection and a.locale=r.locale and a.slug_path=r.from_path and ${live('a')})
      )
      select o.id as "source", o.locale as locale, o.slug as "fromSlug" , o.slug_path as "fromPath",
        coalesce((select n.id from entries as n where n.site_id = o.site_id and n.collection = ${to}
          and n.locale = o.locale and n.page_key = o.page_key and ${liveAfter('n', changeset)} order by n.id limit 1), o.id) as "entryId"
      from paths as o where o.locale || '/' || o.slug_path not in (
        select s.locale || '/' || ${after('s', changeset, 'slug_path')} from entries s
        where s.site_id=${site} and s.collection=${to} and ${liveAfter('s', changeset)})
        ${
          query.kept.length === 0
            ? sql``
            : sql.join(
                kept.map(
                  (
                    list,
                  ) => sql`and ${to} || '/' || o.locale || '/' || o.slug_path not in (select k.value ->> 0 from json_each(${list}) as k
          cross join entries as m where m.site_id = ${site} and m.id = k.value ->> 1 and ${liveAfter('m', changeset)})`,
                ),
                sql` `,
              )
        }
        and not exists (select 1 from redirects as r join entries as e on e.site_id = r.site_id and e.id = r.entry_id
          where r.site_id = o.site_id and r.collection = ${to} and r.locale = o.locale
            and r.from_path = o.slug_path and ${liveAfter('e', changeset)}
            ${survives})
      order by o.id`)
    redirects.push(
      ...rows.map((row) => ({ ...row, collection: to, entryId: row.entryId ?? row.source })),
    )
  }
  for (const deletion of query.deletions) {
    const rows = await db.all<PlanRow>(sql`
      select o.id as "source", o.locale as locale, ${after('o', changeset, 'slug')} as "fromSlug",
        ${after('o', changeset, 'slug_path')} as "fromPath", ${landing(deletion.to, changeset)} as "entryId"
      from entries as o where o.site_id = ${site} and o.collection = ${deletion.from} and ${liveAfter('o', changeset)}
      order by o.id`)
    for (const { entryId, ...row } of rows) {
      if (entryId === null) return null
      redirects.push({ ...row, collection: deletion.from, entryId })
      retargets.push({ from: row.source, to: entryId })
    }
  }
  const landed = new Map(retargets.map(({ from, to }) => [from, to]))
  return {
    redirects: redirects.map((row) => ({
      ...row,
      entryId: landed.get(row.entryId) ?? row.entryId,
    })),
    retargets,
    seq: at.seq,
  }
}

function plannedStatements(db: Db, site: string, write: DefinitionWrite, now: string) {
  const planned = listsOf(
    write.redirects.map((one) =>
      JSON.stringify([
        one.collection,
        one.locale,
        one.fromSlug,
        one.fromPath,
        one.entryId,
        one.source,
      ]),
    ),
  )
  const moved = listsOf(write.retargets.map(({ from, to }) => JSON.stringify([from, to, site])))
  const p = (index: number) => sql.raw(`p."value" ->> ${index}`)
  return [
    ...write.promotions.map(({ to }) =>
      db.delete(redirects).where(
        and(
          eq(redirects.siteId, site),
          eq(redirects.collection, to),
          sql`exists (select 1 from entries as s where s.site_id = redirects.site_id and s.collection = ${to}
          and s.locale = redirects.locale and s.slug_path = redirects.from_path and ${live('s')})`,
        ),
      ),
    ),
    ...planned.map((list) =>
      guardOf(
        db,
        site,
        sql`exists (select 1 from json_each(${list}) as p where ${p(4)} <> ${p(5)} and not exists (select 1 from entries as e where e.site_id = ${site} and e.id = ${p(4)} and ${live('e')}))`,
      ),
    ),
    ...moved.map((list) =>
      db
        .update(redirects)
        .set({
          entryId: p(1),
          updatedAt: now,
        })
        .from(sql`json_each(${list}) as p`)
        .where(and(eq(redirects.siteId, p(2)), eq(redirects.entryId, p(0)))),
    ),
    ...planned.map((list) =>
      db
        .insert(redirects)
        .select(
          sql`select 'rdr_' || upper(hex(randomblob(13))), ${site}, ${p(0)}, ${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${now}, ${now} from json_each(${list}) as p where true`,
        )
        .onConflictDoUpdate({
          target: [redirects.siteId, redirects.collection, redirects.locale, redirects.fromPath],
          set: {
            entryId: sql`excluded.entry_id`,
            fromSlug: sql`excluded.from_slug`,
            updatedAt: now,
          },
        }),
    ),
  ]
}

export async function unmatchedPages(
  db: Db,
  site: string,
  from: string,
  to: string,
): Promise<readonly UnmatchedPage[]> {
  return db.all<UnmatchedPage>(sql`
    select o.locale as locale, o.slug_path as "slugPath" from entries as o
    where o.site_id = ${site} and o.collection = ${from} and ${live('o')}
      and ${landing({ collection: to })} is null
    order by o.locale, o.slug_path`)
}

export async function versionsHeld(db: Db, site: string, family: string): Promise<number> {
  const [row] = await db.all<{ held: number | null }>(sql`
    select max(cast(substr(collection, ${family.length + 2}) as integer)) as "held" from
      (select site_id, collection from entries union all select site_id, collection from redirects)
      where site_id = ${site} and collection glob ${`${family}@[0-9]*`}`)
  return row?.held ?? 1
}

export async function writeDefinition(
  db: Db,
  clock: Clock,
  site: string,
  write: DefinitionWrite,
): Promise<'written' | 'conflict'> {
  const [first, ...rest] = [
    ...(write.seq === undefined
      ? []
      : [guardOf(db, site, sql`${sites.activationSeq} <> ${write.seq}`)]),
    ...definitionStatements(db, site, write, clock.now().toISOString()),
  ]
  if (first === undefined) return 'written'
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    if (isGuardFailure(error)) return 'conflict'
    throw error
  }
  return 'written'
}

export function definitionStatements(
  db: Db,
  site: string,
  write: DefinitionWrite,
  now: string,
): BatchItem<'sqlite'>[] {
  const atSite = eq(sites.id, site)
  return [
    guardOf(db, site, sql`${sites.version} <> ${write.expected}`),
    ...(write.fresh === true
      ? freshRevisions(
          db,
          site,
          write.changes.map(({ path, after }) => ({ path, value: after })),
        )
      : []),
    db
      .update(sites)
      .set({
        definition: write.definition,
        version: sql`${sites.version} + 1`,
        activationSeq: sql`${sites.activationSeq} + 1`,
        updatedAt: now,
      })
      .where(atSite),
    ...write.changes.map((change) =>
      db.insert(definitionChanges).select(
        sql`select ${valuesOf(definitionChanges, {
          id: newId('dch'),
          siteId: site,
          seq: sites.activationSeq,
          path: JSON.stringify(change.path),
          before: change.before,
          after: change.after,
          createdAt: now,
          updatedAt: now,
        })} from ${sites} where ${atSite}`,
      ),
    ),
    ...plannedStatements(db, site, write, now),
    db.insert(outbox).values({
      id: write.event.id,
      siteId: site,
      kind: 'site.changed',
      entryId: null,
      payload: write.event.payload,
      sentAt: null,
      abandonedAt: null,
      createdAt: now,
      updatedAt: now,
    }),
  ]
}

export async function definitionSince(
  db: Db,
  site: string,
  release: StoredReleaseRecord,
): Promise<{
  readonly version: number
  readonly definition: string | null
  readonly before: readonly DefinitionChange[]
}> {
  const rows = await db.all<{ path: string; before: string | null }>(sql`
    select c."path", c."before" from definition_changes as c
    where c.site_id = ${site} and c."seq" = (
      select min(f."seq") from definition_changes as f
      where f.site_id = ${site} and f."path" = c."path" and f."seq" > ${release.seq})
    order by c."path"`)
  return {
    ...(await held(db, site)),
    before: rows.map((row) => ({ path: pathOf(row.path), value: row.before })),
  }
}
