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
  /**
   * How units are settled whatever the merge says of them: a conflict, or a unit to give another
   * value. Each names a unit once; a unit no side has is left as the merge gives it.
   */
  readonly resolutions?: readonly MergeResolution[]
}

/** The side a resolution takes a unit from. */
export type MergeTake = 'ours' | 'theirs'

/**
 * How one unit is settled: taken from one side, or given a value. A field whose `value` is
 * `undefined` is left out; a section whose `markdown` is `null` is deleted.
 */
export type MergeResolution =
  | { readonly kind: 'field'; readonly field: string; readonly take: MergeTake }
  | { readonly kind: 'field'; readonly field: string; readonly value: unknown }
  | { readonly kind: 'section'; readonly id: string; readonly take: MergeTake }
  | { readonly kind: 'section'; readonly id: string; readonly markdown: string | null }
  | { readonly kind: 'order'; readonly take: MergeTake }
  | { readonly kind: 'place'; readonly take: MergeTake }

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

/** The entry a link of the body or a reference of a field names. */
export interface DependencyTarget {
  readonly collection: string
  readonly locale: string
  readonly slug: string
}

/**
 * A link or a reference of the merged entry to an entry that what the site publishes now has
 * moved (`path` is where it is now) or taken off the site since: the merge itself settles, but the
 * entry would point at what is no longer there. `id` names it among the conflicts of the entry; a
 * link lives in a section, a reference in a field.
 */
export interface DependencyConflict {
  readonly kind: 'dependency'
  readonly id: string
  readonly reason: 'moved' | 'unpublished'
  readonly target: DependencyTarget
  readonly section: string | null
  readonly field: string | null
  readonly path: string | null
}

/** What keeps a merge from settling, one per unit, told apart by `kind`. */
export type MergeConflict =
  | FieldConflict
  | SectionConflict
  | OrderConflict
  | PlaceConflict
  | DependencyConflict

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
