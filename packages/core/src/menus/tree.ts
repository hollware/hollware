import type { SiteMenuEntry, SiteMenuItem } from '../menus.ts'
import type { StoredMenuItem } from './stored.ts'

/** The page an entry link of a menu leads to, where the reader is: `null` when it cannot be served. */
export interface MenuTarget {
  readonly entry: SiteMenuEntry
  readonly path: string | null
  readonly title: string | null
}

interface Built {
  readonly item: SiteMenuItem
  readonly children: Built[]
}

function textOf(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === '' ? null : value
}

function builtOf(
  item: StoredMenuItem,
  locale: string,
  targets: ReadonlyMap<string, MenuTarget | null>,
): Built | null {
  const link = item.link
  if (link !== null && 'entry' in link) {
    const target = targets.get(item.id) ?? null
    if (target === null) return null
    const label = textOf(item.label[locale]) ?? textOf(target.title)
    if (label === null) return null
    return {
      item: {
        id: item.id,
        label,
        href: target.path,
        external: false,
        entry: target.entry,
        children: [],
      },
      children: [],
    }
  }
  const label = textOf(item.label[locale])
  if (label === null) return null
  const href = link === null ? null : 'path' in link ? link.path : link.url
  return {
    item: { id: item.id, label, href, external: link !== null && 'url' in link, children: [] },
    children: [],
  }
}

function finish(built: readonly Built[]): SiteMenuItem[] {
  return built.flatMap(({ item, children }) => {
    const kept = finish(children)
    if (item.href === null && item.entry === undefined && kept.length === 0) return []
    return [{ ...item, children: kept }]
  })
}

/**
 * The items of a menu as a reader of `locale` follows them, nested by depth. An item is left out,
 * with every item below it, when it has no label in the locale (an entry link takes its page's
 * title) or when its page cannot be served there; a heading left with no item below it goes too.
 */
export function buildMenuTree(
  items: readonly StoredMenuItem[],
  locale: string,
  targets: ReadonlyMap<string, MenuTarget | null>,
): SiteMenuItem[] {
  const roots: Built[] = []
  const open: (Built | null)[] = []
  for (const item of items) {
    const parent = item.depth === 0 ? undefined : open[item.depth - 1]
    open.length = item.depth
    if (parent === null) {
      open.push(null)
      continue
    }
    const built = builtOf(item, locale, targets)
    open.push(built)
    if (built === null) continue
    if (parent === undefined) roots.push(built)
    else parent.children.push(built)
  }
  return finish(roots)
}
