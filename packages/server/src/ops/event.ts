import {
  EVERY_LOCALE,
  listTag,
  newId,
  tagsOfChange,
  tagsOfSiteChange,
  type EntryEvent,
  type HollwareEvent,
  type ResolvedCollection,
  type ResolvedSite,
  type SiteEvent,
} from '@hollware/core'
import * as z from 'zod'
import type { OutboxEvent, StoredEntry } from '../ports.ts'

export type EntryEventKind = EntryEvent['kind']
export type EventKind = HollwareEvent['kind']

export type EventPayload = HollwareEvent
export type EntryEventPayload = EntryEvent
export type SiteEventPayload = SiteEvent

export function entryPath(
  collection: ResolvedCollection,
  locale: string,
  slugPath: string,
): string | null {
  const route = collection.routes[locale]
  return route === undefined ? null : route.replace(/:slug(?![A-Za-z0-9_])/, () => slugPath)
}

export function eventFor(input: {
  readonly kind: EntryEventKind
  readonly site: ResolvedSite
  readonly collection: ResolvedCollection
  readonly entry: Pick<
    StoredEntry,
    'id' | 'collection' | 'locale' | 'slug' | 'translationGroup' | 'publishedGroup'
  >
  readonly slugPath: string
  readonly at: string
}): OutboxEvent {
  const id = newId('evt')
  const path = entryPath(input.collection, input.entry.locale, input.slugPath)
  const edition = input.collection.edition
  const { id: entryId, locale, slug, publishedGroup } = input.entry
  const entry = {
    id: entryId,
    collection: edition?.family ?? input.entry.collection,
    locale,
    slug,
    translationGroup:
      input.kind === 'entry.unpublished' ? publishedGroup : input.entry.translationGroup,
    ...(edition === null ? {} : { contentVersion: edition.key }),
  }
  const unserved =
    edition !== null && (edition.visibility === 'private' || edition.state !== 'ready')
  const payload: EntryEventPayload = {
    id,
    kind: input.kind,
    site: input.site.key,
    at: input.at,
    entry,
    path,
    url: path === null || input.site.url === null || unserved ? null : `${input.site.url}${path}`,
    listed:
      input.site.locales.includes(input.entry.locale) &&
      (edition === null || (edition.visibility === 'public' && edition.state === 'ready')),
    cacheTags: [
      ...new Set([
        ...tagsOfChange(entry),
        ...tagsOfChange({ ...entry, translationGroup: publishedGroup }),
      ]),
    ],
  }
  return { id, payload: JSON.stringify(payload) }
}

const named = z.looseObject({
  collections: z.record(z.string(), z.unknown()).default({}),
  locales: z.array(z.string()).default([]),
  contentVersions: z
    .record(
      z.string(),
      z.looseObject({ versions: z.record(z.string(), z.looseObject({ key: z.string() })) }),
    )
    .default({}),
})

function namedIn(definitions: readonly unknown[]) {
  const read = definitions.map((definition) => named.parse(definition))
  const versions = new Map(
    read.flatMap(({ contentVersions }) =>
      Object.entries(contentVersions).flatMap(([family, { versions: all }]) =>
        Object.values(all).map(({ key }) => [`${family}@${key}`, { family, key }] as const),
      ),
    ),
  )
  const unique = (all: readonly string[]) => [...new Set(all)]
  return {
    collections: unique(
      read.flatMap((one) => Object.keys(one.collections).map((name) => name.split('@')[0] ?? name)),
    ),
    locales: unique(read.flatMap((one) => one.locales)),
    versions: [...versions.values()],
  }
}

export function siteEventFor(input: {
  readonly site: string
  readonly at: string
  readonly definitions: readonly unknown[]
}): OutboxEvent {
  const id = newId('evt')
  const { collections, locales, versions } = namedIn(input.definitions)
  const payload: SiteEventPayload = {
    id,
    kind: 'site.changed',
    site: input.site,
    at: input.at,
    cacheTags: [
      ...tagsOfSiteChange(collections, locales),
      ...versions.flatMap(({ family, key }) =>
        [...locales, EVERY_LOCALE].map((locale) => listTag(family, locale, key)),
      ),
    ],
  }
  return { id, payload: JSON.stringify(payload) }
}
