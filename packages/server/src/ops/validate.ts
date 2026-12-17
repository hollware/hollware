import { HollwareError, uniqueSlugViolation, uniqueTranslationViolation } from '@hollware/core'
import { refusalVerdict, verdictView } from './answers.ts'
import { requireCollection, requireLocale } from './collections.ts'
import { requireOpen } from './changeset-open.ts'
import { judge, processFor, translationGroupOf } from './draft.ts'
import type { OperationHandler } from './types.ts'

export const validate: OperationHandler<'validate'> = async (input, context) => {
  const collection = requireCollection(context.site, input.collection)
  requireLocale(context.site, input.locale)
  const processed = await processFor(context.site, collection, input.markdown)
  if (!processed.ok) {
    return { outcome: 'ok', verdict: refusalVerdict('publish', processed.violations) }
  }
  const ref = { collection: input.collection, locale: input.locale, slug: input.slug }
  const changeset = input.changeset ?? null
  if (changeset !== null) await requireOpen(context, changeset)
  const changed =
    input.id === undefined
      ? null
      : changeset === null
        ? await context.store.findEntryById(context.site.key, input.id, 'head')
        : await context.store.findEntryByIdIn(context.site.key, changeset, input.id)
  if (input.id !== undefined) {
    const entry = changed?.entry
    if (entry === undefined || entry.collection !== ref.collection || entry.locale !== ref.locale) {
      throw new HollwareError(
        'invalid_input',
        `The ${ref.collection} collection has no entry ${input.id} in ${ref.locale}.`,
        'Give the id get_entry or list_entries answered for an entry of this collection and locale, or leave id out to check a new entry.',
      )
    }
  }
  const holder =
    changed?.entry.slug === ref.slug
      ? null
      : changeset === null
        ? await context.store.findEntry(context.site.key, ref, 'head')
        : await context.store.findEntryIn(context.site.key, changeset, ref)
  if (holder !== null) {
    return {
      outcome: 'ok',
      verdict: refusalVerdict('publish', [uniqueSlugViolation(holder.entry.id)]),
    }
  }
  const entryId = changed?.entry.id ?? null
  const group = translationGroupOf(collection, processed.value.frontmatter)
  const field = collection.translationGroupField
  if (group !== null && field !== null) {
    const translations = await context.store.listTranslations(
      context.site.key,
      ref.collection,
      group,
      'head',
    )
    const taken = translations.find(
      (other) => other.entry.locale === ref.locale && other.entry.id !== entryId,
    )
    if (taken !== undefined) {
      return {
        outcome: 'ok',
        verdict: refusalVerdict('publish', [uniqueTranslationViolation(taken.entry.id, field)]),
      }
    }
  }
  const verdict = await judge(
    context,
    collection,
    {
      locale: ref.locale,
      slug: ref.slug,
      entryId,
      ...(changed === null
        ? {}
        : { slugPath: [...changed.entry.slugPath.split('/').slice(0, -1), ref.slug].join('/') }),
    },
    processed.value,
    'publish',
    context.store.lookup(context.site.key, changeset),
  )
  return { outcome: 'ok', verdict: verdictView(verdict) }
}
