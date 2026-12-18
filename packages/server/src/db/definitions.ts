import { newId } from '@hollware/core'
import { and, asc, eq, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type {
  Clock,
  DefinitionChange,
  DefinitionWrite,
  EditionDeletion,
  HeldDefinition,
  RecordedDefinitionChange,
  StoredReleaseRecord,
  UnmatchedPage,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { isGuardFailure } from './errors.ts'
import { listsOf } from './lists.ts'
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
  return `$${path.map((part) => `."${part}"`).join('')}`
}

function ceilingOf(site: string, path: readonly string[]): SQL {
  const at = JSON.stringify(path)
  return sql`(select coalesce(max("r"), 0) from (
    select json_extract(${sites.definition}, ${`${jsonPath(path)}.revision`}) as "r" from ${sites} where ${sites.id} = ${site}
    union all select json_extract("c"."before", '$.revision') from ${definitionChanges} as "c" where "c"."site_id" = ${site} and "c"."path" = ${at}
    union all select json_extract("c"."after", '$.revision') from ${definitionChanges} as "c" where "c"."site_id" = ${site} and "c"."path" = ${at}
    union all select max("v"."ceiling", coalesce(json_extract("v"."value", '$.revision'), 0)) from ${changesetVersions} as "v" where "v"."site_id" = ${site} and "v"."path" = ${at}))`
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
    `"${alias}"."status" = 'published' and "${alias}"."changeset_id" is null and "${alias}"."deleted_at" is null`,
  )

export async function pathsOfPromoted(
  db: Db,
  site: string,
  promotions: DefinitionWrite['promotions'],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const paths = new Map<string, readonly string[]>()
  for (const { from, to } of promotions) {
    const rows = await db
      .select({
        path: sql<string>`json_array("o"."id", "o"."locale", "o"."slug", "o"."slug_path")`,
      })
      .from(sql`"entries" as "o"`)
      .where(sql`"o"."site_id" = ${site} and "o"."collection" = ${from} and ${live('o')}`)
    paths.set(to, listsOf(rows.map(({ path }) => path)))
  }
  return paths
}

function promotionStatements(
  db: Db,
  site: string,
  { to }: DefinitionWrite['promotions'][number],
  paths: readonly string[],
  now: string,
) {
  const inTo = and(eq(redirects.siteId, site), eq(redirects.collection, to))
  const twin = sql`(select "n"."id" from "entries" as "o" join "entries" as "n" on "n"."site_id" = "o"."site_id" and "n"."locale" = "o"."locale" and "n"."page_key" = "o"."page_key"
    where "o"."site_id" = ${site} and "o"."id" = "p"."value" ->> 0 and "n"."collection" = ${to} and ${live('n')} order by "n"."id" limit 1)`
  return [
    db.delete(redirects).where(
      and(
        inTo,
        sql`exists (select 1 from "entries" as "s" where "s"."site_id" = "redirects"."site_id" and "s"."collection" = ${to}
          and "s"."locale" = "redirects"."locale" and "s"."slug_path" = "redirects"."from_path" and ${live('s')})`,
      ),
    ),
    ...paths.map((list) =>
      db.delete(redirects).where(
        and(
          inTo,
          sql`exists (select 1 from json_each(${list}) as "p" where "p"."value" ->> 1 = "redirects"."locale" and "p"."value" ->> 3 = "redirects"."from_path")
          and not exists (select 1 from "entries" as "s" where "s"."site_id" = "redirects"."site_id" and "s"."id" = "redirects"."entry_id" and ${live('s')})`,
        ),
      ),
    ),
    ...paths.map((list) =>
      db.insert(redirects).select(
        sql`select 'rdr_' || upper(hex(randomblob(13))), ${site}, ${to}, "p"."value" ->> 1, "p"."value" ->> 2, "p"."value" ->> 3, coalesce(${twin}, "p"."value" ->> 0), ${now}, ${now}
        from json_each(${list}) as "p"
        where not exists (select 1 from "redirects" as "r" where "r"."site_id" = ${site} and "r"."collection" = ${to}
            and "r"."locale" = "p"."value" ->> 1 and "r"."from_path" = "p"."value" ->> 3)
          and not exists (select 1 from "entries" as "s" where "s"."site_id" = ${site} and "s"."collection" = ${to}
            and "s"."locale" = "p"."value" ->> 1 and "s"."slug_path" = "p"."value" ->> 3 and ${live('s')})`,
      ),
    ),
  ]
}

function landing(to: EditionDeletion['to']) {
  if ('entry' in to) {
    return sql`(select "x"."id" from "entries" as "x" where "x"."site_id" = "o"."site_id" and "x"."id" = ${to.entry} and ${live('x')})`
  }
  const same = (column: string) =>
    sql`(select "n"."id" from "entries" as "n" where "n"."site_id" = "o"."site_id" and "n"."collection" = ${to.collection}
      and "n"."locale" = "o"."locale" and ${sql.raw(`"n"."${column}" = "o"."${column}"`)} and ${live('n')} order by "n"."id" limit 1)`
  return sql`coalesce(${same('page_key')}, ${same('slug_path')})`
}

function deletionStatements(db: Db, site: string, deletion: EditionDeletion, now: string) {
  const target = landing(deletion.to)
  const pages = sql`"o"."site_id" = ${site} and "o"."collection" = ${deletion.from} and ${live('o')}`
  return [
    guardOf(
      db,
      site,
      sql`exists (select 1 from "entries" as "o" where ${pages} and ${target} is null)`,
    ),
    db
      .update(redirects)
      .set({
        entryId: sql`(select ${target} from "entries" as "o" where "o"."site_id" = "redirects"."site_id" and "o"."id" = "redirects"."entry_id")`,
        updatedAt: now,
      })
      .where(
        and(
          eq(redirects.siteId, site),
          sql`"redirects"."entry_id" in (select "o"."id" from "entries" as "o" where ${pages})`,
        ),
      ),
    db
      .insert(redirects)
      .select(
        sql`select 'rdr_' || upper(hex(randomblob(13))), "o"."site_id", ${deletion.from}, "o"."locale", "o"."slug", "o"."slug_path", ${target}, ${now}, ${now}
      from "entries" as "o"
      where ${pages}`,
      )
      .onConflictDoUpdate({
        target: [redirects.siteId, redirects.collection, redirects.locale, redirects.fromPath],
        set: { entryId: sql`excluded.entry_id`, updatedAt: now },
      }),
  ]
}

export async function unmatchedPages(
  db: Db,
  site: string,
  from: string,
  to: string,
): Promise<readonly UnmatchedPage[]> {
  return db.all<UnmatchedPage>(sql`
    select "o"."locale" as "locale", "o"."slug_path" as "slugPath" from "entries" as "o"
    where "o"."site_id" = ${site} and "o"."collection" = ${from} and ${live('o')}
      and ${landing({ collection: to })} is null
    order by "o"."locale", "o"."slug_path"`)
}

export async function versionsHeld(db: Db, site: string, family: string): Promise<number> {
  const [row] = await db.all<{ held: number | null }>(sql`
    select max(cast(substr("collection", ${family.length + 2}) as integer)) as "held" from
      (select "site_id", "collection" from "entries" union all select "site_id", "collection" from "redirects")
      where "site_id" = ${site} and "collection" glob ${`${family}@[0-9]*`}`)
  return row?.held ?? 1
}

export async function writeDefinition(
  db: Db,
  clock: Clock,
  site: string,
  write: DefinitionWrite,
): Promise<'written' | 'conflict'> {
  const [first, ...rest] = definitionStatements(db, site, write, clock.now().toISOString())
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
  outgoing: ReadonlyMap<string, readonly string[]> = new Map(),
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
    ...write.promotions.flatMap((promotion) =>
      promotionStatements(db, site, promotion, outgoing.get(promotion.to) ?? [], now),
    ),
    ...write.deletions.flatMap((deletion) => deletionStatements(db, site, deletion, now)),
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
    select "c"."path", "c"."before" from "definition_changes" as "c"
    where "c"."site_id" = ${site} and "c"."seq" = (
      select min("f"."seq") from "definition_changes" as "f"
      where "f"."site_id" = ${site} and "f"."path" = "c"."path" and "f"."seq" > ${release.seq})
    order by "c"."path"`)
  return {
    ...(await held(db, site)),
    before: rows.map((row) => ({ path: pathOf(row.path), value: row.before })),
  }
}
