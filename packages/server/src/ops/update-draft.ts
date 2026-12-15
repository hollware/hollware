import { actorOf } from './actor.ts'
import { conflictAt } from './answers.ts'
import { findForChange, revise } from './revise.ts'
import type { OperationHandler } from './types.ts'

export const updateDraft: OperationHandler<'update_draft'> = async (input, context) => {
  const actor = actorOf(context)
  const found = await findForChange(context, input.id, input.changeset)
  if (found === null) return { outcome: 'not_found' }
  if (found.entry.version !== input.version) {
    return {
      outcome: 'conflict',
      conflict: conflictAt(found.entry.version, found.entry.headRevision),
    }
  }
  return revise(context, {
    actor,
    found,
    version: input.version,
    markdown: input.markdown,
    changeset: input.changeset,
    strictSections: input.strictSections === true,
    translatedFrom: input.translatedFrom,
  })
}
