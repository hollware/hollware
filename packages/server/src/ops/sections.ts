import {
  firstSectionIds,
  hashedSections,
  matchSections,
  type HashedSection,
  type PriorSection,
  type ProcessedMarkdown,
  type ResolvedCollection,
  type ResolvedSite,
  type SectionAmbiguity,
  type SectionPin,
} from '@hollware/core'
import type { StoredSection } from '../ports.ts'
import { processFor } from './markdown-for.ts'
import type { OperationContext } from './types.ts'

interface Ambiguity {
  readonly index: number
  readonly id: string
  readonly rivalIds: string[]
  readonly rivalIndexes: number[]
}

export interface SectionChanges {
  readonly kept: string[]
  readonly created: string[]
  readonly deleted: string[]
  readonly ambiguous: Ambiguity[]
}

function ambiguityOf(ambiguity: SectionAmbiguity): Ambiguity {
  return {
    index: ambiguity.index,
    id: ambiguity.id,
    rivalIds: [...ambiguity.rivalIds],
    rivalIndexes: [...ambiguity.rivalIndexes],
  }
}

export interface Sectioned {
  readonly ok: boolean
  readonly sections: readonly StoredSection[]
  readonly changes: SectionChanges
}

interface PriorRevision {
  readonly id: string
  readonly entryId: string
  readonly markdown: string
}

export function storedOf(
  sections: readonly HashedSection[],
  ids: readonly string[],
): StoredSection[] {
  return sections.map((section, index) => ({
    id: ids[index] ?? '',
    heading: section.heading,
    level: section.level,
    hash: section.hash,
    mdStart: section.mdStart,
    mdEnd: section.mdEnd,
    nodeStart: section.nodeStart,
    nodeEnd: section.nodeEnd,
  }))
}

export async function firstSections(
  site: ResolvedSite,
  collection: ResolvedCollection,
  entryId: string,
  markdown: string,
): Promise<StoredSection[]> {
  const processed = await processFor(site, collection, markdown)
  if (!processed.ok) return []
  const sections = await hashedSections(markdown, processed.value, collection.body.split)
  return storedOf(sections, firstSectionIds(entryId, sections))
}

async function priorOf(
  context: OperationContext,
  collection: ResolvedCollection,
  revision: PriorRevision,
): Promise<PriorSection[]> {
  const sections =
    (await context.store.unitsOf(context.site.key, revision.id))?.sections ??
    (await firstSections(context.site, collection, revision.entryId, revision.markdown))
  return sections.map((section) => ({
    id: section.id,
    heading: section.heading,
    hash: section.hash,
    markdown: revision.markdown.slice(section.mdStart, section.mdEnd),
  }))
}

export async function sectionsFor(
  context: OperationContext,
  input: {
    readonly collection: ResolvedCollection
    readonly markdown: string
    readonly processed: ProcessedMarkdown
    readonly prior: PriorRevision | null
    readonly strict?: boolean
    readonly pins?: (next: readonly HashedSection[]) => readonly SectionPin[]
  },
): Promise<Sectioned> {
  const next = await hashedSections(input.markdown, input.processed, input.collection.body.split)
  const prior = input.prior === null ? [] : await priorOf(context, input.collection, input.prior)
  const match = matchSections(prior, next, {
    seed: crypto.randomUUID(),
    strict: input.strict === true,
    pins: input.pins?.(next) ?? [],
  })
  if (!match.ok) {
    return {
      ok: false,
      sections: [],
      changes: {
        kept: [],
        created: [],
        deleted: [],
        ambiguous: match.problems.flatMap((problem) =>
          problem.kind === 'ambiguous' ? [ambiguityOf(problem)] : [],
        ),
      },
    }
  }
  return {
    ok: true,
    sections: storedOf(next, match.ids),
    changes: {
      kept: [...match.kept],
      created: [...match.created],
      deleted: [...match.deleted],
      ambiguous: match.ambiguous.map(ambiguityOf),
    },
  }
}
