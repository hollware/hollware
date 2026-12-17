import {
  newId,
  tagsOfChange,
  tagsOfSiteChange,
  type EntryEvent,
  type HollwareEvent,
  type ResolvedCollection,
  type ResolvedSite,
  type SiteEvent,
} from '@hollware/core'
import type { OutboxEvent } from '../ports.ts'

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
  readonly entry: EntryEventPayload['entry']
  readonly slugPath: string
  readonly at: string
}): OutboxEvent {
  const id = newId('evt')
  const path = entryPath(input.collection, input.entry.locale, input.slugPath)
  const edition = input.collection.edition
  const entry =
    edition === null
      ? input.entry
      : { ...input.entry, collection: edition.family, contentVersion: edition.key }
  const payload: EntryEventPayload = {
    id,
    kind: input.kind,
    site: input.site.key,
    at: input.at,
    entry,
    path,
    url: path === null || input.site.url === null ? null : `${input.site.url}${path}`,
    cacheTags: tagsOfChange(entry),
  }
  return { id, payload: JSON.stringify(payload) }
}

export function siteEventFor(input: {
  readonly site: string
  readonly at: string
  readonly collections: readonly string[]
  readonly locales: readonly string[]
}): OutboxEvent {
  const id = newId('evt')
  const payload: SiteEventPayload = {
    id,
    kind: 'site.changed',
    site: input.site,
    at: input.at,
    cacheTags: tagsOfSiteChange(input.collections, input.locales),
  }
  return { id, payload: JSON.stringify(payload) }
}
