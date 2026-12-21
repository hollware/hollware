import { HollwareError } from '@hollware/core'
import type { BlockPin, HashedSection, OutlinedBlock, SectionPin } from '@hollware/core'
import type { Actor, EntryView } from '../ports.ts'
import { conflictAt, entrySummary, refusalVerdict, verdictView, violationOf } from './answers.ts'
import { notOpen } from './changeset-open.ts'
import { collectionOfEntry } from './collections.ts'
import { judge, revisionOf, translationGroupOf, typedBlocks } from './draft.ts'
import { formatFor } from './markdown-for.ts'
import { sectionsFor } from './sections.ts'
import { sameSource, sourceFor, type TranslatedFrom } from './translation-source.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export type Revised = Omit<Awaited<ReturnType<OperationHandler<'update_draft'>>>, 'receipt'>

export interface Revision {
  readonly actor: Actor
  readonly found: EntryView
  readonly version: number
  readonly markdown: string
  readonly changeset: string | undefined
  readonly strictSections?: boolean
  readonly pins?: (next: readonly HashedSection[]) => readonly SectionPin[]
  readonly blockPins?: (next: readonly OutlinedBlock[]) => readonly BlockPin[]
  readonly translatedFrom?: TranslatedFrom | undefined
}

export function findForChange(
  context: OperationContext,
  id: string,
  changeset: string | undefined,
): Promise<EntryView | null> {
  return changeset === undefined
    ? context.store.findEntryById(context.site.key, id, 'head')
    : context.store.findEntryByIdIn(context.site.key, changeset, id)
}

export async function revise(context: OperationContext, input: Revision): Promise<Revised> {
  const { entry, revision } = input.found
  const collection = collectionOfEntry(context.site, entry)
  const unchanged = {
    outcome: 'unchanged',
    entry: entrySummary(input.found),
    markdown: revision.markdown,
    verdict: verdictView(revision.verdict),
  } as const
  const named = {}
  const source = (translationGroup: string | null, staging?: string) =>
    sourceFor(
      context,
      {
        collection: entry.collection,
        locale: entry.locale,
        translationGroup,
        changeset: input.changeset,
        entry: staging,
      },
      input.translatedFrom,
      revision.translatedFrom,
      named,
    )
  const kept = async () =>
    input.translatedFrom === undefined ||
    sameSource(
      await source(revision.translationGroup, entry.id).catch((error: unknown) => {
        if (error instanceof HollwareError && error.code === 'invalid_input') {
          return source(revision.translationGroup)
        }
        throw error
      }),
      revision.translatedFrom,
    )
  if (input.markdown === revision.markdown && (await kept())) return unchanged
  const { markdown, processed } = await formatFor(context.site, collection, input.markdown)
  if (markdown !== input.markdown && markdown === revision.markdown && (await kept()))
    return unchanged
  if (!processed.ok) {
    return { outcome: 'refused', verdict: refusalVerdict('write', processed.violations) }
  }
  const verdict = await judge(
    context,
    collection,
    { locale: entry.locale, slug: entry.slug, entryId: entry.id, slugPath: entry.slugPath },
    processed.value,
    'write',
    { changeset: input.changeset ?? null },
  )
  const sectioned = await sectionsFor(context, {
    collection,
    markdown,
    processed: processed.value,
    prior: revision,
    strict: input.strictSections === true,
    ...(input.pins === undefined ? {} : { pins: input.pins }),
  })
  if (!sectioned.ok) return { outcome: 'ambiguous', sections: sectioned.changes }
  const translationGroup = translationGroupOf(collection, processed.value.frontmatter)
  const write = {
    entryId: entry.id,
    expectedVersion: input.version,
    translationGroup,
    revision: await revisionOf({
      markdown,
      processed: processed.value,
      collection,
      verdict,
      actor: input.actor,
      sections: sectioned.sections,
      blocks: await typedBlocks(context, {
        collection,
        processed: processed.value,
        entryId: entry.id,
        sources: [revision],
        ...(input.blockPins === undefined ? {} : { pins: input.blockPins }),
      }),
      translatedFrom: await source(translationGroup, entry.id),
    }),
  }
  const written =
    input.changeset === undefined
      ? await context.store.appendRevision(context.site.key, write)
      : await context.store.reviseIn(context.site.key, input.changeset, write)
  switch (written.outcome) {
    case 'saved':
      return {
        outcome: 'saved',
        entry: entrySummary(written.view),
        markdown,
        verdict: verdictView(verdict),
        sections: sectioned.changes,
      }
    case 'conflict':
      return {
        outcome: 'conflict',
        conflict: conflictAt(written.currentVersion, written.headRevision),
      }
    case 'not_found':
      return { outcome: 'not_found' }
    case 'taken':
    case 'too_large':
      return {
        outcome: 'refused',
        verdict: refusalVerdict('write', [violationOf(written, collection)]),
      }
    case 'not_open':
      throw notOpen(input.changeset ?? '')
  }
}
