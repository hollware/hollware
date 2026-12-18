import type { EntrySummaryView, RevisionUnits, TranslationSource } from '../ports.ts'
import { fieldChanges, sectionChanges } from './content-version-compare.ts'
import { findForChange } from './revise.ts'
import { memberIn, takenOver } from './translation-source.ts'
import type { OperationContext, OperationHandler } from './types.ts'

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
  const group = revision.translationGroup
  if (from === null || group === null) return { outcome: 'no_source', translation }
  const place = {
    collection: entry.collection,
    group,
    locale: from.locale,
    changeset: input.changeset,
  }
  const staged =
    input.changeset === undefined
      ? null
      : await memberIn(context, place, [{ changeset: input.changeset }], true)
  const source = staged ?? (await memberIn(context, place, [input.against]))
  if (source === null) {
    if (input.against === 'head') return { outcome: 'no_source', translation }
    for (const waiting of await context.store.waitingTranslations(
      context.site.key,
      entry.collection,
      group,
      input.changeset,
    )) {
      if (waiting.entry.locale !== from.locale) continue
      if (!(await takenOver(context, input.changeset, waiting.entry.id))) {
        return compared(context, translation, from, waiting)
      }
    }
    const unpublished = await memberIn(context, place, ['head'])
    if (unpublished === null) return { outcome: 'no_source', translation }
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
