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
import { entryPath } from './event.ts'
import { hidden } from './versions.ts'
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

export function familyHas(site: ResolvedSite, family: string, key: string): boolean {
  const versions = site.families.get(family)
  if (versions === undefined) return false
  return (
    versions.aliases.has(key) ||
    versions.versions.some((name) => site.collections.get(name)?.edition?.key === key)
  )
}

function servedIn(
  context: OperationContext,
  collection: string,
  pinned: string | undefined,
  read: string | undefined,
): string | null {
  const site = context.site
  const family = site.families.get(collection)
  if (family === undefined) return site.collections.has(collection) ? collection : null
  const key = pinned ?? (read !== undefined && familyHas(site, collection, read) ? read : 'stable')
  const name =
    family.aliases.get(key) ??
    family.versions.find((one) => site.collections.get(one)?.edition?.key === key)
  const edition = site.collections.get(name ?? '')?.edition ?? null
  return name === undefined || edition === null || hidden(context, edition) ? null : name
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
    tags.add(entryTag(link.entry))
    const served = servedIn(context, link.collection, link.contentVersion, input.contentVersion)
    const routed = served === null ? undefined : site.collections.get(served)?.routes[locale]
    if (served === null) unresolved.push({ id: item.id, reason: 'version' })
    else if (routed === undefined) unresolved.push({ id: item.id, reason: 'route' })
    else links.push({ item: item.id, entry: link.entry, collection: served })
  }
  const rows =
    links.length === 0 ? [] : await context.store.menuTargets(site.key, { locale, links }, view)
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
