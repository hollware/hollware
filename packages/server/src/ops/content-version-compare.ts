import { HollwareError, type ResolvedCollection } from '@hollware/core'
import type { ComparedSection, ComparedSide } from '../ports.ts'
import { requireCollection } from './collections.ts'
import { entryPath } from './event.ts'
import type { OperationHandler } from './types.ts'
import { versionIn } from './versions.ts'

type Change = 'added' | 'removed' | 'changed' | 'moved'

export function sectionChanges(
  from: readonly ComparedSection[],
  to: readonly ComparedSection[],
): { readonly id: string; readonly heading: string | null; readonly change: Change }[] {
  const before = new Map(from.map((section) => [section.id, section]))
  const after = new Set(to.map((section) => section.id))
  const kept = from.filter((section) => after.has(section.id)).map((section) => section.id)
  const order = to.filter((section) => before.has(section.id)).map((section) => section.id)
  const changes = to.flatMap((section) => {
    const old = before.get(section.id)
    const change: Change | null =
      old === undefined
        ? 'added'
        : old.hash !== section.hash
          ? 'changed'
          : kept.indexOf(section.id) !== order.indexOf(section.id)
            ? 'moved'
            : null
    return change === null ? [] : [{ id: section.id, heading: section.heading, change }]
  })
  const removed = from
    .filter((section) => !after.has(section.id))
    .map((section) => ({ id: section.id, heading: section.heading, change: 'removed' as const }))
  return [...changes, ...removed]
}

export function fieldChanges(
  from: Readonly<Record<string, string>>,
  to: Readonly<Record<string, string>>,
): string[] {
  return [...new Set([...Object.keys(from), ...Object.keys(to)])]
    .filter((field) => from[field] !== to[field])
    .sort()
}

export const compareContentVersions: OperationHandler<'compare_content_versions'> = async (
  input,
  context,
) => {
  if (!context.site.families.has(input.collection)) {
    requireCollection(context.site, input.collection)
    throw new HollwareError(
      'unknown_content_version',
      `The collection "${input.collection}" has no versions.`,
      'Compare the versions of a collection that has them: describe_site lists them.',
    )
  }
  const from = versionIn(context, input.collection, input.from)
  const to = versionIn(context, input.collection, input.to)
  const answer = await context.store.compareEditions(context.site.key, {
    from,
    to,
    view: input.view,
    locale: input.locale ?? null,
    only: input.only ?? null,
    limit: input.limit,
    cursor: input.cursor ?? null,
  })
  const placed = (collection: ResolvedCollection, locale: string, side: ComparedSide) => ({
    id: side.id,
    slug: side.slug,
    path: entryPath(collection, locale, side.slugPath),
  })
  const before = requireCollection(context.site, from)
  const after = requireCollection(context.site, to)
  const onlyIn: { from: OnlyIn[]; to: OnlyIn[] } = { from: [], to: [] }
  const changed: Changed[] = []
  const identical: Identical[] = []
  for (const page of answer.pages) {
    const at = { pageKey: page.pageKey, locale: page.locale }
    if (page.from === null || page.to === null) {
      if (page.from !== null) onlyIn.from.push({ ...at, ...placed(before, page.locale, page.from) })
      if (page.to !== null) onlyIn.to.push({ ...at, ...placed(after, page.locale, page.to) })
      continue
    }
    const sides = {
      ...at,
      from: placed(before, page.locale, page.from),
      to: placed(after, page.locale, page.to),
    }
    if (page.kind === 'identical') {
      identical.push(sides)
      continue
    }
    changed.push({
      ...sides,
      sections: sectionChanges(page.from.sections, page.to.sections),
      fields: fieldChanges(page.from.fields, page.to.fields),
    })
  }
  return { outcome: 'ok', onlyIn, changed, identical, nextCursor: answer.nextCursor }
}

type Output = Awaited<ReturnType<OperationHandler<'compare_content_versions'>>>
type OnlyIn = Output['onlyIn']['from'][number]
type Changed = Output['changed'][number]
type Identical = Output['identical'][number]
