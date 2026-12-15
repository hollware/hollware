import type { EntrySummaryView, RevisionUnits, TranslationSource, View } from '../ports.ts'
import { fieldChanges, sectionChanges } from './content-version-compare.ts'
import { findForChange } from './revise.ts'
import type { OperationContext, OperationHandler } from './types.ts'

async function sourceIn(
  context: OperationContext,
  query: { collection: string; group: string; locale: string },
  views: readonly View[],
): Promise<EntrySummaryView | null> {
  for (const view of views) {
    const group = await context.store.listTranslations(
      context.site.key,
      query.collection,
      query.group,
      view,
    )
    const found = group.find((member) => member.entry.locale === query.locale)
    if (found !== undefined) return found
  }
  return null
}

const NO_UNITS: RevisionUnits = { schemaVersion: '', fieldHashes: {}, sections: [] }

async function unitsOf(context: OperationContext, revision: string | null): Promise<RevisionUnits> {
  if (revision === null) return NO_UNITS
  return (await context.store.unitsOf(context.site.key, revision)) ?? NO_UNITS
}

export const compareTranslation: OperationHandler<'compare_translation'> = async (
  input,
  context,
) => {
  const found = await findForChange(context, input.id, input.changeset)
  if (found === null) return { outcome: 'not_found' }
  const { entry, revision } = found
  const translation = { id: entry.id, locale: entry.locale, revision: revision.id }
  const from = revision.translatedFrom
  const group = entry.translationGroup
  if (from === null || group === null) return { outcome: 'no_source', translation }
  const views: View[] = [
    ...(input.changeset === undefined ? [] : [{ changeset: input.changeset }]),
    input.against,
  ]
  const source = await sourceIn(
    context,
    { collection: entry.collection, group, locale: from.locale },
    views,
  )
  if (source === null) {
    if (input.against === 'head') return { outcome: 'no_source', translation }
    const unpublished = await sourceIn(
      context,
      { collection: entry.collection, group, locale: from.locale },
      ['head'],
    )
    if (unpublished === null) return { outcome: 'no_source', translation }
    if (unpublished.entry.status === 'scheduled') {
      return compared(context, translation, from, unpublished)
    }
    return {
      outcome: 'ok',
      translation,
      source: {
        id: unpublished.entry.id,
        locale: from.locale,
        from: from.revisionId,
        against: null,
      },
      aligned: true,
      sections: [],
      fields: [],
    }
  }
  return compared(context, translation, from, source)
}

async function compared(
  context: OperationContext,
  translation: { id: string; locale: string; revision: string },
  from: TranslationSource,
  source: EntrySummaryView,
) {
  const against = source.revision.id
  const [before, after] =
    from.revisionId === against
      ? [NO_UNITS, NO_UNITS]
      : await Promise.all([unitsOf(context, from.revisionId), unitsOf(context, against)])
  const sections = sectionChanges(before.sections, after.sections)
  const fields = fieldChanges(before.fieldHashes, after.fieldHashes)
  return {
    outcome: 'ok' as const,
    translation,
    source: { id: source.entry.id, locale: from.locale, from: from.revisionId, against },
    aligned: sections.length === 0 && fields.length === 0,
    sections,
    fields,
  }
}
