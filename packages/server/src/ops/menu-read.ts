import {
  buildMenuTree,
  entryTag,
  groupTag,
  HollwareError,
  SITE_TAG,
  storedMenu,
  type MenuAnswer,
  type menuInput,
  type MenuTarget,
  type ResolvedSite,
  type SiteMenuItem,
  type StoredMenu,
} from '@hollware/core'
import type * as z from 'zod'
import type { View } from '../ports.ts'
import { hidden, listed } from './collections.ts'
import { entryPath } from './event.ts'
import type { OperationContext } from './types.ts'

export interface Unresolved {
  readonly id: string
  readonly reason: 'missing' | 'version' | 'route'
}

export interface ResolvedMenu {
  readonly locale: string
  readonly items: SiteMenuItem[]
  readonly unresolved: Unresolved[]
  readonly tags: string[]
}

function versionNamed(site: ResolvedSite, family: string, key: string): string | undefined {
  const versions = site.families.get(family)
  return (
    versions?.aliases.get(key) ??
    versions?.versions.find((name) => site.collections.get(name)?.edition?.key === key)
  )
}

export function familyHas(site: ResolvedSite, family: string, key: string): boolean {
  return versionNamed(site, family, key) !== undefined
}

function servedVersion(
  context: OperationContext,
  family: string,
  asked: string | undefined,
  explicit: boolean,
): string | null {
  const name = versionNamed(context.site, family, asked ?? 'stable')
  const edition = context.site.collections.get(name ?? '')?.edition ?? null
  const shown = explicit ? !hidden(edition) : listed(context, edition)
  return name === undefined || edition === null || !shown ? null : name
}

function servedIn(
  context: OperationContext,
  collection: string,
  pinned: string | undefined,
  read: string | undefined,
): string | null {
  const site = context.site
  if (!site.families.has(collection)) return site.collections.has(collection) ? collection : null
  if (pinned !== undefined) {
    const asked = read !== undefined && versionNamed(site, collection, read)
    return servedVersion(
      context,
      collection,
      pinned,
      asked === versionNamed(site, collection, pinned),
    )
  }
  const served = read === undefined ? null : servedVersion(context, collection, read, true)
  return served ?? servedVersion(context, collection, undefined, false)
}

export async function resolveMenu(
  context: OperationContext,
  menu: StoredMenu,
  input: { readonly locale?: string | undefined; readonly contentVersion?: string | undefined },
  view: View,
): Promise<ResolvedMenu> {
  const site = context.site
  const locale = input.locale ?? site.defaultLocale
  if (!site.locales.includes(locale)) {
    throw new HollwareError(
      'invalid_input',
      `The site has no locale ${JSON.stringify(locale)}.`,
      `Pass one of its locales: ${site.locales.join(', ')}.`,
    )
  }
  const unresolved: Unresolved[] = []
  const tags = new Set([SITE_TAG])
  const links: { item: string; entry: string; collection: string }[] = []
  for (const item of menu.items) {
    const { link } = item
    if (link === null || !('entry' in link)) continue
    const served = servedIn(context, link.collection, link.contentVersion, input.contentVersion)
    const routed = served === null ? undefined : site.collections.get(served)?.routes[locale]
    if (served === null) unresolved.push({ id: item.id, reason: 'version' })
    else if (routed === undefined) unresolved.push({ id: item.id, reason: 'route' })
    else links.push({ item: item.id, entry: link.entry, collection: served })
  }
  const named = [...new Set(links.map(({ entry }) => entry))]
  const [rows, found] =
    named.length === 0
      ? [[], []]
      : await Promise.all([
          context.store.menuTargets(site.key, { locale, links }, view),
          context.store.findSummaries(site.key, named, view),
        ])
  const sources = new Map(found.map(({ entry }) => [entry.id, entry]))
  for (const { entry } of links) {
    const from = sources.get(entry)
    const source = site.collections.get(from?.collection ?? '')
    const known =
      from === undefined ||
      (site.locales.includes(from.locale) &&
        source !== undefined &&
        listed(context, source.edition))
    if (known) tags.add(entryTag(entry))
  }
  const targets = new Map<string, MenuTarget | null>()
  for (const link of links) {
    const row = rows.find((one) => one.entry === link.entry && one.collection === link.collection)
    const collection = site.collections.get(link.collection)
    if (row === undefined || collection === undefined) {
      unresolved.push({ id: link.item, reason: 'missing' })
      continue
    }
    const { entry, revision } = row.target
    const edition = collection.edition
    const family = edition?.family ?? link.collection
    const title = revision.frontmatter['title']
    tags.add(entryTag(entry.id))
    if (entry.translationGroup !== null) {
      tags.add(groupTag(family, entry.translationGroup, edition?.key))
    }
    targets.set(link.item, {
      entry: {
        id: entry.id,
        collection: family,
        ...(edition === null ? {} : { contentVersion: edition.key }),
        locale,
        slugPath: entry.slugPath,
      },
      path: entryPath(collection, locale, entry.slugPath),
      title: typeof title === 'string' ? title : null,
    })
  }
  return {
    locale,
    items: buildMenuTree(menu.items, locale, targets),
    unresolved: menu.items.flatMap((item) => unresolved.filter((one) => one.id === item.id)),
    tags: [...tags],
  }
}

const parsed = new WeakMap<ResolvedSite, Map<string, StoredMenu>>()

function menuIn(site: ResolvedSite, name: string): StoredMenu | null {
  const raw = site.menus[name]
  if (raw === undefined) return null
  const menus = parsed.get(site) ?? new Map<string, StoredMenu>()
  parsed.set(site, menus)
  const known = menus.get(name)
  if (known !== undefined) return known
  const menu = storedMenu.parse(raw)
  menus.set(name, menu)
  return menu
}

export interface MenuLinking {
  readonly name: string
  readonly item: string
}

export function menusLinking(site: ResolvedSite, entry: string): MenuLinking[] {
  return Object.keys(site.menus).flatMap((name) =>
    (menuIn(site, name)?.items ?? []).flatMap((item) =>
      item.link !== null && 'entry' in item.link && item.link.entry === entry
        ? [{ name, item: item.id }]
        : [],
    ),
  )
}

export async function readMenu(
  input: z.output<typeof menuInput>,
  context: OperationContext,
): Promise<MenuAnswer> {
  const menu = menuIn(context.site, input.name)
  if (menu === null) return { outcome: 'not_found' }
  const read = await resolveMenu(context, menu, input, context.view)
  return {
    outcome: 'ok',
    name: input.name,
    locale: read.locale,
    revision: menu.revision,
    label: menu.label[read.locale] ?? null,
    items: read.items,
    tags: read.tags,
  }
}
