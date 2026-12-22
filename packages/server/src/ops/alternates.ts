import {
  matchRoute,
  type ContentVersionAlternate,
  type EntryDocument,
  type ResolvedCollection,
} from '@hollware/core'
import type { AlternatesQuery, EntryView, LinkedPagesQuery } from '../ports.ts'
import { entryPath } from './event.ts'
import { wholeSite } from './readers.ts'
import { routesOf } from './resolve.ts'
import type { OperationContext, Reading } from './types.ts'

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

type DocumentNode = EntryDocument['nodes'][number]

function hrefOf(node: DocumentNode): string | undefined {
  if (!Array.isArray(node) || node[0] !== 'a') return undefined
  const href = node[1]['href']
  return typeof href === 'string' && href.startsWith('/') && !href.startsWith('//')
    ? href
    : undefined
}

function hrefsIn(nodes: readonly DocumentNode[], found: Set<string>): Set<string> {
  for (const node of nodes) {
    if (!Array.isArray(node)) continue
    const href = hrefOf(node)
    if (href !== undefined) found.add(href)
    const [, , ...children] = node
    hrefsIn(
      children.filter((child) => typeof child !== 'string'),
      found,
    )
  }
  return found
}

function withHrefs(node: DocumentNode, hrefs: ReadonlyMap<string, string>): DocumentNode {
  if (!Array.isArray(node)) return node
  const [tag, props, ...children] = node
  const href = hrefOf(node)
  const now = href === undefined ? undefined : hrefs.get(href)
  return [
    tag,
    now === undefined ? props : { ...props, href: now },
    ...children.map((child) => withHrefs(child, hrefs)),
  ] as DocumentNode
}

export async function linksInVersion(
  context: Pick<OperationContext, 'site' | 'store' | 'view'>,
  collection: ResolvedCollection,
  found: EntryView,
): Promise<EntryView> {
  const document = found.revision.document
  if (collection.edition?.default !== false) return found
  const hrefs = await versionHrefs(context, collection, hrefsIn(document.nodes, new Set()))
  if (hrefs.size === 0) return found
  return {
    ...found,
    revision: {
      ...found.revision,
      document: {
        ...document,
        nodes: document.nodes.map((node) => withHrefs(node, hrefs)),
      },
    },
  }
}

export async function versionHrefs(
  context: Pick<Reading, 'site' | 'store' | 'view'>,
  collection: ResolvedCollection,
  links: Iterable<string>,
) {
  const site = context.site
  const family = collection.edition?.family
  if (family === undefined || collection.edition?.default !== false)
    return new Map<string, string>()
  const everyVersion = wholeSite(site)
  const routes = routesOf(everyVersion)
  const named = new Map<string, { page: LinkedPagesQuery['pages'][number]; rest: string }>()
  for (const href of links) {
    const end = href.search(/[?#]/)
    const matched = matchRoute(end === -1 ? href : href.slice(0, end), routes)
    if (
      matched === undefined ||
      matched.slug === '' ||
      matched.collection === collection.name ||
      everyVersion.collections.get(matched.collection)?.edition?.family !== family
    ) {
      continue
    }
    const { collection: name, locale, slugPath } = matched
    named.set(href, {
      page: { collection: name, locale, slugPath },
      rest: end === -1 ? '' : href.slice(end),
    })
  }
  if (named.size === 0) return new Map<string, string>()
  const pages = await context.store.linkedPages(site.key, {
    ...(typeof context.view === 'object' && 'changeset' in context.view
      ? { changeset: context.view.changeset }
      : {}),
    collection: collection.name,
    pages: [...named.values()].map(({ page }) => page),
  })
  const hrefs = new Map<string, string>()
  for (const [href, { page, rest }] of named) {
    const same = pages.find(
      (one) =>
        one.collection === page.collection &&
        one.locale === page.locale &&
        one.slugPath === page.slugPath,
    )
    const path = same === undefined ? null : entryPath(collection, page.locale, same.to)
    if (path !== null) hrefs.set(href, `${path}${rest}`)
  }
  return hrefs
}
