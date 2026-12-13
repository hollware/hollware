import type { MergeRule } from '../config/fields.ts'

/**
 * Where an entry sits: its slug and, in a nested collection, the slug of its parent and its place
 * among its siblings from 0; `null` for both in a flat collection.
 */
export interface EntryPlace {
  readonly slug: string
  readonly parent: string | null
  readonly position: number | null
}

/** A section of a body with its id, as a revision stores it. */
export interface MergeSection {
  readonly id: string
  readonly markdown: string
}

/**
 * One side of a merge: the whole Markdown file, its frontmatter, its sections in order with their
 * ids, and its place. The file ends with the sections joined, and what comes before them is its
 * head.
 */
export interface MergeSide {
  readonly markdown: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly sections: readonly MergeSection[]
  readonly place: EntryPlace
}

export interface MergeInput {
  /** The published revision the item of the ChangeSet started from. */
  readonly base: MergeSide
  /** The item of the ChangeSet. */
  readonly ours: MergeSide
  /** What the site publishes now. */
  readonly theirs: MergeSide
  /**
   * The merge rule of each field, as the collection resolves it; a field missing here merges by
   * `value`. When both sides change a field differently, `value` is a conflict, `union` keeps the
   * items each side added and drops the items either side removed, theirs first, and `latest`
   * takes theirs, what the site publishes. `conflict` is a conflict whenever both sides change the
   * field, even to the same value.
   */
  readonly fields: Readonly<Record<string, { readonly merge: MergeRule }>>
}

/** A field both sides changed and its rule cannot settle; a value is `undefined` where it is absent. */
export interface FieldConflict {
  readonly kind: 'field'
  readonly field: string
  readonly base: unknown
  readonly ours: unknown
  readonly theirs: unknown
}

/** A section both sides changed differently, or one changed and the other deleted (`null`). */
export interface SectionConflict {
  readonly kind: 'section'
  readonly id: string
  readonly base: string | null
  readonly ours: string | null
  readonly theirs: string | null
}

/**
 * Both sides put the sections they kept from the base in different orders; each value is the ids
 * of that side's sections in order.
 */
export interface OrderConflict {
  readonly kind: 'order'
  readonly base: readonly string[]
  readonly ours: readonly string[]
  readonly theirs: readonly string[]
}

/** Both sides moved the entry to different places. */
export interface PlaceConflict {
  readonly kind: 'place'
  readonly base: EntryPlace
  readonly ours: EntryPlace
  readonly theirs: EntryPlace
}

/** What keeps a merge from settling, one per unit, told apart by `kind`. */
export type MergeConflict = FieldConflict | SectionConflict | OrderConflict | PlaceConflict

export interface MergedEntry {
  readonly ok: true
  readonly markdown: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly sections: readonly MergeSection[]
  readonly place: EntryPlace
}

export type MergeResult =
  | MergedEntry
  | { readonly ok: false; readonly conflicts: readonly MergeConflict[] }
