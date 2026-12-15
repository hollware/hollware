import {
  buildMenuTree,
  canonicalJson,
  HollwareError,
  MENU_LIMITS,
  newId,
  storedMenu,
  type MenuTarget,
  type ResolvedSite,
  type SiteMenuItem,
  type StoredMenu,
} from '@hollware/core'
import type { ChangesetDefinition, DefinitionChange, View } from '../ports.ts'
import { notOpen, requireOpen } from './changeset-open.ts'
import { entryPath } from './event.ts'
import { applied, valueAt } from './promotion.ts'
import { hidden } from './versions.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Problem = { path: string; message: string; fix: string }

function definitionOf(held: ChangesetDefinition): unknown {
  return held.definition === null ? null : JSON.parse(held.definition)
}

function menuOf(text: string | null): StoredMenu | null {
  return text === null ? null : storedMenu.parse(JSON.parse(text))
}

function pendingAt(held: ChangesetDefinition, name: string): DefinitionChange | undefined {
  const path = canonicalJson(['menus', name])
  return held.changes.find((change) => canonicalJson(change.path) === path)
}

async function heldMenu(context: OperationContext, changeset: string, name: string) {
  await requireOpen(context, changeset)
  const held = await context.store.changesetDefinition(context.site.key, changeset)
  const pending = pendingAt(held, name)
  const text = pending === undefined ? valueAt(definitionOf(held), ['menus', name]) : pending.value
  const menu = menuOf(text)
  return { held, menu, revision: menu?.revision ?? 0 }
}

function conflict(currentRevision: number) {
  return { outcome: 'conflict' as const, currentRevision }
}

async function record(context: OperationContext, changeset: string, name: string, value: unknown) {
  const changes = [{ path: ['menus', name], value: value === null ? null : canonicalJson(value) }]
  if (
    (await context.store.recordDefinitionChanges(context.site.key, changeset, changes)) ===
    'not_open'
  ) {
    throw notOpen(changeset)
  }
}

function localeProblems(site: ResolvedSite, at: string, label: Readonly<Record<string, string>>) {
  return Object.keys(label)
    .filter((locale) => !site.locales.includes(locale))
    .map((locale) => ({
      path: `${at}.label.${locale}`,
      message: `names ${JSON.stringify(locale)}, which is no locale of the site`,
      fix: `Label it in the locales of the site: ${site.locales.join(', ')}.`,
    }))
}

function familyHas(site: ResolvedSite, family: string, key: string): boolean {
  const versions = site.families.get(family)
  if (versions === undefined) return false
  return (
    versions.aliases.has(key) ||
    versions.versions.some((name) => site.collections.get(name)?.edition?.key === key)
  )
}

function boundsProblems(held: ChangesetDefinition, name: string, value: unknown, at: string) {
  const next = applied(definitionOf(held), [
    ...held.changes,
    { path: ['menus', name], value: canonicalJson(value) },
  ])
  const menus = valueAt(next, ['menus']) ?? '{}'
  const problems: Problem[] = []
  if (Object.keys(JSON.parse(menus)).length > MENU_LIMITS.menus) {
    problems.push({
      path: at,
      message: `would make the site's menus more than ${MENU_LIMITS.menus}`,
      fix: 'Delete a menu with delete_menu first.',
    })
  }
  if (new TextEncoder().encode(menus).length > MENU_LIMITS.bytes) {
    problems.push({
      path: at,
      message: `would make the site's menus weigh more than ${MENU_LIMITS.bytes} bytes`,
      fix: 'Shorten its labels or keep fewer items.',
    })
  }
  return problems
}

export const setMenu: OperationHandler<'set_menu'> = async (input, context) => {
  const site = context.site
  const { held, menu, revision } = await heldMenu(context, input.changeset, input.name)
  if (input.revision !== revision) return conflict(revision)
  const at = `sites.${site.key}.menus.${input.name}`
  const ids = new Set(menu?.items.map((item) => item.id))
  const linked = input.items.flatMap((item) =>
    item.link !== null && 'entry' in item.link ? [item.link.entry] : [],
  )
  const found = new Map(
    (await context.store.findSummaries(site.key, linked, { changeset: input.changeset })).map(
      (view) => [view.entry.id, view.entry.collection],
    ),
  )
  const problems: Problem[] = localeProblems(site, at, input.label ?? {})
  const items = input.items.map((item, index) => {
    const where = `${at}.items[${index}]`
    problems.push(...localeProblems(site, where, item.label ?? {}))
    if (item.id !== undefined && !ids.has(item.id)) {
      problems.push({
        path: `${where}.id`,
        message: `is ${item.id}, which is no item of the menu`,
        fix: 'Keep the id get_menu answered, or leave it out for a new item.',
      })
    }
    const label = item.label ?? {}
    const { link } = item
    if (link === null || !('entry' in link)) {
      if (label[site.defaultLocale] === undefined) {
        problems.push({
          path: `${where}.label`,
          message: `has no label in ${site.defaultLocale}, the default locale`,
          fix: `Give it a label in ${site.defaultLocale}.`,
        })
      }
      return { id: item.id ?? newId('mni'), depth: item.depth, label, link }
    }
    const internal = found.get(link.entry)
    if (internal === undefined) {
      problems.push({
        path: `${where}.link.entry`,
        message: `is ${link.entry}, which the ChangeSet does not publish`,
        fix: 'Link to a published entry, or publish it in this ChangeSet first.',
      })
    }
    const collection = site.collections.get(internal ?? '')?.edition?.family ?? internal ?? ''
    if (link.contentVersion !== undefined && !familyHas(site, collection, link.contentVersion)) {
      problems.push({
        path: `${where}.link.contentVersion`,
        message: `is ${JSON.stringify(link.contentVersion)}, which is no version of ${JSON.stringify(collection)}`,
        fix: 'Pin a version describe_site lists, or leave contentVersion out.',
      })
    }
    return { id: item.id ?? newId('mni'), depth: item.depth, label, link: { ...link, collection } }
  })
  if (problems.length > 0) return { outcome: 'invalid', problems }
  const parsed = storedMenu.safeParse({ revision: revision + 1, label: input.label ?? {}, items })
  if (!parsed.success) {
    return {
      outcome: 'invalid',
      problems: parsed.error.issues.map((issue) => ({
        path: `${at}${issue.path.map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`)).join('')}`,
        message: issue.message,
        fix: 'Change it as the message says, then set the menu again.',
      })),
    }
  }
  const value = parsed.data
  const bounds = boundsProblems(held, input.name, value, at)
  if (bounds.length > 0) return { outcome: 'invalid', problems: bounds }
  if (
    menu !== null &&
    canonicalJson({ ...menu, revision }) === canonicalJson({ ...value, revision })
  ) {
    return { outcome: 'unchanged', revision }
  }
  await record(context, input.changeset, input.name, value)
  return { outcome: 'recorded', revision: value.revision }
}

export const deleteMenu: OperationHandler<'delete_menu'> = async (input, context) => {
  const { menu, revision } = await heldMenu(context, input.changeset, input.name)
  if (menu === null) return { outcome: 'not_found' }
  if (input.revision !== revision) return conflict(revision)
  await record(context, input.changeset, input.name, null)
  return { outcome: 'recorded' }
}

export interface BrokenMenuLink {
  readonly menu: string
  readonly item: string
  readonly entry: string
}

export async function brokenMenuLinks(
  context: OperationContext,
  changeset: string,
  held: ChangesetDefinition,
): Promise<BrokenMenuLink[]> {
  const menus = valueAt(applied(definitionOf(held), held.changes), ['menus'])
  const all: unknown = menus === null ? null : JSON.parse(menus)
  const links = Object.entries(typeof all === 'object' && all !== null ? all : {}).flatMap(
    ([menu, raw]) =>
      storedMenu
        .parse(raw)
        .items.flatMap((item) =>
          item.link !== null && 'entry' in item.link
            ? [{ menu, item: item.id, entry: item.link.entry }]
            : [],
        ),
  )
  if (links.length === 0) return []
  const ids = [...new Set(links.map((link) => link.entry))]
  const views = await context.store.findSummaries(context.site.key, ids, { changeset })
  const published = new Set(views.map((view) => view.entry.id))
  return links.filter((link) => !published.has(link.entry))
}

type Unresolved = { id: string; reason: 'missing' | 'version' | 'route' }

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

type FlatItem = Omit<SiteMenuItem, 'children'> & { readonly depth: number }

function flat(items: readonly SiteMenuItem[], depth = 0): FlatItem[] {
  return items.flatMap(({ children, ...item }) => [
    { ...item, depth },
    ...flat(children, depth + 1),
  ])
}

async function candidateMenu(context: OperationContext, name: string, changeset?: string) {
  if (changeset === undefined) {
    const raw = context.site.menus[name]
    return raw === undefined ? null : storedMenu.parse(raw)
  }
  await requireOpen(context, changeset)
  const held = await context.store.changesetDefinition(context.site.key, changeset)
  return menuOf(valueAt(applied(definitionOf(held), held.changes), ['menus', name]))
}

export const getMenu: OperationHandler<'get_menu'> = async (input, context) => {
  const site = context.site
  const menu = await candidateMenu(context, input.name, input.changeset)
  if (menu === null) return { outcome: 'not_found' }
  const locale = input.locale ?? site.defaultLocale
  if (!site.locales.includes(locale)) {
    throw new HollwareError(
      'invalid_input',
      `The site has no locale ${JSON.stringify(locale)}.`,
      `Pass one of its locales: ${site.locales.join(', ')}.`,
    )
  }
  const unresolved: Unresolved[] = []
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
  const view: View = input.changeset === undefined ? 'published' : { changeset: input.changeset }
  const rows = await context.store.menuTargets(site.key, { locale, links }, view)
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
    const title = revision.frontmatter['title']
    targets.set(link.item, {
      entry: {
        id: entry.id,
        collection: edition?.family ?? link.collection,
        ...(edition === null ? {} : { contentVersion: edition.key }),
        locale,
        slugPath: entry.slugPath,
      },
      path: entryPath(collection, locale, entry.slugPath),
      title: typeof title === 'string' ? title : null,
    })
  }
  return {
    outcome: 'ok',
    menu,
    resolved: flat(buildMenuTree(menu.items, locale, targets)),
    unresolved: menu.items.flatMap((item) => unresolved.filter((one) => one.id === item.id)),
  }
}
