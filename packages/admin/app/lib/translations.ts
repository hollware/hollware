import { ApiError, type Api, type Output } from './api.ts'

type Summary = Output<'list_entries'>['entries'][number]
type Compared = Output<'compare_translation'>

export interface SourceChanges {
  readonly source: { readonly id: string; readonly locale: string; readonly against: string }
  readonly sections: NonNullable<Compared['sections']>
  readonly fields: readonly string[]
  readonly translatedAt: string | null
  readonly before: string
  readonly now: string
}

export async function sourceChanges(
  api: Api,
  id: string,
  signal?: AbortSignal,
): Promise<SourceChanges | null> {
  const compared = await absent(api.call('compare_translation', { id }, signal), 'no_source')
  const source = compared?.source
  if (source === undefined || source.against === null) return null
  const against = source.against
  const [before, now] = await Promise.all([
    source.from === null ? null : revisionOf(api, source.from, signal),
    revisionOf(api, against, signal),
  ])
  return {
    source: { id: source.id, locale: source.locale, against },
    sections: compared?.sections ?? [],
    fields: compared?.fields ?? [],
    translatedAt: before?.createdAt ?? null,
    before: before?.markdown ?? '',
    now: now?.markdown ?? '',
  }
}

async function revisionOf(api: Api, id: string, signal?: AbortSignal) {
  return (await api.call('get_revision', { id }, signal)).revision ?? null
}

export function sourceLocaleOf(
  locale: string,
  site: {
    readonly defaultLocale: string
    readonly localeFallbacks?: Readonly<Record<string, readonly string[]>> | undefined
  },
  translated: readonly string[],
): string | undefined {
  return [...(site.localeFallbacks?.[locale] ?? []), site.defaultLocale].find(
    (candidate) => candidate !== locale && translated.includes(candidate),
  )
}

export async function markUpToDate(
  api: Api,
  translation: { readonly id: string; readonly version: number; readonly markdown: string },
  source: SourceChanges['source'],
): Promise<Output<'update_draft'>['outcome']> {
  const answer = await api.call('update_draft', {
    id: translation.id,
    version: translation.version,
    markdown: translation.markdown,
    translatedFrom: { locale: source.locale, revision: source.against },
  })
  return answer.outcome
}

export interface Translated {
  readonly collection: string
  readonly locale: string
  readonly slugPath: string
  readonly translationGroup: string | null
}

export interface TranslatedCollection {
  readonly singleton?: boolean
  readonly translationGroupField: string | null
}

export async function translationsOf(
  api: Api,
  entry: Translated,
  collection: TranslatedCollection,
  locales: readonly string[],
  signal?: AbortSignal,
): Promise<Summary[]> {
  const found = await translationsFound(api, entry, collection, locales, signal)
  const rank = (locale: string) => {
    const index = locales.indexOf(locale)
    return index === -1 ? locales.length : index
  }
  return found.toSorted((a, b) => rank(a.locale) - rank(b.locale))
}

async function translationsFound(
  api: Api,
  entry: Translated,
  collection: TranslatedCollection,
  locales: readonly string[],
  signal?: AbortSignal,
): Promise<Summary[]> {
  if (entry.translationGroup !== null && collection.translationGroupField !== null) {
    const answer = await absent(
      api.call(
        'get_translations',
        { collection: entry.collection, translationGroup: entry.translationGroup },
        signal,
      ),
    )
    return answer?.entries ?? []
  }
  if (collection.singleton === true) {
    const answer = await api.call(
      'list_entries',
      { collection: entry.collection, limit: 100 },
      signal,
    )
    return answer.entries
  }
  const found = await Promise.all(
    locales.map(async (locale) => {
      const answer = await absent(
        api.call(
          'get_entry',
          { collection: entry.collection, locale, slug: entry.slugPath },
          signal,
        ),
      )
      return answer?.entry ?? null
    }),
  )
  return found.filter((other) => other !== null)
}

async function absent<Answer>(
  answer: Promise<Answer>,
  ...codes: readonly string[]
): Promise<Answer | null> {
  try {
    return await answer
  } catch (error) {
    if (error instanceof ApiError && (error.code === 'not_found' || codes.includes(error.code)))
      return null
    throw error
  }
}
