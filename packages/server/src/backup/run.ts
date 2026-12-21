import type { ResolvedSite } from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import { widthsOf } from '../media/cloudflare.ts'
import { entryPath } from '../ops/event.ts'
import type { Backups } from '../ports.ts'

export const BACKUP_HOUR_UTC = 3

export interface BackupBucket {
  head(key: string): Promise<unknown>
  put(
    key: string,
    value: string,
    options: { readonly httpMetadata: { readonly contentType: string } },
  ): Promise<unknown>
  list(options: { readonly prefix: string; readonly cursor?: string }): Promise<{
    readonly objects: readonly {
      readonly key: string
      readonly size: number
      readonly uploaded: Date
    }[]
    readonly truncated: boolean
    readonly cursor?: string
  }>
  delete(keys: string | string[]): Promise<unknown>
}

export interface BackupEntry {
  readonly id: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly slugPath: string
  readonly position: number | null
  readonly status: string
  readonly translationGroup: string | null
  readonly deletedAt: string | null
  readonly markdown: string
  readonly published: string | null
}

export interface BackupRedirect {
  readonly collection: string
  readonly locale: string
  readonly from: string
  readonly to: string
  readonly fromPath: string | null
  readonly toPath: string | null
  readonly entryId: string
}

export interface BackupAsset {
  readonly id: string
  readonly sha256: string
  readonly format: string
  readonly width: number | null
  readonly height: number | null
  readonly bytes: number
  readonly widths: readonly number[]
  readonly originalFormat: string
  readonly originalBytes: number
  readonly alt: string
  readonly alts: Readonly<Record<string, string>>
  readonly filename: string
  readonly createdAt: string
}

export interface BackupChangesetItem {
  readonly entryId: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly slugPath: string
  readonly born: boolean
  readonly unpublish: boolean
  readonly markdown: string | null
}

export interface BackupChangeset {
  readonly id: string
  readonly title: string
  readonly items: readonly BackupChangesetItem[]
}

export interface Backup {
  readonly hollware: 'backup/2'
  readonly site: string
  readonly at: string
  readonly definition: unknown
  readonly entries: readonly BackupEntry[]
  readonly redirects: readonly BackupRedirect[]
  readonly assets: readonly BackupAsset[]
  readonly changesets: readonly BackupChangeset[]
}

export const backupBucketOf = <Bucket>(env: {
  readonly BACKUPS?: Bucket
  readonly MEDIA?: Bucket
}): Bucket | undefined => env.BACKUPS ?? env.MEDIA

export const backupScope = (site: string, created: string) => `${site}@${created}`
export const backupKey = (site: string, date: string) => `backups/${site}/${date}.json`

export async function listBackups(
  bucket: BackupBucket,
  site: string,
): Promise<{ readonly date: string; readonly bytes: number }[]> {
  const found: { date: string; bytes: number }[] = []
  let cursor: string | undefined
  do {
    const page = await bucket.list({
      prefix: `backups/${site}/`,
      ...(cursor === undefined ? {} : { cursor }),
    })
    for (const object of page.objects) {
      const date = /\/(\d{4}-\d{2}-\d{2})\.json$/.exec(object.key)?.[1]
      if (date !== undefined) found.push({ date, bytes: object.size })
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor !== undefined)
  return found.sort((a, b) => b.date.localeCompare(a.date))
}

export const backupsIn = (bucket: BackupBucket, created: string): Backups => ({
  list: (site) => listBackups(bucket, backupScope(site, created)),
})

export function backupsOf(
  created: string | undefined,
  env: {
    readonly BACKUPS?: BackupBucket
    readonly MEDIA?: BackupBucket
  },
): Backups | null {
  const bucket = backupBucketOf(env)
  return bucket === undefined || created === undefined ? null : backupsIn(bucket, created)
}

async function dropOld(
  bucket: BackupBucket,
  site: string,
  retentionDays: number,
  now: Date,
  stillHeld: () => Promise<boolean>,
): Promise<void> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString().slice(0, 10)
  const old = (await listBackups(bucket, site)).filter((backup) => backup.date < cutoff)
  if (old.length > 0 && (await stillHeld()))
    await bucket.delete(old.map((backup) => backupKey(site, backup.date)))
}

export async function backUpSite(
  db: D1Like,
  bucket: BackupBucket,
  site: Pick<ResolvedSite, 'key' | 'backups' | 'collections'>,
  now: Date,
  stillHeld: () => Promise<boolean>,
  created: string,
): Promise<'made' | 'not_yet' | 'done' | 'off'> {
  const scope = backupScope(site.key, created)
  if (!site.backups.enabled) {
    if (now.getUTCHours() === BACKUP_HOUR_UTC && now.getUTCMinutes() < 5) {
      await dropOld(bucket, scope, site.backups.retentionDays, now, stillHeld)
    }
    return 'off'
  }
  return backUp(db, bucket, site, now, stillHeld, scope)
}

async function redirectsOf(
  db: D1Like,
  site: Pick<ResolvedSite, 'key' | 'collections'>,
): Promise<BackupRedirect[]> {
  const { results } = await db
    .prepare(
      `SELECT r.collection AS collection, r.locale AS locale, r.from_slug AS "from", r.from_path AS fromSlugPath, e.slug AS "to", e.slug_path AS toSlugPath, e.collection AS toCollection, e.locale AS toLocale, r.entry_id AS entryId
         FROM redirects AS r JOIN entries AS e ON e.id = r.entry_id AND e.site_id = r.site_id
        WHERE r.site_id = ?1
        ORDER BY r.collection, r.locale, r.from_path`,
    )
    .bind(site.key)
    .all<
      Omit<BackupRedirect, 'fromPath' | 'toPath'> & {
        readonly fromSlugPath: string
        readonly toSlugPath: string
        readonly toCollection: string
        readonly toLocale: string
      }
    >()
  return results.map(({ fromSlugPath, toSlugPath, toCollection, toLocale, ...redirect }) => {
    const path = (name: string, locale: string, slugPath: string) => {
      const collection = site.collections.get(name)
      return collection === undefined ? null : entryPath(collection, locale, slugPath)
    }
    return {
      ...redirect,
      fromPath: path(redirect.collection, redirect.locale, fromSlugPath),
      toPath: path(toCollection, toLocale, toSlugPath),
    }
  })
}

async function assetsOf(db: D1Like, site: string): Promise<BackupAsset[]> {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.sha256, a.format, a.width, a.height, a.bytes, a.widths,
              a.original_format AS originalFormat, a.original_bytes AS originalBytes, a.alt,
              (SELECT json_group_object(l.locale, l.alt) FROM asset_alts AS l
                WHERE l.site_id = a.site_id AND l.asset_id = a.id) AS alts,
              a.filename, a.created_at AS createdAt
         FROM assets AS a WHERE a.site_id = ?1 ORDER BY a.created_at, a.id`,
    )
    .bind(site)
    .all<
      Omit<BackupAsset, 'widths' | 'alts'> & { readonly widths: string; readonly alts: string }
    >()
  return results.map((asset) => ({
    ...asset,
    widths: widthsOf(asset.widths),
    alts: JSON.parse(asset.alts) as Record<string, string>,
  }))
}

async function changesetsOf(db: D1Like, site: string): Promise<BackupChangeset[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id AS id, c.title AS title, i.entry_id AS entryId, e.collection AS collection, e.locale AS locale,
              coalesce(i.slug, e.slug) AS slug, coalesce(i.slug_path, e.slug_path) AS slugPath,
              e.changeset_id IS NOT NULL AS born, i.unpublish AS unpublish, r.markdown AS markdown
         FROM changesets AS c
         JOIN changeset_items AS i ON i.changeset_id = c.id AND i.site_id = c.site_id
         JOIN entries AS e ON e.id = i.entry_id AND e.site_id = i.site_id
         LEFT JOIN revisions AS r ON r.id = i.revision_id AND r.site_id = i.site_id
        WHERE c.site_id = ?1 AND c.status = 'open'
        ORDER BY c.created_at, c.id, e.collection, e.locale, slugPath`,
    )
    .bind(site)
    .all<BackupChangesetItem & { readonly id: string; readonly title: string }>()
  const changesets = new Map<string, BackupChangeset & { items: BackupChangesetItem[] }>()
  for (const { id, title, born, unpublish, ...item } of results) {
    const changeset = changesets.get(id) ?? { id, title, items: [] }
    changeset.items.push({ ...item, born: Boolean(born), unpublish: Boolean(unpublish) })
    changesets.set(id, changeset)
  }
  return [...changesets.values()]
}

async function backUp(
  db: D1Like,
  bucket: BackupBucket,
  resolved: Pick<ResolvedSite, 'key' | 'backups' | 'collections'>,
  now: Date,
  stillHeld: () => Promise<boolean>,
  scope: string,
): Promise<'made' | 'not_yet' | 'done'> {
  if (now.getUTCHours() < BACKUP_HOUR_UTC) return 'not_yet'
  const site = resolved.key
  const date = now.toISOString().slice(0, 10)
  const key = backupKey(scope, date)
  if ((await bucket.head(key)) !== null) return 'done'
  const row = await db
    .prepare('SELECT definition FROM sites WHERE id = ?1')
    .bind(site)
    .first<{ definition: string | null }>()
  const { results } = await db
    .prepare(
      `SELECT e.id AS id, e.collection AS collection, e.locale AS locale, e.slug AS slug,
              e.slug_path AS slugPath, e.position AS position, e.status AS status, e.translation_group AS translationGroup, e.deleted_at AS deletedAt,
              h.markdown AS markdown,
              CASE WHEN e.published_rev IS NOT NULL AND e.published_rev <> e.head_rev
                   THEN (SELECT p.markdown FROM revisions AS p WHERE p.id = e.published_rev AND p.site_id = e.site_id)
                   ELSE NULL END AS published
         FROM entries AS e JOIN revisions AS h ON h.id = e.head_rev AND h.site_id = e.site_id
        WHERE e.site_id = ?1 AND e.changeset_id IS NULL
        ORDER BY e.collection, e.locale, e.slug_path`,
    )
    .bind(site)
    .all<BackupEntry>()
  const backup: Backup = {
    hollware: 'backup/2',
    site,
    at: now.toISOString(),
    definition: row?.definition === null || row === null ? null : JSON.parse(row.definition),
    entries: results,
    redirects: await redirectsOf(db, resolved),
    assets: await assetsOf(db, site),
    changesets: await changesetsOf(db, site),
  }
  if (!(await stillHeld())) return 'not_yet'
  await bucket.put(key, JSON.stringify(backup), {
    httpMetadata: { contentType: 'application/json' },
  })
  await dropOld(bucket, scope, resolved.backups.retentionDays, now, stillHeld)
  return 'made'
}
