import type { Unit } from './units.ts'

export type Anchor = { readonly after: string | null } | null

export function moveAnchor(sections: readonly Unit[], index: number, by: -1 | 1): Anchor {
  const section = sections[index]
  if (section === undefined || section.level === 0) return null
  if (by === 1) {
    const next = sections[index + 1]
    return next === undefined ? null : { after: next.id }
  }
  const previous = sections[index - 1]
  if (previous === undefined || previous.level === 0) return null
  const before = sections[index - 2]
  return { after: before === undefined || before.level === 0 ? null : before.id }
}

export function headingIndex(sections: readonly Unit[], index: number): number | null {
  if (sections[index]?.level === 0) return null
  return sections.slice(0, index).filter((section) => section.level > 0).length
}

export function staleHeadings(
  sections: readonly Unit[],
  stale: readonly string[],
  opening: string,
): string[] {
  return stale.map((id) => {
    const section = sections.find((one) => one.id === id)
    return section === undefined ? id : (section.heading ?? opening)
  })
}
