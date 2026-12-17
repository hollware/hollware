import {
  HollwareError,
  type ResolvedCollection,
  type ResolvedEdition,
  type ResolvedSite,
} from '@hollware/core'
import type { StoredEntry } from '../ports.ts'
import { isForReaders } from './readers.ts'
import type { OperationContext } from './types.ts'

type Reading = Pick<OperationContext, 'site' | 'reader' | 'view'>

const NAME_LIMIT = 60

function namesOf(site: ResolvedSite): string[] {
  const told = [...site.collections.values()].filter(
    ({ edition }) =>
      !isForReaders(site) ||
      edition === null ||
      (edition.visibility === 'public' && edition.state === 'ready'),
  )
  return [...new Set(told.map(({ name, edition }) => edition?.family ?? name))]
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff
}

function shown(name: string): string {
  if (name.length <= NAME_LIMIT) return JSON.stringify(name)
  const head = name.slice(0, NAME_LIMIT)
  const cut = isHighSurrogate(head.charCodeAt(NAME_LIMIT - 1)) ? head.slice(0, -1) : head
  return JSON.stringify(`${cut}…`)
}

export function hidden(edition: ResolvedEdition | null): boolean {
  return edition !== null && edition.state !== 'ready'
}

export function listed(
  context: Pick<OperationContext, 'reader' | 'view'>,
  edition: ResolvedEdition | null,
): boolean {
  if (hidden(edition)) return false
  const told = context.reader === true && context.view === 'published'
  return !told || edition === null || edition.visibility === 'public'
}

export function seen<View extends { readonly entry: Pick<StoredEntry, 'collection' | 'locale'> }>(
  context: Reading,
  views: readonly (View | null)[],
  from?: string,
): View[] {
  return views.filter((view): view is View => {
    if (view === null || !context.site.locales.includes(view.entry.locale)) return false
    const collection = context.site.collections.get(view.entry.collection)
    if (collection === undefined) return false
    return collection.name === from || listed(context, collection.edition)
  })
}

export function requireCollection(site: ResolvedSite, name: string): ResolvedCollection {
  const collection = site.collections.get(name)
  if (collection !== undefined) return collection
  throw new HollwareError(
    'unknown_collection',
    `The site has no collection ${shown(name)}.`,
    `Use one of its collections: ${namesOf(site).join(', ')}. describe_site lists them with their schemas.`,
  )
}

export function requireLocale(site: ResolvedSite, locale: string): void {
  if (site.locales.includes(locale)) return
  throw new HollwareError(
    'unknown_locale',
    `The site has no locale ${shown(locale)}.`,
    `Use one of its locales: ${site.locales.join(', ')}.`,
  )
}

export function fallbacksOf(
  context: { readonly site: ResolvedSite; readonly reader?: boolean },
  locale: string,
  asked: boolean | undefined,
): readonly string[] {
  return (asked ?? context.reader === true) ? (context.site.localeFallbacks.get(locale) ?? []) : []
}

export function collectionOfEntry(site: ResolvedSite, entry: StoredEntry): ResolvedCollection {
  const collection = site.collections.get(entry.collection)
  if (collection !== undefined) return collection
  throw new HollwareError(
    'unknown_collection',
    `The entry ${entry.id} belongs to the collection ${shown(entry.collection)}, which the config of the site no longer declares.`,
    `Ask an owner of the site to add the collection ${shown(entry.collection)} again, with set_collection or in the admin: the entry and its revisions are kept.`,
  )
}
