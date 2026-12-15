import { altIn, assetIdsIn, resolveAssetReferences, srcsetOf } from '@hollware/core'
import type { AssetRow } from '../ports.ts'
import type { OperationContext } from './types.ts'

export const cursorOf = (row: { readonly createdAt: string; readonly id: string }) =>
  btoa(`${row.createdAt}|${row.id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function parseCursor(cursor: string | undefined) {
  if (cursor === undefined) return null
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/')
    const [createdAt, id] = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4)).split('|')
    return createdAt !== undefined && id !== undefined ? { createdAt, id } : null
  } catch {
    return null
  }
}

export function assetUrlOf(
  context: Pick<OperationContext, 'media' | 'site'>,
): (id: string) => string {
  const base = context.media?.baseUrl
  return (id) => (base === undefined ? `asset:${id}` : `${base}${context.site.key}/${id}`)
}

export function forReaders<T>(
  context: Pick<OperationContext, 'media' | 'site' | 'view' | 'reader'>,
  value: T,
): T {
  return readsUrls(context) ? resolveAssetReferences(value, assetUrlOf(context)) : value
}

export const readsUrls = (context: Pick<OperationContext, 'view' | 'reader'>) =>
  context.reader === true || context.view === 'published'

export async function imagesNamed(
  context: Pick<OperationContext, 'media' | 'site'>,
  values: readonly unknown[],
): Promise<ReadonlyMap<string, AssetRow>> {
  const media = context.media ?? null
  const ids = assetIdsIn(values)
  if (media === null || ids.length === 0) return new Map()
  const rows = await media.catalog.byIds(context.site.key, ids)
  return new Map(rows.map((row) => [row.id, row]))
}

export function summaryImages(
  context: Pick<OperationContext, 'media' | 'site' | 'view' | 'reader'>,
  frontmatter: unknown,
  images: ReadonlyMap<string, AssetRow>,
  locale: string,
) {
  if (!readsUrls(context)) return {}
  const urlOf = assetUrlOf(context)
  const named = assetIdsIn(frontmatter).flatMap((id) => {
    const row = images.get(id)
    if (row === undefined) return []
    const url = urlOf(id)
    return [
      [
        url,
        {
          width: row.width,
          height: row.height,
          srcset: srcsetOf(url, row),
          alt: altIn(row, locale),
        },
      ] as const,
    ]
  })
  return named.length === 0 ? {} : { images: Object.fromEntries(named) }
}
