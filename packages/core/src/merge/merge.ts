import { dump, JSON_SCHEMA } from 'js-yaml'

import { joinSections } from '../sections/split.ts'
import { mergeSections } from './sections.ts'
import type {
  MergeConflict,
  MergeInput,
  MergeResult,
  MergeSide,
  MergeTake,
  PlaceConflict,
} from './types.ts'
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

function choices(input: MergeInput) {
  const fields = new Map<string, unknown>()
  const sections = new Map<string, string | undefined>()
  let order: MergeTake | undefined
  let place: MergeTake | undefined
  const sideOf = (take: MergeTake) => (take === 'ours' ? input.ours : input.theirs)
  for (const resolution of input.resolutions ?? []) {
    if (resolution.kind === 'field') {
      fields.set(
        resolution.field,
        'take' in resolution
          ? sideOf(resolution.take).frontmatter[resolution.field]
          : resolution.value,
      )
    } else if (resolution.kind === 'section') {
      sections.set(
        resolution.id,
        'take' in resolution
          ? sideOf(resolution.take).sections.find(({ id }) => id === resolution.id)?.markdown
          : (resolution.markdown ?? undefined),
      )
    } else if (resolution.kind === 'order') {
      order = resolution.take
    } else {
      place = resolution.take
    }
  }
  return { fields, sections, order, place }
}

/**
 * Merges three versions of an entry: `base`, the published revision the item of a ChangeSet
 * started from; `ours`, the item; and `theirs`, what the site publishes now. Each field, each
 * section by its id, the order of the sections and the place merge apart: what one side changed
 * wins, what both changed alike is kept, and what both changed differently is a conflict unless
 * the field's rule settles it. Sections inserted at the same point by both sides come theirs
 * first, then ours. The Markdown is the merged sections joined after the head of the side whose
 * frontmatter is the merged one, byte for byte, or a head written anew when none is. A resolution
 * settles its unit as it says, conflict or not.
 */
export function mergeEntry(input: MergeInput): MergeResult {
  const { base, ours, theirs } = input
  headOf(base)
  const heads = new Map([
    [valueKey(theirs.frontmatter), headOf(theirs)],
    [valueKey(ours.frontmatter), headOf(ours)],
  ])
  const chosen = choices(input)
  const fields = mergeFrontmatter(
    base.frontmatter,
    ours.frontmatter,
    theirs.frontmatter,
    input.fields,
    chosen.fields,
  )
  const sections = mergeSections(base.sections, ours.sections, theirs.sections, {
    sections: chosen.sections,
    ...(chosen.order === undefined ? {} : { order: chosen.order }),
  })
  const conflicts: MergeConflict[] = [...fields.conflicts, ...sections.conflicts]
  const place =
    chosen.place === undefined
      ? threeWay(base.place, ours.place, theirs.place, valueKey)
      : { ok: true as const, value: (chosen.place === 'ours' ? ours : theirs).place }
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
