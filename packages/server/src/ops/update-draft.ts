import { actorOf } from './actor.ts'
import { conflictAt, entrySummary, refusalVerdict, verdictView, violationOf } from './answers.ts'
import { notOpen } from './changeset-open.ts'
import { collectionOfEntry } from './collections.ts'
import { formatFor, judge, revisionOf, translationGroupOf } from './draft.ts'
import { sectionsFor } from './sections.ts'
import type { OperationHandler } from './types.ts'

export const updateDraft: OperationHandler<'update_draft'> = async (input, context) => {
  const actor = actorOf(context)
  const found =
    input.changeset === undefined
      ? await context.store.findEntryById(context.site.key, input.id, 'head')
      : await context.store.findEntryByIdIn(context.site.key, input.changeset, input.id)
  if (found === null) return { outcome: 'not_found' }
  const { entry, revision } = found
  const collection = collectionOfEntry(context.site, entry)
  if (entry.version !== input.version) {
    return { outcome: 'conflict', conflict: conflictAt(entry.version, entry.headRevision) }
  }
  const unchanged = {
    outcome: 'unchanged',
    entry: entrySummary(found),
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
  })
  if (!sectioned.ok) return { outcome: 'ambiguous', sections: sectioned.changes }
  const revised = await revisionOf({
    markdown,
    processed: processed.value,
    collection,
    verdict,
    actor,
    sections: sectioned.sections,
  })
  const written =
    input.changeset === undefined
      ? await context.store.appendRevision(context.site.key, {
          entryId: entry.id,
          expectedVersion: input.version,
          translationGroup: translationGroupOf(collection, processed.value.frontmatter),
          revision: revised,
        })
      : await context.store.reviseIn(context.site.key, input.changeset, {
          entryId: entry.id,
          expectedVersion: input.version,
          translationGroup: translationGroupOf(collection, processed.value.frontmatter),
          revision: revised,
        })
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
