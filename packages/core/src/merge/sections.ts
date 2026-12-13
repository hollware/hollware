import type { MergeConflict, MergeSection, MergeTake } from './types.ts'
import { threeWay, valueKey } from './values.ts'

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.every((id, index) => id === right[index])
}

export function mergeSections(
  base: readonly MergeSection[],
  ours: readonly MergeSection[],
  theirs: readonly MergeSection[],
  chosen: {
    readonly sections: ReadonlyMap<string, string | undefined>
    readonly order?: MergeTake
  },
): { readonly sections: MergeSection[]; readonly conflicts: MergeConflict[] } {
  const textOf = (sections: readonly MergeSection[]) =>
    new Map(sections.map((section) => [section.id, section.markdown]))
  const [atBase, atOurs, atTheirs] = [textOf(base), textOf(ours), textOf(theirs)]
  const conflicts: MergeConflict[] = []
  const merged = new Map<string, string>()
  for (const id of new Set([...ours, ...theirs].map((section) => section.id))) {
    const [inBase, inOurs, inTheirs] = [atBase.get(id), atOurs.get(id), atTheirs.get(id)]
    const settled = chosen.sections.has(id)
      ? { ok: true as const, value: chosen.sections.get(id) }
      : threeWay(inBase, inOurs, inTheirs, valueKey)
    if (!settled.ok) {
      conflicts.push({
        kind: 'section',
        id,
        base: inBase ?? null,
        ours: inOurs ?? null,
        theirs: inTheirs ?? null,
      })
    } else if (settled.value !== undefined) {
      merged.set(id, settled.value)
    }
  }

  const shared = (sections: readonly MergeSection[]) =>
    sections
      .map((section) => section.id)
      .filter((id) => atBase.has(id) && atOurs.has(id) && atTheirs.has(id))
  const [baseOrder, oursOrder, theirsOrder] = [shared(base), shared(ours), shared(theirs)]
  let order: readonly string[] = oursOrder
  if (chosen.order !== undefined) {
    order = chosen.order === 'ours' ? oursOrder : theirsOrder
  } else if (sameIds(oursOrder, baseOrder)) {
    order = theirsOrder
  } else if (!sameIds(theirsOrder, baseOrder) && !sameIds(oursOrder, theirsOrder)) {
    conflicts.push({
      kind: 'order',
      base: base.map((section) => section.id),
      ours: ours.map((section) => section.id),
      theirs: theirs.map((section) => section.id),
    })
  }

  const anchored = new Set(order)
  const inserted = new Map<string | null, string[]>()
  const placed = new Set<string>()
  for (const side of [theirs, ours]) {
    let anchor: string | null = null
    for (const { id } of side) {
      if (anchored.has(id)) {
        anchor = id
      } else if (merged.has(id) && !placed.has(id)) {
        placed.add(id)
        inserted.set(anchor, [...(inserted.get(anchor) ?? []), id])
      }
    }
  }
  const ids = [
    ...(inserted.get(null) ?? []),
    ...order.flatMap((id) => [id, ...(inserted.get(id) ?? [])]),
  ]
  return {
    sections: ids.flatMap((id) => {
      const markdown = merged.get(id)
      return markdown === undefined ? [] : [{ id, markdown }]
    }),
    conflicts,
  }
}
