import { HollwareError } from '@hollware/core'
import { summaryFor } from './automatic.ts'
import { forReaders } from './asset-reads.ts'
import { requireCollection, seen } from './collections.ts'
import { translationOutdated } from './translations.ts'
import type { OperationHandler } from './types.ts'

export const getTranslations: OperationHandler<'get_translations'> = async (input, context) => {
  const collection = requireCollection(context.site, input.collection)
  if (collection.translationGroupField === null) {
    throw new HollwareError(
      'invalid_input',
      `The collection ${JSON.stringify(collection.name)} has no translations, so its entries belong to no translation group.`,
      'describe_site shows translationGroupField as null for this collection: read its entries with get_entry or list_entries instead.',
    )
  }
  const stored = await context.store.listTranslations(
    context.site.key,
    input.collection,
    input.translationGroup,
    context.view,
  )
  const members = context.view === 'head' ? stored : seen(context, stored, collection.name)
  const group = members.filter(
    ({ entry }, at) => members.findIndex((member) => member.entry.locale === entry.locale) === at,
  )
  if (group.length === 0) return { outcome: 'not_found' }
  const outdated = await translationOutdated(context, group)
  return {
    outcome: 'ok',
    entries: group.map((entry) => {
      const stale = outdated.get(entry.entry.id)
      return forReaders(context, {
        ...summaryFor(context, entry),
        ...(stale === undefined ? {} : { translationOutdated: stale }),
      })
    }),
  }
}
