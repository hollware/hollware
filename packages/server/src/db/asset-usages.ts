import { and, eq, sql, type SQL } from 'drizzle-orm'

import type { AssetUsageRow, AssetUsages, AssetUsagesQuery, AssetUsageState } from '../ports.ts'
import type { Db } from './d1.ts'
import { assets } from './site-schema.ts'

const STATES: readonly AssetUsageState[] = ['published', 'draft', 'changeset']

interface UsageRow {
  readonly id: string
  readonly rank: number
  readonly entry_id: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly slug_path: string
  readonly status: AssetUsageRow['entry']['status']
  readonly revision_id: string
  readonly changeset_id: string | null
  readonly source: AssetUsageRow['source']
  readonly json_path: string
  readonly kind: AssetUsageRow['kind']
  readonly alt: string | null
  readonly section_id: string | null
  readonly heading: string | null
}

function live(site: string, query: AssetUsagesQuery): SQL {
  return sql`with used as (
      select ra.id, ra.site_id, ra.revision_id, ra.source, ra.json_path, ra.node, ra.kind, ra.alt,
        r.entry_id
      from revision_assets as ra
      join revisions as r on r.site_id = ra.site_id and r.id = ra.revision_id
      where ra.site_id = ${site} and ra.asset_id = ${query.assetId}
    ), placed as (
      select u.*, case when e.published_rev = u.revision_id then 0 else 1 end as rank,
        null as changeset_id, e.slug as slug, e.slug_path as slug_path
      from used as u join entries as e on e.site_id = u.site_id and e.id = u.entry_id
      where e.changeset_id is null and u.revision_id in (e.published_rev, e.head_rev)
      union all
      select u.*, 2, i.changeset_id, coalesce(i.slug, e.slug), coalesce(i.slug_path, e.slug_path)
      from used as u
      join changeset_items as i on i.site_id = u.site_id and i.entry_id = u.entry_id
        and i.revision_id = u.revision_id
      join changesets as c on c.site_id = i.site_id and c.id = i.changeset_id
      join entries as e on e.site_id = u.site_id and e.id = u.entry_id
      where c.status = 'open'
    ), live as (
      select p.*, e.collection, e.locale, e.status
      from placed as p join entries as e on e.site_id = p.site_id and e.id = p.entry_id
      where e.deleted_at is null and (${query.locale} is null or e.locale = ${query.locale})
        and (${query.withoutOwnAlt ? 1 : 0} = 0 or (p.alt is null and p.kind <> 'link'))
    )`
}

function toUsage(row: UsageRow): AssetUsageRow {
  return {
    position: { rank: row.rank, id: row.id },
    state: STATES[row.rank] ?? 'changeset',
    entry: {
      id: row.entry_id,
      collection: row.collection,
      locale: row.locale,
      slug: row.slug,
      slugPath: row.slug_path,
      status: row.status,
    },
    revisionId: row.revision_id,
    changesetId: row.changeset_id,
    source: row.source,
    jsonPath: row.json_path,
    kind: row.kind,
    section: row.section_id === null ? null : { id: row.section_id, heading: row.heading },
    ownAlt: row.alt,
  }
}

export async function assetUsages(
  db: Db,
  site: string,
  query: AssetUsagesQuery,
): Promise<AssetUsages | null> {
  const [asset] = await db
    .select({ alt: assets.alt })
    .from(assets)
    .where(and(eq(assets.siteId, site), eq(assets.id, query.assetId)))
  if (asset === undefined) return null
  const after = query.after ?? { rank: -1, id: '' }
  const rows =
    query.limit === 0
      ? []
      : await db.all<UsageRow>(sql`${live(site, query)}
          select l.id, l.rank, l.entry_id, l.collection, l.locale, l.slug, l.slug_path, l.status,
            l.revision_id, l.changeset_id, l.source, l.json_path, l.kind, l.alt,
            s.section_id, s.heading
          from live as l
          left join revision_sections as s on s.site_id = l.site_id
            and s.revision_id = l.revision_id and l.node >= s.node_start and l.node < s.node_end
          where (l.rank, l.id) > (${after.rank}, ${after.id})
          order by l.rank, l.id
          limit ${query.limit}`)
  const counted = await db.all<{ rank: number; n: number }>(
    sql`${live(site, query)} select rank, count(*) as n from live group by rank`,
  )
  const counts = { published: 0, draft: 0, changeset: 0 }
  for (const { rank, n } of counted) counts[STATES[rank] ?? 'changeset'] = n
  return { alt: asset.alt, usages: rows.map(toUsage), counts }
}
