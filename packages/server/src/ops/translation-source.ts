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

export async function memberIn(
  context: OperationContext,
  place: {
    readonly collection: string
    readonly group: string
    readonly locale: string
    readonly changeset: string | undefined
  },
  views: readonly View[],
  stagedOnly = false,
): Promise<EntrySummaryView | null> {
  const site = context.site.key
  const { collection, group, locale, changeset } = place
  for (const view of views) {
    const members = (await context.store.listTranslations(site, collection, group, view)).filter(
      (member) => member.entry.locale === locale,
    )
    for (const found of members) {
      if (changeset === undefined) return found
      const held = await context.store.findEntryByIdIn(site, changeset, found.entry.id)
      const staged = held?.revised === true && !held.unpublish
      const gone = staged && held.entry.translationGroup !== group
      const taken = held?.unpublish === true && view === 'published'
      if (stagedOnly && !staged) continue
      const left = held?.changed === true && found.entry.translationGroup !== group
      if (!gone && !taken && !left) return found
    }
  }
  return null
}

export async function takenOver(
  context: OperationContext,
  changeset: string | undefined,
  entry: string,
): Promise<boolean> {
  if (changeset === undefined) return false
  return (await context.store.findEntryByIdIn(context.site.key, changeset, entry))?.changed === true
}

async function sourceEntry(
  context: OperationContext,
  target: Translating,
  locale: string,
): Promise<EntrySummaryView | null> {
  const group = target.translationGroup
  if (group === null) return null
  const { collection, changeset } = target
  const place = { collection, group, locale, changeset }
  const staged =
    changeset === undefined ? null : await memberIn(context, place, [{ changeset }], true)
  return staged ?? memberIn(context, place, ['head', 'published'])
}

async function isSource(
  context: OperationContext,
  { collection, translationGroup: group, changeset }: Translating,
  source: EntrySummaryView,
  entry: string,
): Promise<boolean> {
  if (entry === source.entry.id) return true
  if (group === null) return false
  const place = { collection, group, locale: source.entry.locale, changeset }
  const others = await Promise.all(
    (['head', 'published'] as const).map((view) => memberIn(context, place, [view])),
  )
  if (others.some((other) => other?.entry.id === entry)) return true
  const waiting = await context.store.waitingTranslations(context.site.key, collection, group)
  const waits = waiting.some(
    ({ entry: member }) => member.id === entry && member.locale === source.entry.locale,
  )
  return waits && !(await takenOver(context, changeset, entry))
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
  if (asked.revision === source.revision.id) {
    return { locale: asked.locale, revisionId: source.revision.id }
  }
  const revision = await context.store.findRevision(context.site.key, asked.revision)
  if (revision === null || !(await isSource(context, target, source, revision.entryId))) {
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
