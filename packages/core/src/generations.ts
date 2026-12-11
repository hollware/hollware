import { canonicalJson, sha256Hex } from './contracts/hash.ts'
import { compareText } from './contracts/text.ts'

/** What a ChangeSet does to one entry, as its generation hash takes it. */
export interface GenerationItem {
  /** The id of the entry. */
  readonly entry: string
  readonly collection: string
  readonly locale: string
  /** Whether the entry was created in the ChangeSet. */
  readonly born: boolean
  /** Where the ChangeSet puts the entry, when it creates or moves it; `null` when it stays. */
  readonly place: {
    readonly slug: string
    readonly slugPath: string
    readonly parentId: string | null
  } | null
  /** Whether the ChangeSet takes the entry off the site. */
  readonly unpublish: boolean
  /** The Markdown the ChangeSet gives the entry; `null` when it keeps the one it has. */
  readonly markdown: string | null
}

/**
 * The SHA-256, in hex, of what a ChangeSet does: the same items give the same hash in any order,
 * on any runtime, and a change to any of them gives another.
 */
export function generationHash(items: readonly GenerationItem[]): Promise<string> {
  return sha256Hex(
    canonicalJson(items.toSorted((left, right) => compareText(left.entry, right.entry))),
  )
}
