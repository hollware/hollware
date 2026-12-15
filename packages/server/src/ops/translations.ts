import type { EntrySummaryView } from '../ports.ts'
import type { OperationContext } from './types.ts'

export async function translationOutdated(
  context: OperationContext,
  views: readonly EntrySummaryView[],
  changeset?: string,
): Promise<ReadonlyMap<string, boolean>> {
  const translations = views.filter(
    (view) =>
      view.entry.translationGroup !== null && view.entry.locale !== context.site.defaultLocale,
  )
  if (translations.length === 0) return new Map()
  const { view } = context
  const within =
    changeset ?? (typeof view !== 'string' && 'changeset' in view ? view.changeset : null)
  const states = await context.store.translationStates(
    context.site.key,
    translations.map((translation) => translation.revision.id),
    within === null ? 'published' : { changeset: within },
  )
  return new Map(
    translations.flatMap((translation) => {
      const state = states.get(translation.revision.id)
      return state === undefined ? [] : [[translation.entry.id, state.outdated] as const]
    }),
  )
}
