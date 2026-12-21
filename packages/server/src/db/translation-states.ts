import { sql, type SQL } from 'drizzle-orm'

import type { TranslationState } from '../ports.ts'
import type { Db } from './d1.ts'
import { oneOf } from './lists.ts'
import { stands } from './reads.ts'

interface StateRow {
  readonly rev: string
  readonly locale: string
  readonly outdated: number
}

type Against = 'published' | { readonly changeset: string }

function sourcesNow(site: string, against: Against): SQL {
  const changeset = against === 'published' ? null : against.changeset
  const live = sql`select k.grp, k.collection, k.locale, s.id from k cross join entries as s
    on s.site_id = ${site} and s.collection = k.collection and s.locale = k.locale
      and s.published_translation_group = k.grp and s.status = 'published'`
  const waiting = sql`select k.grp, k.collection, k.locale, s.id from schedules as w
    cross join entries as s on s.site_id = w.site_id and s.id = w.entry_id
    cross join revisions as v on v.site_id = s.site_id and v.id = s.head_rev
    join k on k.grp = v.translation_group and k.collection = s.collection and k.locale = s.locale
    where w.site_id = ${site} and case when k.grp is not null then ${stands(against === 'published' ? {} : against)} end`
  const staged = sql`select k.grp, k.collection, k.locale, s.id from changeset_items as i
    cross join revisions as v on v.site_id = i.site_id and v.id = i.revision_id
    cross join entries as s on s.site_id = i.site_id and s.id = i.entry_id
    join k on k.grp = v.translation_group and k.collection = s.collection and k.locale = s.locale
    where i.site_id = ${site} and i.changeset_id = ${changeset}`
  return sql`named as (
      ${live} union ${waiting} union ${staged}),
    held as (
      select n.grp, n.collection, n.locale, n.id,
        case when coalesce(ci.unpublish, 0) then null
          when ci.revision_id is not null then ci.revision_id
          when s.status = 'published' then s.published_rev
          when s.status = 'scheduled' and ci.entry_id is null then s.head_rev end as rev,
        case when ci.revision_id is not null then v.translation_group
          when s.status = 'published' then s.published_translation_group
          else h.translation_group end as now_in,
        case when ci.revision_id is not null then 0 when s.status = 'published' then 1
          else 2 end as place
      from named as n cross join entries as s on s.site_id = ${site} and s.id = n.id
        left join changeset_items as ci on ci.site_id = ${site}
          and ci.changeset_id = ${changeset} and ci.entry_id = s.id
        left join revisions as v on v.site_id = ${site} and v.id = ci.revision_id
        left join revisions as h on h.site_id = ${site} and h.id = s.head_rev
      where s.deleted_at is null and (s.changeset_id is null or s.changeset_id = ${changeset})),
    best as materialized (
      select grp, collection, locale, rev,
        row_number() over (partition by grp, collection, locale order by place, id) as at
      from held where rev is not null and now_in = grp)`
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
  against: Against,
): Promise<ReadonlyMap<string, TranslationState>> {
  const states = new Map<string, TranslationState>()
  if (revisionIds.length === 0) return states
  const rows = await db.all<StateRow>(sql`
    with asked as materialized (
      select r.id as rev, r.source_locale as locale, r.source_revision_id as base,
        r.translation_group as grp, e.collection as collection
      from revisions as r join entries as e on e.site_id = r.site_id and e.id = r.entry_id
      where r.site_id = ${site} and r.source_locale is not null and ${oneOf(sql`r.id`, revisionIds)}),
    k as materialized (select distinct grp, collection, locale from asked),
    ${sourcesNow(site, against)},
    t as (
      select asked.rev, asked.locale, asked.base, best.rev as now from asked left join best
        on best.at = 1 and best.grp = asked.grp and best.collection = asked.collection
          and best.locale = asked.locale)
    select rev, locale, case when base is null or now is null or base = now then 0
      when ${sameUnits(site)} then 0 else 1 end as outdated
    from t`)
  for (const row of rows) {
    states.set(row.rev, { locale: row.locale, outdated: row.outdated === 1 })
  }
  return states
}
