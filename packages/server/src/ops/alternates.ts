import type { ContentVersionAlternate, ResolvedCollection } from '@hollware/core'
import type { AlternatesQuery } from '../ports.ts'
import { entryPath } from './event.ts'
import type { OperationContext } from './types.ts'

export async function alternatesOf(
  context: Pick<OperationContext, 'site' | 'store'>,
  collection: ResolvedCollection,
  locale: string,
  page: AlternatesQuery['page'],
): Promise<ContentVersionAlternate[]> {
  const site = context.site
  const family = site.families.get(collection.edition?.family ?? '')
  const others = (family?.versions ?? []).flatMap((name) => {
    const other = site.collections.get(name)
    const edition = other?.edition
    return name !== collection.name &&
      other !== undefined &&
      edition?.visibility === 'public' &&
      edition.state === 'ready'
      ? [{ name, other, edition }]
      : []
  })
  if (others.length === 0) return []
  const pages = await context.store.alternatesOf(site.key, {
    collections: others.map(({ name }) => name),
    locale,
    page,
  })
  return others.flatMap(({ name, other, edition }) => {
    const found = pages.find((one) => one.collection === name)
    if (found === undefined) return []
    const path = entryPath(other, locale, found.slugPath)
    return [
      {
        contentVersion: edition.key,
        label: edition.label[locale] ?? edition.key,
        path,
        url: path === null || site.url === null ? null : `${site.url}${path}`,
      },
    ]
  })
}

export async function versionOf(
  context: Pick<OperationContext, 'site' | 'store'>,
  collection: ResolvedCollection,
  locale: string,
  entryId: string,
) {
  return {
    indexing: collection.edition?.indexing ?? 'index',
    alternates: await alternatesOf(context, collection, locale, { entryId }),
  }
}
