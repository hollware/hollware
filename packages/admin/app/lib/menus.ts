import { isScope, menuName, withImplied, type Scope } from '@hollware/core'
import { ApiError, describe, type Api, type Input, type Output } from './api.ts'
import type { Ref } from 'vue'
import type { Messages } from '../i18n/en.ts'
import type { Held } from './draft.ts'

export type StoredMenu = NonNullable<Output<'get_menu'>['menu']>
type MenuItem = Input<'set_menu'>['items'][number]

export function readMenu(
  api: Api,
  name: string,
  changeset: string | null,
): Promise<Output<'get_menu'>> {
  return api.call('get_menu', changeset === null ? { name } : { name, changeset })
}

export function editableItems(menu: StoredMenu): MenuItem[] {
  return menu.items.map(({ id, depth, label, link }) => ({
    id,
    depth,
    label,
    link:
      link === null || !('entry' in link)
        ? link
        : {
            entry: link.entry,
            ...(link.contentVersion === undefined ? {} : { contentVersion: link.contentVersion }),
          },
  }))
}

export function saveMenu(
  api: Api,
  changeset: string,
  name: string,
  { read: menu }: Held<StoredMenu | null>,
  items: readonly MenuItem[],
): Promise<Output<'set_menu'>> {
  return api.call('set_menu', {
    changeset,
    name,
    revision: menu?.revision ?? 0,
    ...(menu === null ? {} : { label: menu.label }),
    items: [...items],
  })
}

export function deleteMenu(
  api: Api,
  changeset: string,
  name: string,
  { read: menu }: Held<StoredMenu | null>,
): Promise<Output<'delete_menu'>> {
  return api.call('delete_menu', { changeset, name, revision: menu?.revision ?? 0 })
}

export type MenuLink = NonNullable<MenuItem['link']>
export type LinkKind = 'entry' | 'path' | 'url' | 'none'

export interface MenuRow {
  readonly key: string
  readonly id?: string
  readonly depth: number
  readonly label: Readonly<Record<string, string>>
  readonly link: MenuLink | null
}

export const MENU_DEPTH = 3

export function menuRows(menu: StoredMenu | null): MenuRow[] {
  if (menu === null) return []
  return editableItems(menu).map(({ id, depth, label, link }) => ({
    key: id ?? '',
    ...(id === undefined ? {} : { id }),
    depth,
    label: label ?? {},
    link: link ?? null,
  }))
}

export function menuItems(rows: readonly MenuRow[]): MenuItem[] {
  return rows.map(({ id, depth, label, link }) => ({
    ...(id === undefined ? {} : { id }),
    depth,
    label: Object.fromEntries(Object.entries(label).filter(([, text]) => text.trim() !== '')),
    link,
  }))
}

function subtreeEnd(rows: readonly MenuRow[], index: number): number {
  const depth = rows[index]?.depth ?? 0
  let end = index + 1
  while (end < rows.length && (rows[end]?.depth ?? 0) > depth) end += 1
  return end
}

function shifted(rows: readonly MenuRow[], by: number): MenuRow[] {
  return rows.map((row) => ({ ...row, depth: row.depth + by }))
}

export function addRow(rows: readonly MenuRow[], key: string): MenuRow[] {
  return [...rows, { key, depth: 0, label: {}, link: null }]
}

export function removeRow(rows: readonly MenuRow[], index: number): MenuRow[] {
  return [...rows.slice(0, index), ...rows.slice(subtreeEnd(rows, index))]
}

export function indentRow(rows: readonly MenuRow[], index: number): MenuRow[] | null {
  const row = rows[index]
  const before = rows[index - 1]
  if (row === undefined || before === undefined || row.depth > before.depth) return null
  const end = subtreeEnd(rows, index)
  const subtree = rows.slice(index, end)
  if (Math.max(...subtree.map((one) => one.depth)) >= MENU_DEPTH) return null
  return [...rows.slice(0, index), ...shifted(subtree, 1), ...rows.slice(end)]
}

export function outdentRow(rows: readonly MenuRow[], index: number): MenuRow[] | null {
  const row = rows[index]
  if (row === undefined || row.depth === 0) return null
  const end = subtreeEnd(rows, index)
  let parentEnd = end
  while (parentEnd < rows.length && (rows[parentEnd]?.depth ?? 0) >= row.depth) parentEnd += 1
  return [
    ...rows.slice(0, index),
    ...rows.slice(end, parentEnd),
    ...shifted(rows.slice(index, end), -1),
    ...rows.slice(parentEnd),
  ]
}

function previousSibling(rows: readonly MenuRow[], index: number): number | null {
  const depth = rows[index]?.depth ?? 0
  for (let at = index - 1; at >= 0; at -= 1) {
    const other = rows[at]?.depth ?? 0
    if (other === depth) return at
    if (other < depth) return null
  }
  return null
}

export function moveRowUp(rows: readonly MenuRow[], index: number): MenuRow[] | null {
  const before = previousSibling(rows, index)
  if (before === null) return null
  const end = subtreeEnd(rows, index)
  return [
    ...rows.slice(0, before),
    ...rows.slice(index, end),
    ...rows.slice(before, index),
    ...rows.slice(end),
  ]
}

export function moveRowDown(rows: readonly MenuRow[], index: number): MenuRow[] | null {
  const next = subtreeEnd(rows, index)
  if (rows[next]?.depth !== rows[index]?.depth) return null
  return moveRowUp(rows, next)
}

export function linkKind(link: MenuLink | null): LinkKind {
  if (link === null) return 'none'
  if ('entry' in link) return 'entry'
  return 'path' in link ? 'path' : 'url'
}

export function labelMissing(row: MenuRow, defaultLocale: string): boolean {
  return linkKind(row.link) !== 'entry' && (row.label[defaultLocale] ?? '').trim() === ''
}

export const NEW_CHANGESET = 'new'

export type DefinitionKind = 'menus' | 'recipes' | 'blocks'

export async function withStale<Read>(
  api: Api,
  chosen: string,
  kind: DefinitionKind,
  name: string,
  read: (name: string, changeset: string | null) => Promise<Read>,
  text: Messages,
  tries = 3,
): Promise<{ read: Read; stale: boolean }> {
  if (chosen === NEW_CHANGESET) return { read: await read(name, null), stale: false }
  const ask = () => api.call('get_changeset', { id: chosen, limit: 1 })
  const before = await ask()
  const answer = await read(name, chosen)
  const after = await ask()
  if (after.changeset?.status !== 'open') {
    throw new ApiError('not_open', text.changesets.notOpen, '')
  }
  if (
    before.changeset?.generation === after.changeset.generation &&
    before.base?.activationSeq === after.base?.activationSeq
  ) {
    return {
      read: answer,
      stale: after[kind]?.some((one) => one.name === name && one.stale) === true,
    }
  }
  if (tries <= 1) throw new ApiError('conflict', text.changesets.rebase.conflict, '')
  return withStale(api, chosen, kind, name, read, text, tries - 1)
}

interface Loaded {
  readonly data: Ref<{ readonly stale: boolean } | undefined>
  readonly error: Ref<unknown>
  readonly asyncStatus: Ref<string>
}

export function writable(chosen: string, query: Loaded): boolean {
  return (
    query.data.value?.stale === false &&
    query.error.value === null &&
    (chosen === NEW_CHANGESET || query.asyncStatus.value === 'idle')
  )
}

export function permitted(scopes: readonly string[], needed: readonly Scope[], chosen: string) {
  const held = withImplied(scopes.filter(isScope))
  return [...needed, ...(chosen === NEW_CHANGESET ? (['changesets:write'] as const) : [])].every(
    (scope) => held.includes(scope),
  )
}

export function alertOf(
  error: unknown,
  stale: boolean | undefined,
  text: Messages,
  retry: () => void,
  reload?: { readonly typed: boolean; readonly onClick: () => void },
) {
  if (error !== null) {
    return {
      color: 'error' as const,
      title: describe(error),
      actions: [{ label: text.pane.tryAgain, onClick: retry }],
    }
  }
  if (!stale) return null
  return {
    color: 'warning' as const,
    title: text.definition.stale,
    ...(reload === undefined
      ? {}
      : {
          ...(reload.typed ? { description: text.definition.dropsTyped } : {}),
          actions: [{ label: text.definition.reload, onClick: reload.onClick }],
        }),
  }
}

export async function saveToChangeset<Answer>(
  api: Api,
  chosen: string,
  title: string,
  save: (changeset: string) => Promise<Answer>,
): Promise<{ changeset: string; answer: Answer }> {
  const changeset =
    chosen === NEW_CHANGESET ? (await api.call('create_changeset', { title })).changeset.id : chosen
  return { changeset, answer: await save(changeset) }
}

export function validMenuName(name: string): boolean {
  return menuName.safeParse(name).success
}

export function menuNames(described: readonly string[], shown: string | null): string[] {
  return shown === null || described.includes(shown) ? [...described] : [...described, shown]
}
