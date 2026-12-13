import { dump, JSON_SCHEMA } from 'js-yaml'

import { joinSections } from '../sections/split.ts'
import { mergeSections } from './sections.ts'
import type { MergeConflict, MergeInput, MergeResult, MergeSide, PlaceConflict } from './types.ts'
import { mergeFrontmatter, threeWay, valueKey } from './values.ts'

function headOf(side: MergeSide): string {
  const ids = new Set(side.sections.map((section) => section.id))
  if (ids.size !== side.sections.length) {
    throw new TypeError('A side of a merge repeats the id of a section.')
  }
  const body = side.sections.map((section) => section.markdown).join('')
  if (!side.markdown.endsWith(body)) {
    throw new TypeError('The Markdown of a side of a merge does not end with its sections.')
  }
  return side.markdown.slice(0, side.markdown.length - body.length)
}

function writeHead(frontmatter: Readonly<Record<string, unknown>>): string {
  if (Object.keys(frontmatter).length === 0) return ''
  return `---\n${dump(frontmatter, { schema: JSON_SCHEMA, indent: 2, lineWidth: -1 })}---\n`
}

/**
 * Merges three versions of an entry: `base`, the published revision the item of a ChangeSet
 * started from; `ours`, the item; and `theirs`, what the site publishes now. Each field, each
 * section by its id, the order of the sections and the place merge apart: what one side changed
 * wins, what both changed alike is kept, and what both changed differently is a conflict unless
 * the field's rule settles it. Sections inserted at the same point by both sides come theirs
 * first, then ours. The Markdown is the merged sections joined after the head of the side whose
 * frontmatter is the merged one, byte for byte, or a head written anew when none is.
 */
export function mergeEntry(input: MergeInput): MergeResult {
  const { base, ours, theirs } = input
  headOf(base)
  const heads = new Map([
    [valueKey(theirs.frontmatter), headOf(theirs)],
    [valueKey(ours.frontmatter), headOf(ours)],
  ])
  const fields = mergeFrontmatter(
    base.frontmatter,
    ours.frontmatter,
    theirs.frontmatter,
    input.fields,
  )
  const sections = mergeSections(base.sections, ours.sections, theirs.sections)
  const conflicts: MergeConflict[] = [...fields.conflicts, ...sections.conflicts]
  const place = threeWay(base.place, ours.place, theirs.place, valueKey)
  if (!place.ok) {
    const conflict: PlaceConflict = {
      kind: 'place',
      base: base.place,
      ours: ours.place,
      theirs: theirs.place,
    }
    return { ok: false, conflicts: [...conflicts, conflict] }
  }
  if (conflicts.length > 0) return { ok: false, conflicts }
  const head = heads.get(valueKey(fields.frontmatter)) ?? writeHead(fields.frontmatter)
  return {
    ok: true,
    markdown: joinSections({ head, sections: sections.sections }),
    frontmatter: fields.frontmatter,
    sections: sections.sections,
    place: place.value,
  }
}
