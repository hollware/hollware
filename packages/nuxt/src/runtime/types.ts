export type { PageSection } from '@hollware/client'

/** An entry as a page of the site gets it: what a reader sees, and how to render it. */
export interface PageEntry {
  readonly id: string
  readonly collection: string
  /** In a collection with versions, the version of the content it belongs to. */
  readonly contentVersion?: string
  readonly locale: string
  readonly slug: string
  /** In a nested collection, the slug of its parent; `null` at the root and in a flat one. */
  readonly parent?: string | null
  /** The slugs of its ancestors and its own, joined by `/`. */
  readonly slugPath?: string
  /** Its public path by the collection's route in its locale; `null` without a route there. */
  readonly path?: string | null
  readonly translationGroup: string | null
  readonly frontmatter: Record<string, unknown>
  readonly tags: readonly string[]
  readonly publishedAt: string | null
  readonly updatedAt: string
  /** The Comark document of the entry: only an entry read alone has it. */
  readonly document?: unknown
}
