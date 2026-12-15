import * as z from 'zod'
import { NAME } from './config/constants.ts'
import { contentVersion, locale } from './operations/schemas.ts'

export const menuName = z
  .string()
  .regex(NAME)
  .describe('The name of a menu, such as main: lowercase letters, digits and hyphens.')

/** The arguments of `getMenu`: a menu, and a locale (the site's default when absent). */
export const menuInput = z.strictObject({
  name: menuName,
  contentVersion,
  locale: locale.optional(),
})

/** The page an item of a menu links to, in the version and locale it was read in. */
export interface SiteMenuEntry {
  readonly id: string
  readonly collection: string
  readonly contentVersion?: string
  readonly locale: string
  readonly slugPath: string
}

export interface SiteMenuItem {
  readonly id: string
  readonly label: string
  /** The path of its page, the path or URL it links to, or `null` for a heading that groups its children. */
  readonly href: string | null
  /** Whether `href` leaves the site. */
  readonly external: boolean
  readonly entry?: SiteMenuEntry
  readonly children: readonly SiteMenuItem[]
}

/** What `getMenu` answers: the items a reader of the locale can follow, nested; `tags` purge it from a cache. */
export interface SiteMenu {
  readonly outcome: 'ok'
  readonly name: string
  readonly locale: string
  readonly revision: number
  readonly label: string | null
  readonly items: readonly SiteMenuItem[]
  readonly tags: readonly string[]
}

export type MenuAnswer = SiteMenu | { readonly outcome: 'not_found' }
