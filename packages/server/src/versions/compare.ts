import { sql, type SQL } from 'drizzle-orm'

import { chunk, rowsPerStatement } from '../db/chunks.ts'
import { decodeCursor, encodeCursor } from '../db/cursor.ts'
import type { Db } from '../db/d1.ts'
import type {
  ComparedPage,
  ComparedSection,
  ComparedSide,
  EditionComparison,
  EditionComparisonQuery,
} from '../ports.ts'

interface PairRow {
  readonly k: string
  readonly l: string
  readonly kind: ComparedPage['kind']
  readonly fid: string | null
  readonly fslug: string | null
  readonly fpath: string | null
  readonly frev: string | null
  readonly tid: string | null
  readonly tslug: string | null
  readonly tpath: string | null
  readonly trev: string | null
}

interface SectionRow {
  readonly revision: string
  readonly id: string
  readonly heading: string | null
  readonly hash: string
}

interface FieldRow {
  readonly id: string
  readonly fieldHashes: string | null
}

function side(site: string, collection: string, query: EditionComparisonQuery): SQL {
  const revision = query.view === 'published' ? sql`e.published_rev` : sql`e.head_rev`
  return sql`select e.page_key as k, e.locale as l, e.id as id, e.slug as slug,
      e.slug_path as path, r.id as rev, r.markdown as md, r.schema_version as sv,
      r.field_hashes as fh
    from entries as e join revisions as r on r.site_id = e.site_id and r.id = ${revision}
    where e.site_id = ${site} and e.collection = ${collection}
      and e.changeset_id is null and e.deleted_at is null
      ${query.view === 'published' ? sql`and e.status = 'published'` : sql``}
      ${query.locale === null ? sql`` : sql`and e.locale = ${query.locale}`}`
}

function sameUnits(site: string): SQL {
  const sections = (revision: SQL) =>
    sql`(select count(*) from revision_sections where site_id = ${site} and revision_id = ${revision})`
  return sql`a.sv is not null and b.sv is not null
    and ${sections(sql`a.rev`)} = ${sections(sql`b.rev`)}
    and not exists (select 1 from revision_sections as x where x.site_id = ${site}
      and x.revision_id = a.rev and not exists (select 1 from revision_sections as y
        where y.site_id = x.site_id and y.revision_id = b.rev and y.position = x.position
          and y.section_id = x.section_id and y.hash = x.hash))
    and (select count(*) from json_each(a.fh)) = (select count(*) from json_each(b.fh))
    and not exists (select 1 from json_each(a.fh) as x
      where not exists (select 1 from json_each(b.fh) as y where y.key = x.key and y.value = x.value))`
}

async function sectionsOf(
  db: Db,
  site: string,
  revisions: readonly string[],
): Promise<Map<string, ComparedSection[]>> {
  const found = new Map<string, ComparedSection[]>()
  for (const group of chunk(revisions, rowsPerStatement(1, 1))) {
    const rows = await db.all<SectionRow>(sql`
      select revision_id as revision, section_id as id, heading, hash from revision_sections
      where site_id = ${site} and revision_id in (${sql.join(
        group.map((id) => sql`${id}`),
        sql`, `,
      )})
      order by revision_id, position`)
    for (const row of rows) {
      found.set(row.revision, [
        ...(found.get(row.revision) ?? []),
        { id: row.id, heading: row.heading, hash: row.hash },
      ])
    }
  }
  return found
}

async function fieldsOf(
  db: Db,
  site: string,
  revisions: readonly string[],
): Promise<Map<string, Record<string, string>>> {
  const found = new Map<string, Record<string, string>>()
  for (const group of chunk(revisions, rowsPerStatement(1, 1))) {
    const rows = await db.all<FieldRow>(sql`
      select id, field_hashes as fieldHashes from revisions
      where site_id = ${site} and id in (${sql.join(
        group.map((id) => sql`${id}`),
        sql`, `,
      )})`)
    for (const row of rows) {
      found.set(row.id, row.fieldHashes === null ? {} : JSON.parse(row.fieldHashes))
    }
  }
  return found
}

export async function compareEditions(
  db: Db,
  site: string,
  query: EditionComparisonQuery,
): Promise<EditionComparison> {
  const pair = `${query.from}>${query.to}`
  const after = query.cursor === null ? null : decodeCursor(query.cursor, query.view, 'page', pair)
  const rows = await db.all<PairRow>(sql`
    with a as (${side(site, query.from, query)}),
      b as (${side(site, query.to, query)}),
      pairs as (
        select a.k as k, a.l as l,
          case when b.id is null then 'onlyIn'
            when a.md = b.md or (${sameUnits(site)}) then 'identical'
            else 'changed' end as kind,
          a.id as fid, a.slug as fslug, a.path as fpath, a.rev as frev,
          b.id as tid, b.slug as tslug, b.path as tpath, b.rev as trev
        from a left join b on b.k = a.k and b.l = a.l
        union all
        select b.k, b.l, 'onlyIn', null, null, null, null, b.id, b.slug, b.path, b.rev
        from b where not exists (select 1 from a where a.k = b.k and a.l = b.l))
    select * from pairs
    where 1 = 1
      ${after === null ? sql`` : sql`and (k, l) > (${after.key}, ${after.id})`}
      ${query.only === null ? sql`` : sql`and kind = ${query.only}`}
    order by k, l
    limit ${query.limit + 1}`)
  const page = rows.slice(0, query.limit)
  const changed = page
    .filter((row) => row.kind === 'changed')
    .flatMap((row) => [row.frev, row.trev])
    .filter((id) => id !== null)
  const [sections, fields] = await Promise.all([
    sectionsOf(db, site, changed),
    fieldsOf(db, site, changed),
  ])
  const sideOf = (
    id: string | null,
    slug: string | null,
    slugPath: string | null,
    revision: string | null,
  ): ComparedSide | null =>
    id === null || slug === null || slugPath === null || revision === null
      ? null
      : {
          id,
          slug,
          slugPath,
          sections: sections.get(revision) ?? [],
          fields: fields.get(revision) ?? {},
        }
  const last = page.at(-1)
  return {
    pages: page.map((row) => ({
      pageKey: row.k,
      locale: row.l,
      kind: row.kind,
      from: sideOf(row.fid, row.fslug, row.fpath, row.frev),
      to: sideOf(row.tid, row.tslug, row.tpath, row.trev),
    })),
    nextCursor:
      rows.length > query.limit && last !== undefined
        ? encodeCursor(query.view, { key: last.k, id: last.l }, 'page', pair)
        : null,
  }
}
