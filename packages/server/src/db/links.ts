import { COMARK_VERSION, PIPELINE_VERSION } from '@hollware/core'
import type { ContentStore } from '../ports.ts'
import type { D1Like } from './d1.ts'
import { LISTED, listsOf } from './lists.ts'

const PARSE = `r.pipeline_version||' '||r.comark_version`

const CURRENT = `EXISTS (SELECT 1 FROM entries e JOIN revisions r ON r.site_id=e.site_id AND r.id=e.published_rev WHERE e.site_id=?1 AND e.id=j.value->>0 AND r.id=j.value->>1 AND ${PARSE}=j.value->>4)`

function parsed<Row extends { hrefs: string }>(rows: Row[]) {
  return rows.map((row) => ({ ...row, hrefs: JSON.parse(row.hrefs) as string[] }))
}

export async function unlinked(
  db: D1Like,
  site: string,
  collections: readonly string[],
  routes: string,
  limit: number,
  after = '',
): ReturnType<ContentStore['unlinked']> {
  const { results } = await db
    .prepare(
      `SELECT e.id,e.collection,e.published_rev AS revision,${PARSE} AS pipeline,CASE WHEN ${PARSE}<>?5 THEN r.markdown END AS markdown,(SELECT json_group_array(n.value) FROM json_tree(r.document,'$.nodes') n WHERE n.key='href' AND n.type='text' AND n.path LIKE '%[1]' AND json_extract(r.document,substr(n.path,1,length(n.path) - 3)||'[0]')='a') AS hrefs FROM entries e JOIN revisions r ON r.site_id=e.site_id AND r.id=e.published_rev WHERE +e.site_id=?1 AND e.id>?6 AND e.deleted_at IS NULL AND e.changeset_id IS NULL AND e.collection IN (${LISTED}(?2)) AND NOT EXISTS (SELECT 1 FROM published_links l WHERE l.site_id=e.site_id AND l.entry_id=e.id AND l.revision_id=e.published_rev AND l.routes=?3 AND l.target IS NULL AND l.href=${PARSE}) ORDER BY e.id LIMIT ?4`,
    )
    .bind(
      site,
      JSON.stringify(collections),
      routes,
      limit,
      `${PIPELINE_VERSION} ${COMARK_VERSION}`,
      after,
    )
    .all<{
      id: string
      collection: string
      revision: string
      pipeline: string
      markdown: string | null
      hrefs: string
    }>()
  return parsed(results)
}

export async function recordLinks(
  db: D1Like,
  site: string,
  routes: string,
  read: Parameters<ContentStore['recordLinks']>[2],
  now: string,
): Promise<void> {
  const rows = listsOf(
    read.flatMap(({ id, revision, pipeline, links }) =>
      [{ target: null, href: pipeline }, ...links].map(({ target, href }) =>
        JSON.stringify([id, revision, target, href, pipeline]),
      ),
    ),
  )
  const stale = new Date(Date.parse(now) - 86_400_000).toISOString()
  await db.batch([
    ...rows.map((list) =>
      db
        .prepare(
          `DELETE FROM published_links WHERE site_id=?1 AND routes<>?2 AND created_at<?3 AND entry_id IN (SELECT j.value->>0 FROM json_each(?4) j)`,
        )
        .bind(site, routes, stale, list),
    ),
    ...rows.map((list) =>
      db
        .prepare(
          `DELETE FROM published_links WHERE site_id=?1 AND routes=?2 AND entry_id IN (SELECT j.value->>0 FROM json_each(?3) j WHERE ${CURRENT})`,
        )
        .bind(site, routes, list),
    ),
    ...rows.map((list) =>
      db
        .prepare(
          `INSERT INTO published_links (id,site_id,entry_id,revision_id,routes,target,href,created_at,updated_at) SELECT 'pln_'||lower(hex(randomblob(13))),?1,j.value->>0,j.value->>1,?2,j.value->>2,j.value->>3,?3,?3 FROM json_each(?4) j WHERE ${CURRENT}`,
        )
        .bind(site, routes, now, list),
    ),
  ])
}

export async function linksTo(
  db: D1Like,
  site: string,
  query: Parameters<ContentStore['linksTo']>[1],
): ReturnType<ContentStore['linksTo']> {
  const [keys = '[]', ...more] = listsOf(query.keys)
  const [to = '[]', ...rest] = listsOf(query.to)
  const [dropped = '[]', ...extra] = listsOf(query.dropped ?? [])
  const pairs = [
    [keys, to, dropped],
    ...more.map((one) => [one, '[]', '[]']),
    ...rest.map((one) => ['[]', one, '[]']),
    ...extra.map((one) => ['[]', '[]', one]),
  ]
  const found = new Map<
    string,
    { id: string; collection: string; locale: string; hrefs: string[] }
  >()
  for (const [named, reached, removed] of pairs) {
    const { results } = await db
      .prepare(
        `WITH t (target) AS (SELECT value FROM json_each(?3) UNION SELECT d.collection||'/'||d.locale||'/'||v.value FROM redirects d, json_each(json_array(d.from_slug,d.from_path)) v WHERE d.site_id=?1 AND d.entry_id IN (${LISTED}(?4)) UNION SELECT d.collection||'/'||d.locale||'/'||v.value FROM redirects d, json_each(json_array(d.from_slug,d.from_path)) v WHERE ?7<>'[]' AND d.site_id=?1 AND (d.collection||'/'||d.locale||'/slug:'||d.from_slug IN (SELECT value FROM json_each(?7)) OR d.collection||'/'||d.locale||'/path:'||d.from_path IN (SELECT value FROM json_each(?7)))) SELECT l.entry_id AS id,e.collection,e.locale,json_group_array(l.href) AS hrefs FROM t CROSS JOIN published_links l CROSS JOIN entries e WHERE l.site_id=?1 AND l.target=t.target AND l.routes=?2 AND +l.entry_id>?5 AND e.id=l.entry_id AND e.site_id=l.site_id AND e.published_rev=l.revision_id GROUP BY l.entry_id ORDER BY l.entry_id LIMIT ?6`,
      )
      .bind(site, query.routes, named, reached, query.after, query.limit, removed)
      .all<{ id: string; collection: string; locale: string; hrefs: string }>()
    for (const row of parsed(results)) {
      const held = found.get(row.id)
      found.set(row.id, held === undefined ? row : { ...held, hrefs: held.hrefs.concat(row.hrefs) })
    }
  }
  return [...found.values()]
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, query.limit)
}

export async function linksIn(
  db: D1Like,
  site: string,
  query: Parameters<ContentStore['linksIn']>[1],
): ReturnType<ContentStore['linksIn']> {
  const { results } = await db
    .prepare(
      `SELECT e.id,e.collection,e.locale,json_group_array(l.href) AS hrefs FROM entries e JOIN published_links l ON l.site_id=e.site_id AND l.entry_id=e.id AND l.revision_id=e.published_rev WHERE e.site_id=?1 AND e.deleted_at IS NULL AND e.collection IN (${LISTED}(?2)) AND l.routes=?3 AND l.target IS NOT NULL AND e.id>?4 GROUP BY e.id ORDER BY e.id LIMIT ?5`,
    )
    .bind(site, JSON.stringify(query.collections), query.routes, query.after, query.limit)
    .all<{ id: string; collection: string; locale: string; hrefs: string }>()
  return parsed(results)
}
