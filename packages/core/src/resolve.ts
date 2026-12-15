import * as z from 'zod'

/** The arguments of `resolvePath`: a path of the site, such as `/help/billing/refunds/`. */
export const resolvePathInput = z.strictObject({
  path: z.string().min(1).max(2048).startsWith('/'),
  fallback: z.boolean().optional(),
})

/** The same page in another version of its content, which a version selector links to. */
export interface ContentVersionAlternate {
  readonly contentVersion: string
  /** What a reader calls the version in the locale of the page, or its key. */
  readonly label: string
  readonly path: string | null
  readonly url: string | null
}

/**
 * What `resolvePath` answers for a path of the site: the entry it names, by the routes of the
 * collections; where the entry is now, for a path it had (an old slug, or the old place of it or
 * of an ancestor), to answer with a 301; or `not_found`.
 */
export type ResolvedPath =
  | {
      readonly outcome: 'ok'
      readonly collection: string
      /** The version of the content of the entry, in a collection with versions. */
      readonly contentVersion?: string
      readonly locale: string
      readonly slug: string
      /** Its canonical path, which differs from the one asked for on another route of its version. */
      readonly path: string
      /** The same page in the other public versions of its content. */
      readonly alternates?: readonly ContentVersionAlternate[]
      /**
       * The locale of the path, when it has no such entry and the entry is of a locale it falls
       * back to: `locale` and `path` are the entry's own.
       */
      readonly fallbackFor?: string
    }
  | {
      readonly outcome: 'redirect'
      readonly collection: string
      /** The version of the content of the entry, in a collection with versions. */
      readonly contentVersion?: string
      readonly locale: string
      readonly slug: string
      /** The path it has now, to answer the one asked for with a 301. */
      readonly path: string
      /** `false` for a temporary redirect (302), such as to the stable version of the content. */
      readonly permanent?: false
    }
  | {
      readonly outcome: 'not_found'
      /** The version of the content the path names, when it names one. */
      readonly contentVersion?: string
      /** The page at the same path in the other public versions of the content. */
      readonly alternates?: readonly ContentVersionAlternate[]
    }
