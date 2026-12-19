import {
  canonicalJson,
  MENU_LIMITS,
  newId,
  storedMenu,
  type ResolvedSite,
  type SiteMenuItem,
  type StoredMenu,
} from '@hollware/core'
import type { ChangesetDefinition, View } from '../ports.ts'
import { familyHas, resolveMenu } from './menu-read.ts'
import { applied, nextRevision, valueAt } from './promotion.ts'
import {
  conflict,
  definitionOf,
  heldAt,
  heldValue,
  issuesOf,
  record,
  revisionsAt,
} from './recipes.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Problem = { path: string; message: string; fix: string }

function menuOf(value: unknown): StoredMenu | null {
  return (value ?? null) === null ? null : storedMenu.parse(value)
}

async function heldMenu(
  context: OperationContext,
  input: { changeset: string; name: string; revision: number; proposal?: number | undefined },
) {
  const held = await heldAt(context, input.changeset)
  return {
    held,
    ...revisionsAt(
      context,
      held,
      ['menus', input.name],
      storedMenu,
      input.revision,
      input.proposal,
    ),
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
  const { held, value: menu, revision, reconciled, refused } = await heldMenu(context, input)
  if (refused) return conflict(revision)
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
  const next = await nextRevision(context, ['menus', input.name])
  const parsed = storedMenu.safeParse({ revision: next, label: input.label ?? {}, items })
  if (!parsed.success) {
    return {
      outcome: 'invalid',
      problems: issuesOf(at, parsed.error.issues),
    }
  }
  const value = parsed.data
  const bounds = boundsProblems(held, input.name, value, at)
  if (bounds.length > 0) return { outcome: 'invalid', problems: bounds }
  if (
    !reconciled &&
    menu !== null &&
    canonicalJson({ ...menu, revision }) === canonicalJson({ ...value, revision })
  ) {
    return { outcome: 'unchanged', revision }
  }
  return (
    (await record(context, input.changeset, held, ['menus', input.name], value, reconciled)) ?? {
      outcome: 'recorded',
      revision: value.revision,
    }
  )
}

export const deleteMenu: OperationHandler<'delete_menu'> = async (input, context) => {
  const { held, value: menu, revision, reconciled, refused } = await heldMenu(context, input)
  if (menu === null && !reconciled) return { outcome: 'not_found' }
  if (refused) return conflict(revision)
  return (
    (await record(context, input.changeset, held, ['menus', input.name], null, reconciled)) ?? {
      outcome: 'recorded',
    }
  )
}

export interface BrokenMenuLink {
  readonly menu: string
  readonly item: string
  readonly entry: string
}

export function menuLinksOf(definition: unknown): BrokenMenuLink[] {
  const menus = valueAt(definition, ['menus'])
  const all: unknown = menus === null ? null : JSON.parse(menus)
  return Object.entries(typeof all === 'object' && all !== null ? all : {}).flatMap(([menu, raw]) =>
    storedMenu
      .parse(raw)
      .items.flatMap((item) =>
        item.link !== null && 'entry' in item.link
          ? [{ menu, item: item.id, entry: item.link.entry }]
          : [],
      ),
  )
}

export async function brokenMenuLinks(
  context: OperationContext,
  changeset: string,
  held: ChangesetDefinition,
): Promise<BrokenMenuLink[]> {
  const links = menuLinksOf(applied(definitionOf(held), held.changes))
  if (links.length === 0) return []
  const ids = [...new Set(links.map((link) => link.entry))]
  const views = await context.store.findSummaries(context.site.key, ids, { changeset })
  const published = new Set(views.map((view) => view.entry.id))
  return links.filter((link) => !published.has(link.entry))
}

type FlatItem = Omit<SiteMenuItem, 'children'> & { readonly depth: number }

function flat(items: readonly SiteMenuItem[], depth = 0): FlatItem[] {
  return items.flatMap(({ children, ...item }) => [
    { ...item, depth },
    ...flat(children, depth + 1),
  ])
}

async function candidateMenu(context: OperationContext, name: string, changeset?: string) {
  return menuOf(
    changeset === undefined
      ? context.site.menus[name]
      : heldValue(await heldAt(context, changeset), ['menus', name]),
  )
}

export const getMenu: OperationHandler<'get_menu'> = async (input, context) => {
  const menu = await candidateMenu(context, input.name, input.changeset)
  if (menu === null) return { outcome: 'not_found' }
  const view: View = input.changeset === undefined ? 'published' : { changeset: input.changeset }
  const read = await resolveMenu(context, menu, input, view)
  return { outcome: 'ok', menu, resolved: flat(read.items), unresolved: read.unresolved }
}
