import { HollwareError } from '@hollware/core'
import type { EntrySummaryView, TranslationSource, View } from '../ports.ts'
import { requireLocale } from './collections.ts'
import type { OperationContext } from './types.ts'

export interface TranslatedFrom {
  readonly locale: string
  readonly revision?: string | undefined
}

export interface Translating {
  readonly collection: string
  readonly locale: string
  readonly translationGroup: string | null
  readonly changeset: string | undefined
}

async function sourceEntry(
  context: OperationContext,
  target: Translating,
  locale: string,
): Promise<EntrySummaryView | null> {
  const group = target.translationGroup
  if (group === null) return null
  const inView = async (view: View) =>
    (await context.store.listTranslations(context.site.key, target.collection, group, view)).find(
      (member) => member.entry.locale === locale,
    ) ?? null
  const proposed =
    target.changeset === undefined ? null : await inView({ changeset: target.changeset })
  return proposed ?? inView('head')
}

function refused(message: string, fix: string): HollwareError {
  return new HollwareError('invalid_input', message, fix)
}

export async function sourceFor(
  context: OperationContext,
  target: Translating,
  asked: TranslatedFrom | undefined,
  kept: TranslationSource | null,
): Promise<TranslationSource | null> {
  const defaultLocale = context.site.defaultLocale
  if (target.locale === defaultLocale) {
    if (asked === undefined) return null
    throw refused(
      `An entry in ${defaultLocale}, the default locale of the site, translates no other: it is the source of its translations.`,
      'Leave translatedFrom out for an entry in the default locale.',
    )
  }
  if (asked === undefined) {
    if (kept !== null && kept.revisionId !== null) return kept
    if (target.translationGroup === null) return null
    const source = await sourceEntry(context, target, defaultLocale)
    return { locale: defaultLocale, revisionId: source?.revision.id ?? null }
  }
  requireLocale(context.site, asked.locale)
  if (asked.locale === target.locale) {
    throw refused(
      `An entry in ${target.locale} cannot be a translation of its own locale.`,
      'Name in translatedFrom the locale of the entry it translates.',
    )
  }
  if (target.translationGroup === null) {
    throw refused(
      'An entry with no translation group translates nothing.',
      'Give the entry the translation group of the entry it translates, in its frontmatter, or leave translatedFrom out.',
    )
  }
  const source = await sourceEntry(context, target, asked.locale)
  if (source === null) {
    throw refused(
      `The translation group ${JSON.stringify(target.translationGroup)} has no entry in ${asked.locale}.`,
      'Name in translatedFrom a locale the group has: get_translations lists them.',
    )
  }
  if (asked.revision === undefined) return { locale: asked.locale, revisionId: source.revision.id }
  const revision = await context.store.findRevision(context.site.key, asked.revision)
  if (revision === null || revision.entryId !== source.entry.id) {
    throw refused(
      `The revision ${asked.revision} is no revision of the entry ${source.entry.id}, in ${asked.locale}.`,
      'Name a revision of that entry, as get_entry or list_revisions give it, or leave revision out for its latest one.',
    )
  }
  return { locale: asked.locale, revisionId: revision.id }
}

export function sameSource(a: TranslationSource | null, b: TranslationSource | null): boolean {
  return a?.locale === b?.locale && a?.revisionId === b?.revisionId
}
