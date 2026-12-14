import { newId } from '@hollware/core'
import { and, asc, eq, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type {
  ChangesetDefinition,
  Clock,
  DefinitionChange,
  DefinitionWrite,
  StoredReleaseRecord,
} from '../ports.ts'
import type { Db } from './d1.ts'
import { isGuardFailure } from './errors.ts'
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
  changeset: string,
): Promise<ChangesetDefinition> {
  const rows = await db
    .select({ path: changesetVersions.path, value: changesetVersions.value })
    .from(changesetVersions)
    .where(and(eq(changesetVersions.siteId, site), eq(changesetVersions.changesetId, changeset)))
    .orderBy(asc(changesetVersions.path))
  return {
    ...(await held(db, site)),
    changes: rows.map((row) => ({ path: pathOf(row.path), value: row.value })),
  }
}

export async function recordDefinitionChanges(
  db: Db,
  clock: Clock,
  site: string,
  changeset: string,
  changes: readonly DefinitionChange[],
): Promise<'recorded' | 'not_open'> {
  const now = clock.now().toISOString()
  const open = and(
    eq(changesets.id, changeset),
    eq(changesets.siteId, site),
    eq(changesets.status, 'open'),
  )
  const statements: BatchItem<'sqlite'>[] = [
    guardOf(db, site, sql`not exists (select 1 from ${changesets} where ${open})`),
    ...changes.map((change) =>
      db
        .insert(changesetVersions)
        .values({
          id: newId('csv'),
          siteId: site,
          changesetId: changeset,
          path: JSON.stringify(change.path),
          value: change.value,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [changesetVersions.siteId, changesetVersions.changesetId, changesetVersions.path],
          set: { value: change.value, updatedAt: now },
        }),
    ),
  ]
  const [first, ...rest] = statements
  if (first === undefined) return 'recorded'
  try {
    await db.batch([first, ...rest])
  } catch (error) {
    if (isGuardFailure(error)) return 'not_open'
    throw error
  }
  return 'recorded'
}

function promotionOf(db: Db, site: string, from: string, to: string, now: string) {
  return db.insert(redirects).select(
    sql`select 'rdr_' || upper(hex(randomblob(13))), "o"."site_id", ${to}, "o"."locale", "o"."slug", "o"."slug_path",
      coalesce((select "n"."id" from "entries" as "n" where "n"."site_id" = "o"."site_id" and "n"."collection" = ${to}
        and "n"."locale" = "o"."locale" and "n"."page_key" = "o"."page_key" and "n"."status" = 'published'
        and "n"."changeset_id" is null and "n"."deleted_at" is null order by "n"."id" limit 1), "o"."id"),
      ${now}, ${now}
    from "entries" as "o"
    where "o"."site_id" = ${site} and "o"."collection" = ${from} and "o"."status" = 'published'
      and "o"."changeset_id" is null and "o"."deleted_at" is null
      and not exists (select 1 from "entries" as "s" where "s"."site_id" = "o"."site_id" and "s"."collection" = ${to}
        and "s"."locale" = "o"."locale" and "s"."slug_path" = "o"."slug_path" and "s"."status" = 'published'
        and "s"."changeset_id" is null and "s"."deleted_at" is null)
      and not exists (select 1 from "redirects" as "r" where "r"."site_id" = "o"."site_id" and "r"."collection" = ${to}
        and "r"."locale" = "o"."locale" and "r"."from_path" = "o"."slug_path")`,
  )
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
    ...write.promotions.map(({ from, to }) => promotionOf(db, site, from, to, now)),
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
