import * as z from 'zod'

export const MENU_LIMITS = {
  menus: 50,
  items: 300,
  depth: 3,
  label: 120,
  link: 2048,
  bytes: 262_144,
} as const

const EXTERNAL_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

export const menuLabel = z
  .record(z.string().min(1), z.string().trim().min(1).max(MENU_LIMITS.label))
  .describe('The label in each locale: { "en": "Docs", "es": "Documentación" }.')

export const menuItemId = z
  .string()
  .regex(/^mni_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of an item of a menu (mni_…), as get_menu answers it.')

export const menuLink = z
  .union([
    z.strictObject({
      entry: z
        .string()
        .regex(/^ent_[0-9A-HJKMNP-TV-Z]{26}$/)
        .describe('The id of the entry it links to (ent_…).'),
      collection: z.string().min(1),
      contentVersion: z.string().min(1).optional(),
    }),
    z.strictObject({
      path: z
        .string()
        .max(MENU_LIMITS.link)
        .regex(/^\/(?!\/)\S*$/),
    }),
    z.strictObject({
      url: z
        .string()
        .max(MENU_LIMITS.link)
        .refine((value) => URL.canParse(value) && EXTERNAL_SCHEMES.has(new URL(value).protocol), {
          message: 'A URL of a menu starts with http:, https: or mailto:.',
        }),
    }),
  ])
  .nullable()

export const storedMenuItem = z.strictObject({
  id: menuItemId,
  depth: z.number().int().min(0).max(MENU_LIMITS.depth),
  label: menuLabel.default({}),
  link: menuLink,
})

export const storedMenu = z
  .strictObject({
    revision: z.number().int().min(1),
    label: menuLabel.default({}),
    items: z.array(storedMenuItem).max(MENU_LIMITS.items),
  })
  .superRefine((menu, context) => {
    const ids = new Set<string>()
    let previous = -1
    for (const [index, item] of menu.items.entries()) {
      if (item.depth > previous + 1) {
        context.addIssue({
          code: 'custom',
          path: ['items', index, 'depth'],
          message: `An item is at most one level below the item before it, which is at depth ${previous}.`,
        })
      }
      if (ids.has(item.id)) {
        context.addIssue({
          code: 'custom',
          path: ['items', index, 'id'],
          message: `The id ${item.id} names another item of the menu.`,
        })
      }
      ids.add(item.id)
      previous = item.depth
    }
  })

export type StoredMenu = z.output<typeof storedMenu>
export type StoredMenuItem = z.output<typeof storedMenuItem>
