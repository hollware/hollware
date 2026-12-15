import type { Api, Input, Output } from './api.ts'

type StoredMenu = NonNullable<Output<'get_menu'>['menu']>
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
  menu: StoredMenu | null,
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
  menu: StoredMenu,
): Promise<Output<'delete_menu'>> {
  return api.call('delete_menu', { changeset, name, revision: menu.revision })
}
