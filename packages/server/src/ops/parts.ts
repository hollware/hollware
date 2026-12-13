import { HollwareError, type EntryDocument } from '@hollware/core'
import type { RevisionUnits, StoredRevision, StoredSection } from '../ports.ts'

export interface Parts {
  readonly sections: readonly StoredSection[]
  readonly markdown: string
  readonly document: EntryDocument
}

export function partsOf(
  revision: Pick<StoredRevision, 'markdown' | 'document'>,
  units: RevisionUnits,
  ids: readonly string[] | undefined,
): Parts {
  const known = units.sections.map((section) => section.id)
  const unknown = ids?.filter((id) => !known.includes(id)) ?? []
  if (unknown.length > 0) {
    throw new HollwareError(
      'unknown_section',
      `The revision read has no section ${unknown.join(', ')}: its sections are ${known.join(', ') || 'none'}.`,
      'Name the sections by the ids that get_entry with outline gives for the same revision, published or latest, and read again.',
    )
  }
  const sections =
    ids === undefined ? units.sections : units.sections.filter(({ id }) => ids.includes(id))
  return {
    sections,
    markdown: sections
      .map((section) => revision.markdown.slice(section.mdStart, section.mdEnd))
      .join(''),
    document: {
      ...revision.document,
      nodes: sections.flatMap((section) =>
        revision.document.nodes.slice(section.nodeStart, section.nodeEnd),
      ),
    },
  }
}
