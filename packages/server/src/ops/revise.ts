import type { HashedSection, SectionPin } from '@hollware/core'
import type { Actor, EntryView } from '../ports.ts'
import { conflictAt, entrySummary, refusalVerdict, verdictView, violationOf } from './answers.ts'
import { notOpen } from './changeset-open.ts'
import { collectionOfEntry } from './collections.ts'
import { formatFor, judge, revisionOf, translationGroupOf } from './draft.ts'
import { sectionsFor } from './sections.ts'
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
  if (input.markdown === revision.markdown) return unchanged
  const { markdown, processed } = await formatFor(context.site, collection, input.markdown)
  if (markdown === revision.markdown) return unchanged
  if (!processed.ok) {
    return { outcome: 'refused', verdict: refusalVerdict('write', processed.violations) }
  }
  const verdict = await judge(
    context,
    collection,
    { locale: entry.locale, slug: entry.slug, entryId: entry.id },
    processed.value,
    'write',
    context.store.lookup(context.site.key, input.changeset ?? null),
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
  const write = {
    entryId: entry.id,
    expectedVersion: input.version,
    translationGroup: translationGroupOf(collection, processed.value.frontmatter),
    revision: await revisionOf({
      markdown,
      processed: processed.value,
      collection,
      verdict,
      actor: input.actor,
      sections: sectioned.sections,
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
