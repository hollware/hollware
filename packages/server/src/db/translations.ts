import { sql, type SQL } from 'drizzle-orm'

import type { TranslationState } from '../ports.ts'
import { chunk, rowsPerStatement } from './chunks.ts'
import type { Db } from './d1.ts'

interface StateRow {
  readonly rev: string
  readonly locale: string
  readonly outdated: number
}

const PUBLISHES = sql`case s.status when 'published' then s.published_rev
  when 'scheduled' then s.head_rev end`

function sourceNow(against: 'published' | { readonly changeset: string }): SQL {
  const source = sql`s.site_id = e.site_id and s.collection = e.collection
    and s.translation_group = e.translation_group and s.locale = r.source_locale
    and s.deleted_at is null`
  if (against === 'published') {
    return sql`(select ${PUBLISHES} from entries as s
      where ${source} and s.changeset_id is null limit 1)`
  }
  return sql`(select case when coalesce(ci.unpublish, 0) then null
        when ci.revision_id is not null then ci.revision_id
        else ${PUBLISHES} end
      from entries as s left join changeset_items as ci on ci.site_id = s.site_id
        and ci.entry_id = s.id and ci.changeset_id = ${against.changeset}
      where ${source} and (s.changeset_id is null or s.changeset_id = ${against.changeset})
      order by s.changeset_id is null limit 1)`
}

function sameUnits(site: string): SQL {
  const sections = (revision: SQL) =>
    sql`(select count(*) from revision_sections where site_id = ${site} and revision_id = ${revision})`
  return sql`exists (select 1 from revisions as a, revisions as b
    where a.site_id = ${site} and a.id = t.base and b.site_id = ${site} and b.id = t.now
      and a.schema_version is not null and b.schema_version is not null
      and ${sections(sql`a.id`)} = ${sections(sql`b.id`)}
      and not exists (select 1 from revision_sections as x where x.site_id = ${site}
        and x.revision_id = a.id and not exists (select 1 from revision_sections as y
          where y.site_id = x.site_id and y.revision_id = b.id and y.position = x.position
            and y.section_id = x.section_id and y.hash = x.hash))
      and (select count(*) from json_each(a.field_hashes)) = (select count(*) from json_each(b.field_hashes))
      and not exists (select 1 from json_each(a.field_hashes) as x
        where not exists (select 1 from json_each(b.field_hashes) as y
          where y.key = x.key and y.value = x.value)))`
}

export async function translationStates(
  db: Db,
  site: string,
  revisionIds: readonly string[],
  against: 'published' | { readonly changeset: string },
): Promise<ReadonlyMap<string, TranslationState>> {
  const states = new Map<string, TranslationState>()
  for (const group of chunk([...new Set(revisionIds)], rowsPerStatement(8, 1))) {
    const rows = await db.all<StateRow>(sql`
      with t as (
        select r.id as rev, r.source_locale as locale, r.source_revision_id as base,
          ${sourceNow(against)} as now
        from revisions as r join entries as e on e.site_id = r.site_id and e.id = r.entry_id
        where r.site_id = ${site} and r.source_locale is not null and r.id in (${sql.join(
          group.map((id) => sql`${id}`),
          sql`, `,
        )}))
      select rev, locale, case when base is null or now is null or base = now then 0
        when ${sameUnits(site)} then 0 else 1 end as outdated
      from t`)
    for (const row of rows) {
      states.set(row.rev, { locale: row.locale, outdated: row.outdated === 1 })
    }
  }
  return states
}
