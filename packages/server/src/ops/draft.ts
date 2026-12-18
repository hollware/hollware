import {
  assetAltViolations,
  assetReferencesOf,
  collectionSchemaVersion,
  fieldHashes,
  formatMarkdown,
  missingAssetViolation,
  type FormattedMarkdown,
  processMarkdown,
  type EntryLookup,
  parentViolation,
  runContracts,
  type Phase,
  type ProcessedMarkdown,
  type ProcessMarkdownOptions,
  type ProcessResult,
  type ResolvedCollection,
  type ResolvedSite,
  type Verdict,
  type Violation,
  uniqueTranslationViolation,
} from '@hollware/core'
import { blocksFor } from './blocks.ts'
import type {
  Actor,
  AssetRow,
  NewRevision,
  StoredBlock,
  StoredSection,
  TranslationSource,
} from '../ports.ts'
import { takenViolation } from './route-owner.ts'
import type { OperationContext } from './types.ts'

function optionsFor(site: ResolvedSite, collection: ResolvedCollection): ProcessMarkdownOptions {
  return {
    components: [...collection.components.keys()],
    maxMarkdownBytes: collection.maxMarkdownBytes,
    routes: Object.fromEntries([...site.collections].map(([name, other]) => [name, other.routes])),
    depths: Object.fromEntries(
      [...site.collections].flatMap(([name, other]) =>
        other.nesting === null ? [] : [[name, other.nesting.maxDepth]],
      ),
    ),
  }
}

export function processFor(
  site: ResolvedSite,
  collection: ResolvedCollection,
  markdown: string,
): Promise<ProcessResult> {
  return processMarkdown(markdown, optionsFor(site, collection))
}

export function processStored(
  site: ResolvedSite,
  collection: ResolvedCollection,
  markdown: string,
): Promise<ProcessResult> {
  return processMarkdown(markdown, {
    ...optionsFor(site, collection),
    maxMarkdownBytes: Number.POSITIVE_INFINITY,
  })
}

export function formatFor(
  site: ResolvedSite,
  collection: ResolvedCollection,
  markdown: string,
): Promise<FormattedMarkdown> {
  return formatMarkdown(markdown, optionsFor(site, collection))
}

export interface Target {
  readonly locale: string
  readonly slug: string
  readonly entryId: string | null
  readonly slugPath: string
}

async function unpublishedAncestor(
  collection: ResolvedCollection,
  target: Target,
  entries: EntryLookup,
): Promise<string | null> {
  const ancestors = target.slugPath.split('/').slice(0, -1)
  if (collection.nesting === null || ancestors.length === 0) return null
  const found = await entries.lookupMany(
    ancestors.map((slug) => ({ collection: collection.name, locale: target.locale, slug })),
  )
  const index = found.findIndex((facts) => facts === null || facts.status !== 'published')
  return index === -1 ? null : (ancestors[index] ?? null)
}

async function routeTaken(
  { site, store }: OperationContext,
  collection: ResolvedCollection,
  { locale, slugPath, entryId }: Target,
): Promise<Violation | null> {
  const taken = takenViolation(site, collection, locale, slugPath)
  if (taken === null || entryId === null) return taken
  const live = await store.findEntryById(site.key, entryId, 'published')
  return live?.entry.slugPath === slugPath ? null : taken
}

export interface Within {
  readonly changeset: string | null
  readonly entries?: EntryLookup
  readonly changing?: ReadonlySet<string>
  readonly saved?: { readonly group: string | null; readonly staged: boolean }
}

async function groupTaken(
  context: OperationContext,
  collection: ResolvedCollection,
  { locale, entryId }: Target,
  frontmatter: Frontmatter,
  { changeset, changing, saved }: Within,
): Promise<Violation | null> {
  const group = saved === undefined ? translationGroupOf(collection, frontmatter) : saved.group
  const field = collection.translationGroupField ?? 'translationGroup'
  if (group === null) return null
  const site = context.site.key
  if (saved?.staged === true) {
    const place = { collection: collection.name, locale, translationGroup: group, except: entryId }
    const holder = await context.store.holderOfGroup(site, changeset, place)
    if (holder !== null) return uniqueTranslationViolation(holder, field)
  }
  const rival = (
    await context.store.listTranslations(
      site,
      collection.name,
      group,
      changeset === null ? 'published' : { changeset },
    )
  ).find(
    ({ entry }) =>
      entry.locale === locale && entry.id !== entryId && changing?.has(entry.id) !== true,
  )
  return rival === undefined ? null : publicationTaken(rival.entry.id, field)
}

function publicationTaken(holder: string, field: string): Violation {
  return {
    ...uniqueTranslationViolation(holder, field),
    message: `Another entry of this collection and locale, ${holder}, holds this translation group, so this entry cannot be published in it.`,
    fix: `Publish it once ${holder} leaves the group, in one publication with it if need be, or give ${JSON.stringify(field)} another value: a translation group publishes one entry per locale.`,
    code: 'unique-translation.publication',
  }
}

export async function judge(
  context: OperationContext,
  collection: ResolvedCollection,
  target: Target,
  markdown: ProcessedMarkdown,
  phase: Phase,
  within: Within,
): Promise<Verdict> {
  const entries = within.entries ?? context.store.lookup(context.site.key, within.changeset)
  const verdict = await runContracts({
    site: context.site,
    collection,
    locale: target.locale,
    slug: target.slug,
    entryId: target.entryId,
    phase,
    markdown,
    entries,
  })
  const parent = phase === 'publish' ? await unpublishedAncestor(collection, target, entries) : null
  const assets = await assetsNamed(context, markdown)
  const imagesHaveAlt = collection.contracts.find(
    (contract) => contract.rule?.name === 'images-have-alt',
  )
  const unlocalized =
    imagesHaveAlt === undefined || !(imagesHaveAlt.phases ?? ['write', 'publish']).includes(phase)
      ? []
      : assetAltViolations({
          markdown,
          locale: target.locale,
          defaultLocale: context.site.defaultLocale,
          contract: imagesHaveAlt.id,
          assets: assets.rows,
        })
  const layouts =
    Object.keys(context.site.layouts).length === 0
      ? []
      : (await import('./recipes.ts')).layoutViolations(
          context.site,
          collection,
          markdown.frontmatter,
        )
  const path = phase === 'publish' ? await routeTaken(context, collection, target) : null
  const group =
    phase === 'publish'
      ? await groupTaken(context, collection, target, markdown.frontmatter, within)
      : null
  const found = [
    ...assets.missing,
    ...(group === null ? [] : [group]),
    ...layouts,
    ...(path === null ? [] : [path]),
    ...(parent === null
      ? []
      : [
          parentViolation('unpublished', {
            parent,
            maxDepth: collection.nesting?.maxDepth ?? null,
          }),
        ]),
  ]
  if (found.length === 0 && unlocalized.length === 0) return verdict
  return {
    ...verdict,
    ok: verdict.ok && found.length === 0,
    errors: [...verdict.errors, ...found],
    warnings: [...verdict.warnings, ...unlocalized],
  }
}

async function assetsNamed(
  context: OperationContext,
  markdown: ProcessedMarkdown,
): Promise<{ readonly missing: Violation[]; readonly rows: ReadonlyMap<string, AssetRow> }> {
  const media = context.media ?? null
  const references = media === null ? [] : assetReferencesOf(markdown)
  if (media === null || references.length === 0) return { missing: [], rows: new Map() }
  const rows = new Map(
    (
      await media.catalog.byIds(
        context.site.key,
        references.map((reference) => reference.id),
      )
    ).map((row) => [row.id, row]),
  )
  return {
    missing: references
      .filter((reference) => !rows.has(reference.id))
      .map((reference) => missingAssetViolation(reference)),
    rows,
  }
}

type Frontmatter = Readonly<Record<string, unknown>>

export function translationGroupOf(
  collection: ResolvedCollection,
  frontmatter: Frontmatter,
): string | null {
  const field = collection.translationGroupField
  const value = field === null ? undefined : frontmatter[field]
  return typeof value === 'string' && value !== '' ? value : null
}

export function tagsOf(collection: ResolvedCollection, frontmatter: Frontmatter): string[] {
  const field = collection.tagsField
  const value = field === null ? undefined : frontmatter[field]
  return Array.isArray(value) && value.every((tag): tag is string => typeof tag === 'string')
    ? value
    : []
}

export function sortKeyOf(collection: ResolvedCollection, frontmatter: Frontmatter): string | null {
  const field = collection.sortByField
  const value = field === null ? undefined : frontmatter[field]
  return typeof value === 'string' ? value : null
}

export async function revisionOf(input: {
  readonly markdown: string
  readonly processed: ProcessedMarkdown
  readonly collection: ResolvedCollection
  readonly verdict: Verdict
  readonly actor: Actor
  readonly sections: readonly StoredSection[]
  readonly blocks?: readonly StoredBlock[]
  readonly translatedFrom: TranslationSource | null
}): Promise<NewRevision> {
  const { processed } = input
  return {
    markdown: input.markdown,
    frontmatter: processed.frontmatter,
    document: processed.document,
    comarkVersion: processed.comarkVersion,
    pipelineVersion: processed.pipelineVersion,
    wordCount: processed.extracted.words,
    codeWords: processed.extracted.codeWords,
    verdict: input.verdict,
    tags: tagsOf(input.collection, processed.frontmatter),
    actor: input.actor,
    schemaVersion: await collectionSchemaVersion(input.collection),
    fieldHashes: await fieldHashes(processed.frontmatter),
    sections: input.sections,
    ...(input.blocks === undefined || input.blocks.length === 0 ? {} : { blocks: input.blocks }),
    translatedFrom: input.translatedFrom,
  }
}

export function isTyped(collection: ResolvedCollection): boolean {
  for (const component of collection.components.values()) {
    if (component.block !== undefined) return true
  }
  return false
}

export async function typedBlocks(
  context: Pick<OperationContext, 'site' | 'store'>,
  input: Parameters<typeof blocksFor>[1],
): Promise<readonly StoredBlock[]> {
  if (!isTyped(input.collection)) return []
  const blocked = await blocksFor(context, input)
  if (blocked.ok) return blocked.blocks
  throw new Error(`The blocks of a revision did not match: ${JSON.stringify(blocked.problems)}`)
}
