import { outOfReach, type Hollware, type ToolOutput } from './hollware.ts'
import type { Memory } from './memory.ts'
import type { Model } from './model.ts'
import { readableEntriesOf } from './listing.ts'
import { list, number, record, text, type Json } from './read.ts'

export const FIX_ROUNDS = 2

export const TRANSLATOR_PROMPT = [
  'You translate a Markdown file of a website into another language.',
  'Answer with the whole translated file and nothing else: no code fence around it, no comment.',
  'Keep the frontmatter between its --- lines, with the same keys. Translate the values a reader sees, such as title and description;',
  'keep dates, tags, identifiers and the value of the translation group exactly as they are.',
  'Put a frontmatter value in double quotes when it holds a colon or starts with a symbol.',
  'Keep Markdown structure, links, code blocks and components (lines that start with ::) as they are; translate only their text.',
  'Write naturally, as a native speaker would, in the voice of the style guide.',
].join(' ')

export function slugOf(title: string): string {
  return (
    title
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
      .replace(/-+$/, '') || 'translation'
  )
}

export function unfenced(answer: string): string {
  const trimmed = answer.trim()
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/.exec(trimmed)
  return `${(fenced?.[1] ?? trimmed).trimEnd()}\n`
}

function titleOf(markdown: string): string | null {
  return /^title:\s*["']?(.+?)["']?\s*$/m.exec(markdown)?.[1] ?? null
}

function problemsOf(verdict: Json): string {
  return list(verdict['errors'])
    .map(
      (error) =>
        `- ${String(error['path'])}: ${String(error['message'])} Fix: ${String(error['fix'])}`,
    )
    .join('\n')
}

export interface TranslatorDeps {
  readonly hollware: Hollware
  readonly model: Model
  readonly memory: Memory
}

export const REFRESH_PROMPT = [
  'You bring the translation of a Markdown file of a website up to date with its source, which changed since it was translated.',
  'Answer with the whole translated file and nothing else: no code fence around it, no comment.',
  'Translate only what the source changed: each section and field named as changed or added, in the place the source has it; drop a removed section and move a moved one.',
  'Keep every other line of the translation exactly as it is.',
  'Keep the frontmatter between its --- lines, with the same keys; keep dates, tags, identifiers and the value of the translation group exactly as they are.',
  'Write naturally, as a native speaker would, in the voice of the style guide.',
].join(' ')

interface TranslatedCollection {
  readonly name: string
  readonly style: string
  readonly byLocale: ReadonlyMap<string, readonly Json[]>
}

interface SiteLocales {
  readonly locales: readonly string[]
  readonly sourcesOf: (locale: string) => readonly string[]
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []
}

function localesOf(site: Json): SiteLocales {
  const locales = strings(site['locales'])
  const defaultLocale = text(site['defaultLocale'])
  const fallbacks = record(site['localeFallbacks'])
  return {
    locales,
    sourcesOf: (locale) =>
      [
        ...new Set([
          ...strings(fallbacks[locale]),
          ...(defaultLocale === null ? [] : [defaultLocale]),
          ...locales,
        ]),
      ].filter((other) => other !== locale),
  }
}

async function translatedCollections(
  deps: TranslatorDeps,
): Promise<{ readonly site: Json; readonly collections: TranslatedCollection[] }> {
  const site = record((await deps.hollware.call('describe_site', {}))['site'])
  const locales = strings(site['locales'])
  const collections: TranslatedCollection[] = []
  for (const collection of list(site['collections'])) {
    const name = text(collection['name'])
    if (name === null || text(collection['translationGroupField']) === null) continue
    const byLocale = new Map<string, Json[]>()
    for (const locale of locales) {
      const entries = await readableEntriesOf(deps.hollware, { collection: name, locale })
      if (entries !== null) byLocale.set(locale, entries)
    }
    collections.push({
      name,
      style: text(collection['styleGuide']) ?? text(site['styleGuide']) ?? '(none)',
      byLocale,
    })
  }
  return { site, collections }
}

function groupsOf(collection: TranslatedCollection): Map<string, Map<string, Json>> {
  const groups = new Map<string, Map<string, Json>>()
  for (const [locale, entries] of collection.byLocale) {
    for (const entry of entries) {
      const group = text(entry['translationGroup'])
      if (group === null) continue
      const members = groups.get(group) ?? new Map<string, Json>()
      members.set(locale, entry)
      groups.set(group, members)
    }
  }
  return groups
}

async function markdownOf(
  deps: TranslatorDeps,
  query: { readonly collection: string; readonly locale: string; readonly slug: unknown },
  published: boolean,
): Promise<{ readonly markdown: string; readonly revision: string | null } | null> {
  const entry = record((await deps.hollware.call('get_entry', { ...query, published }))['entry'])
  const markdown = text(entry['markdown'])
  return markdown === null ? null : { markdown, revision: text(entry['revision']) }
}

/**
 * For each translation group of a collection with translations that lacks a locale of the site,
 * writes the translation as a draft from the published entry of the first locale it falls back to
 * that has one (its localeFallbacks, then the default locale, then any locale), records that
 * revision as its source, fixes what the contracts refuse up to `FIX_ROUNDS` times, and asks a
 * person to review it, at most `limit` a run. It reads each locale's entries in one listing, so a
 * run stays within the fifty calls a free Worker has; an entry of any status in a locale counts as
 * the translation, and the memory keeps what was tried, once it was saved or refused: a run that
 * stops before tries it again.
 */
export async function translateMissing(
  deps: TranslatorDeps,
  options: { readonly limit?: number } = {},
): Promise<{ readonly drafted: number; readonly sentToReview: number }> {
  const limit = options.limit ?? 2
  const { site, collections } = await translatedCollections(deps)
  const { locales, sourcesOf } = localesOf(site)
  const defaultLocale = text(site['defaultLocale'])
  let drafted = 0
  let sentToReview = 0
  for (const collection of collections) {
    const name = collection.name
    for (const members of groupsOf(collection).values()) {
      for (const locale of locales) {
        if (members.has(locale) || !collection.byLocale.has(locale)) continue
        const source = sourcesOf(locale).find(
          (other) => members.get(other)?.['status'] === 'published',
        )
        const entry = source === undefined ? undefined : members.get(source)
        const id = text(entry?.['id'])
        if (source === undefined || entry === undefined || id === null) continue
        if (drafted >= limit) return { drafted, sentToReview }
        const key = `translated:${id}:${locale}`
        if ((await deps.memory.get(key)) !== null) continue
        try {
          const read = await markdownOf(
            deps,
            { collection: name, locale: source, slug: entry['slug'] },
            true,
          )
          if (read === null) continue
          const translated = unfenced(
            await deps.model([
              { role: 'system', content: TRANSLATOR_PROMPT },
              {
                role: 'user',
                content: `Translate from ${source} into ${locale}.\n\nStyle guide:\n${collection.style}\n\nFile:\n\n${read.markdown}`,
              },
            ]),
          )
          const translatedFrom =
            locale === defaultLocale || read.revision === null
              ? {}
              : { translatedFrom: { locale: source, revision: read.revision } }
          const slug = slugOf(titleOf(translated) ?? String(entry['slug']))
          let saved: ToolOutput = await deps.hollware.call('create_draft', {
            collection: name,
            locale,
            slug,
            markdown: translated,
            ...translatedFrom,
          })
          if (saved['outcome'] === 'refused') {
            saved = await deps.hollware.call('create_draft', {
              collection: name,
              locale,
              slug: `${slug}-${locale}`,
              markdown: translated,
              ...translatedFrom,
            })
          }
          await deps.memory.put(key, String(saved['outcome']), 90 * 86_400)
          if (saved['outcome'] !== 'saved') continue
          drafted += 1
          if (await fixAndAsk(deps, saved, name, locale)) sentToReview += 1
        } catch (error) {
          if (!outOfReach(error)) throw error
        }
      }
    }
  }
  return { drafted, sentToReview }
}

function changesOf(compared: ToolOutput): string {
  return [
    ...list(compared['sections']).map(
      (section) =>
        `- section ${String(section['change'])}: ${String(section['heading'] ?? section['id'])}`,
    ),
    ...strings(compared['fields']).map((field) => `- field changed: ${field}`),
  ].join('\n')
}

/**
 * For each translation its source left behind (translationOutdated), reads what changed with
 * compare_translation, has the model translate only those sections and fields into the
 * translation, saves it as made from the revision of the source compared against, fixes what the
 * contracts refuse up to `FIX_ROUNDS` times, and asks a person to review it, at most `limit` a run.
 * It never publishes; the memory keeps each source revision a translation was refreshed from.
 */
export async function refreshOutdated(
  deps: TranslatorDeps,
  options: { readonly limit?: number } = {},
): Promise<{ readonly refreshed: number; readonly sentToReview: number }> {
  const limit = options.limit ?? 2
  const { collections } = await translatedCollections(deps)
  let refreshed = 0
  let sentToReview = 0
  for (const collection of collections) {
    const name = collection.name
    const groups = groupsOf(collection)
    for (const [locale, entries] of collection.byLocale) {
      for (const entry of entries) {
        const id = text(entry['id'])
        if (entry['translationOutdated'] !== true || id === null) continue
        if (refreshed >= limit) return { refreshed, sentToReview }
        try {
          const compared = await deps.hollware.call('compare_translation', { id })
          const source = record(compared['source'])
          const against = text(source['against'])
          const sourceLocale = text(source['locale'])
          if (compared['aligned'] !== false || against === null || sourceLocale === null) continue
          const key = `refreshed:${id}:${against}`
          if ((await deps.memory.get(key)) !== null) continue
          const group = text(entry['translationGroup'])
          const sourceEntry = group === null ? undefined : groups.get(group)?.get(sourceLocale)
          if (sourceEntry === undefined) continue
          const query = { collection: name, slug: sourceEntry['slug'], locale: sourceLocale }
          const [now, current] = await Promise.all([
            markdownOf(deps, query, sourceEntry['status'] === 'published'),
            markdownOf(deps, { collection: name, locale, slug: entry['slug'] }, false),
          ])
          if (now === null || current === null) continue
          const updated = unfenced(
            await deps.model([
              { role: 'system', content: REFRESH_PROMPT },
              {
                role: 'user',
                content: `The source, in ${sourceLocale}, changed:\n${changesOf(compared)}\n\nStyle guide:\n${collection.style}\n\nThe source as it is now:\n\n${now.markdown}\n\nThe translation, in ${locale}:\n\n${current.markdown}`,
              },
            ]),
          )
          const saved = await deps.hollware.call('update_draft', {
            id,
            version: entry['version'],
            markdown: updated,
            translatedFrom: { locale: sourceLocale, revision: against },
          })
          await deps.memory.put(key, String(saved['outcome']), 90 * 86_400)
          if (saved['outcome'] !== 'saved') continue
          refreshed += 1
          if (await fixAndAsk(deps, saved, name, locale)) sentToReview += 1
        } catch (error) {
          if (!outOfReach(error)) throw error
        }
      }
    }
  }
  return { refreshed, sentToReview }
}

async function fixAndAsk(
  deps: TranslatorDeps,
  saved: ToolOutput,
  collection: string,
  locale: string,
): Promise<boolean> {
  let entry = record(saved['entry'])
  let verdict = record(saved['verdict'])
  for (let round = 0; round < FIX_ROUNDS && verdict['ok'] === false; round++) {
    const current = text(
      record(
        (await deps.hollware.call('get_entry', { collection, locale, slug: entry['slug'] }))[
          'entry'
        ],
      )['markdown'],
    )
    if (current === null) return false
    const fixed = unfenced(
      await deps.model([
        { role: 'system', content: TRANSLATOR_PROMPT },
        {
          role: 'user',
          content: `The contracts of the site refuse this file. Fix these problems, change nothing else, and answer with the whole file.\n\n${problemsOf(verdict)}\n\nFile:\n\n${current}`,
        },
      ]),
    )
    const updated = await deps.hollware.call('update_draft', {
      id: entry['id'],
      version: entry['version'],
      markdown: fixed,
    })
    if (updated['outcome'] !== 'saved') return false
    entry = record(updated['entry'])
    verdict = record(updated['verdict'])
  }
  if (verdict['ok'] === false) return false
  const version = number(entry['version'])
  let asked = await deps.hollware.call('request_review', { id: entry['id'], version })
  if (asked['outcome'] === 'needs_acknowledgement') {
    const warnings = list(record(asked['verdict'])['warnings']).map((warning) => ({
      contract: warning['contract'],
      path: warning['path'],
    }))
    asked = await deps.hollware.call('request_review', {
      id: entry['id'],
      version,
      acknowledgeWarnings: warnings,
    })
  }
  return asked['outcome'] === 'pending_review'
}
