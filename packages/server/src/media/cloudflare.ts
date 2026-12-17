import { newId, type Conversion } from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import { chunk } from '../db/chunks.ts'
import { LISTED } from '../db/lists.ts'
import type {
  AssetCatalog,
  AssetFiles,
  AssetRow,
  ImageConverter,
  ImageInfo,
  Media,
  UploadCatalog,
  UploadRow,
} from '../ports.ts'

const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> => new Blob([bytes]).stream()

const hex = (digest: ArrayBuffer) =>
  [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

function partOf(range: R2Range | undefined, size: number) {
  if (range === undefined) return null
  if ('suffix' in range && range.suffix !== undefined) {
    const length = Math.min(range.suffix, size)
    return { offset: size - length, length }
  }
  const offset = 'offset' in range && range.offset !== undefined ? range.offset : 0
  const length = 'length' in range && range.length !== undefined ? range.length : size - offset
  return { offset, length }
}

export function r2Files(bucket: R2Bucket): AssetFiles {
  const putStream = async (
    key: string,
    body: ReadableStream<Uint8Array>,
    length: number,
    contentType: string,
  ) => {
    const fixed = new FixedLengthStream(length)
    const [piped, put] = await Promise.allSettled([
      body.pipeTo(fixed.writable),
      bucket.put(key, fixed.readable, { httpMetadata: { contentType } }),
    ])
    if (put.status === 'rejected') throw put.reason
    if (piped.status === 'rejected') throw piped.reason
  }
  return {
    async put(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } })
    },
    async get(key, range) {
      const object = range === undefined ? await bucket.get(key) : await bucket.get(key, { range })
      if (object === null) return null
      return {
        body: object.body,
        contentType: object.httpMetadata?.contentType ?? 'application/octet-stream',
        size: object.size,
        range: range === undefined ? null : partOf(object.range, object.size),
      }
    },
    putStream,
    async head(key, length) {
      const object = await bucket.get(key, { range: { offset: 0, length } })
      return object === null ? null : new Uint8Array(await object.arrayBuffer())
    },
    async sha256(key) {
      const object = await bucket.get(key)
      if (object === null) return null
      const digest = new crypto.DigestStream('SHA-256')
      await object.body.pipeTo(digest)
      return hex(await digest.digest)
    },
    async copy(from, to, contentType) {
      const object = await bucket.get(from)
      if (object === null) throw new Error(`No file at ${from} to copy`)
      await putStream(to, object.body, object.size, contentType)
    },
    async delete(key) {
      await bucket.delete(key)
    },
    async startParts(key) {
      return (await bucket.createMultipartUpload(key)).uploadId
    },
    async putPart(key, multipartId, part, body, length) {
      const fixed = new FixedLengthStream(length)
      const upload = bucket.resumeMultipartUpload(key, multipartId)
      const [piped, put] = await Promise.allSettled([
        body.pipeTo(fixed.writable),
        upload.uploadPart(part, fixed.readable),
      ])
      if (put.status === 'rejected') throw put.reason
      if (piped.status === 'rejected') throw piped.reason
      return put.value.etag
    },
    async finishParts(key, multipartId, parts) {
      await bucket
        .resumeMultipartUpload(key, multipartId)
        .complete(parts.map(({ part, etag }) => ({ partNumber: part, etag })))
    },
    async abortParts(key, multipartId) {
      await bucket.resumeMultipartUpload(key, multipartId).abort()
    },
  }
}

export interface ImagesLike {
  info(stream: ReadableStream<Uint8Array>): Promise<unknown>
  input(stream: ReadableStream<Uint8Array>): TransformerLike
}

interface TransformerLike {
  transform(transform: { width: number; fit: 'scale-down' }): TransformerLike
  output(options: {
    format: 'image/webp' | 'image/avif'
    quality: number
    anim: boolean
  }): Promise<{ image(): ReadableStream<Uint8Array>; contentType(): string }>
}

export function imagesConverter(images: ImagesLike): ImageConverter {
  return {
    async info(bytes): Promise<ImageInfo> {
      const info = await images.info(streamOf(bytes))
      if (typeof info !== 'object' || info === null) throw new Error('Images answered no info')
      const format = Reflect.get(info, 'format')
      if (format === 'image/svg+xml') return { format }
      const width = Reflect.get(info, 'width')
      const height = Reflect.get(info, 'height')
      if (typeof format !== 'string' || typeof width !== 'number' || typeof height !== 'number') {
        throw new Error('Images answered an info without format, width and height')
      }
      return { format, width, height }
    },
    async convert(bytes, conversion: Conversion) {
      let transformer = images.input(streamOf(bytes))
      if (conversion.width !== undefined) {
        transformer = transformer.transform({ width: conversion.width, fit: 'scale-down' })
      }
      const result = await transformer.output({
        format: conversion.format,
        quality: conversion.quality,
        anim: conversion.anim,
      })
      const converted = new Uint8Array(await new Response(result.image()).arrayBuffer())
      return { bytes: converted, format: result.contentType() }
    },
  }
}

interface Row {
  readonly id: string
  readonly site_id: string
  readonly sha256: string
  readonly format: string
  readonly width: number | null
  readonly height: number | null
  readonly bytes: number
  readonly widths: string
  readonly original_format: string
  readonly original_bytes: number
  readonly alt: string
  readonly alts?: string
  readonly filename: string
  readonly created_by: string
  readonly created_at: string
}

const SELECT_ASSETS = `SELECT a.*, (SELECT json_group_object(l.locale, l.alt) FROM asset_alts AS l
    WHERE l.site_id = a.site_id AND l.asset_id = a.id) AS alts FROM assets AS a`

function stringsOf(text: string | undefined): Record<string, string> {
  const parsed: unknown = JSON.parse(text ?? '{}')
  if (typeof parsed !== 'object' || parsed === null) return {}
  return Object.fromEntries(
    Object.entries(parsed).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
  )
}

export function widthsOf(text: string): number[] {
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed)
      ? parsed.filter((width): width is number => Number.isSafeInteger(width) && width > 0)
      : []
  } catch {
    return []
  }
}

const rowOf = (row: Row): AssetRow => ({
  id: row.id,
  site: row.site_id,
  sha256: row.sha256,
  format: row.format,
  width: row.width,
  height: row.height,
  bytes: row.bytes,
  widths: widthsOf(row.widths),
  originalFormat: row.original_format,
  originalBytes: row.original_bytes,
  alt: row.alt,
  alts: stringsOf(row.alts),
  filename: row.filename,
  createdBy: row.created_by,
  createdAt: row.created_at,
})

const ASSETS_AN_ANSWER = 90

export function d1Catalog(db: D1Like): AssetCatalog {
  const byId = async (site: string, id: string) => {
    const row = await db
      .prepare(`${SELECT_ASSETS} WHERE a.site_id = ? AND a.id = ?`)
      .bind(site, id)
      .first<Row>()
    return row === null ? null : rowOf(row)
  }
  return {
    byId,
    async byIds(site, ids) {
      const rows: AssetRow[] = []
      for (const some of chunk(ids, ASSETS_AN_ANSWER)) {
        const { results } = await db
          .prepare(`${SELECT_ASSETS} WHERE a.site_id = ? AND a.id IN (${LISTED}(?))`)
          .bind(site, JSON.stringify(some))
          .all<Row>()
        rows.push(...results.map(rowOf))
      }
      return rows
    },
    async updateAlt(site, id, alt, locale) {
      const at = new Date().toISOString()
      await (
        locale === null
          ? db
              .prepare('UPDATE assets SET alt = ?3, updated_at = ?4 WHERE site_id = ?1 AND id = ?2')
              .bind(site, id, alt, at)
          : db
              .prepare(
                `INSERT INTO asset_alts (id, site_id, asset_id, locale, alt, created_at, updated_at)
               SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6
                WHERE EXISTS (SELECT 1 FROM assets WHERE site_id = ?2 AND id = ?3)
               ON CONFLICT (site_id, asset_id, locale) DO UPDATE SET alt = excluded.alt,
                 updated_at = excluded.updated_at`,
              )
              .bind(newId('aal'), site, id, locale, alt, at)
      ).run()
      return byId(site, id)
    },
    async bySha256(site, sha256) {
      const row = await db
        .prepare(`${SELECT_ASSETS} WHERE a.site_id = ? AND a.sha256 = ?`)
        .bind(site, sha256)
        .first<Row>()
      return row === null ? null : rowOf(row)
    },
    async insert(asset) {
      const written = await db
        .prepare(
          `INSERT INTO assets (id, site_id, sha256, format, width, height, bytes, widths,
             original_format, original_bytes, alt, filename, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (site_id, sha256) DO NOTHING
           RETURNING *`,
        )
        .bind(
          asset.id,
          asset.site,
          asset.sha256,
          asset.format,
          asset.width,
          asset.height,
          asset.bytes,
          JSON.stringify(asset.widths),
          asset.originalFormat,
          asset.originalBytes,
          asset.alt,
          asset.filename,
          asset.createdBy,
          asset.createdAt,
          asset.createdAt,
        )
        .first<Row>()
      if (written !== null) return { row: rowOf(written), created: true }
      const existing = await db
        .prepare('SELECT * FROM assets WHERE site_id = ? AND sha256 = ?')
        .bind(asset.site, asset.sha256)
        .first<Row>()
      if (existing === null) throw new Error(`No asset of ${asset.sha256} after a conflict`)
      return { row: rowOf(existing), created: false }
    },
    async list(site, limit, cursor) {
      const statement =
        cursor === null
          ? db
              .prepare(
                `${SELECT_ASSETS} WHERE a.site_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
              )
              .bind(site, limit)
          : db
              .prepare(
                `${SELECT_ASSETS} WHERE a.site_id = ? AND (a.created_at, a.id) < (?, ?)
                 ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
              )
              .bind(site, cursor.createdAt, cursor.id, limit)
      const { results } = await statement.all<Row>()
      return results.map(rowOf)
    },
  }
}

interface UploadRecord {
  readonly id: string
  readonly site_id: string
  readonly key: string
  readonly multipart_id: string
  readonly filename: string
  readonly alt: string
  readonly bytes: number
  readonly part_bytes: number
  readonly created_by: string
  readonly expires_at: string
  readonly claimed_at: string | null
  readonly created_at: string
  readonly token_hash: string | null
  readonly sha256: string | null
  readonly etags: string
}

const uploadOf = (row: UploadRecord): UploadRow => ({
  id: row.id,
  site: row.site_id,
  key: row.key,
  multipartId: row.multipart_id,
  filename: row.filename,
  alt: row.alt,
  bytes: row.bytes,
  partBytes: row.part_bytes,
  createdBy: row.created_by,
  expiresAt: row.expires_at,
  claimedAt: row.claimed_at,
  createdAt: row.created_at,
  tokenHash: row.token_hash,
  sha256: row.sha256,
  etags: stringsOf(row.etags),
})

export function d1Uploads(db: D1Like): UploadCatalog {
  return {
    async insert(upload, most) {
      const result = await db
        .prepare(
          `INSERT INTO uploads (id, site_id, key, multipart_id, filename, alt, bytes, part_bytes,
             created_by, expires_at, created_at, updated_at, token_hash, sha256)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?13, ?14
            WHERE (SELECT count(*) FROM uploads
                    WHERE site_id = ?2 AND created_by = ?9 AND expires_at > ?11) < ?12`,
        )
        .bind(
          upload.id,
          upload.site,
          upload.key,
          upload.multipartId,
          upload.filename,
          upload.alt,
          upload.bytes,
          upload.partBytes,
          upload.createdBy,
          upload.expiresAt,
          upload.createdAt,
          most,
          upload.tokenHash,
          upload.sha256,
        )
        .run()
      return result.meta.changes === 1
    },
    async recordEtag(site, id, part, etag) {
      const result = await db
        .prepare(
          `UPDATE uploads SET etags = json_set(etags, '$."' || ?3 || '"', ?4), updated_at = ?5
            WHERE site_id = ?1 AND id = ?2 AND claimed_at IS NULL`,
        )
        .bind(site, id, String(part), etag, new Date().toISOString())
        .run()
      return result.meta.changes === 1
    },
    async byId(site, id) {
      const row = await db
        .prepare('SELECT * FROM uploads WHERE site_id = ? AND id = ?')
        .bind(site, id)
        .first<UploadRecord>()
      return row === null ? null : uploadOf(row)
    },
    async claim(site, id, at) {
      const result = await db
        .prepare(
          'UPDATE uploads SET claimed_at = ?3, updated_at = ?3 WHERE site_id = ?1 AND id = ?2 AND claimed_at IS NULL',
        )
        .bind(site, id, at)
        .run()
      return result.meta.changes === 1
    },
    async release(site, id) {
      await db
        .prepare('UPDATE uploads SET claimed_at = NULL WHERE site_id = ? AND id = ?')
        .bind(site, id)
        .run()
    },
    async delete(site, id) {
      await db.prepare('DELETE FROM uploads WHERE site_id = ? AND id = ?').bind(site, id).run()
    },
    async expired(site, now, stale) {
      const { results } = await db
        .prepare(
          `SELECT * FROM uploads
            WHERE site_id = ?1 AND expires_at <= ?2 AND (claimed_at IS NULL OR claimed_at <= ?3)
            LIMIT 50`,
        )
        .bind(site, now, stale)
        .all<UploadRecord>()
      return results.map(uploadOf)
    },
  }
}

export interface MediaEnv {
  readonly HOLLWARE_PUBLIC_URL?: string
  readonly MEDIA?: R2Bucket
  readonly IMAGES?: ImagesBinding
}

export function mediaOfEnv(env: MediaEnv, db: D1Like): Media | null {
  if (env.MEDIA === undefined || env.HOLLWARE_PUBLIC_URL === undefined) return null
  return {
    files: r2Files(env.MEDIA),
    images: env.IMAGES === undefined ? null : imagesConverter(env.IMAGES),
    catalog: d1Catalog(db),
    uploads: d1Uploads(db),
    baseUrl: `${env.HOLLWARE_PUBLIC_URL.replace(/\/$/, '')}/assets/`,
    download: (url) => fetch(url, { redirect: 'manual', headers: { accept: 'image/*' } }),
  }
}
