import { HollwareError } from '@hollware/core'
import type { ChangesetEntryView } from '../ports.ts'
import { entrySummary } from './answers.ts'
import { generationOf } from './changesets.ts'
import { planPort } from './port-plan.ts'
import { choicesOf, planItem, tooLarge, type Choices } from './rebase.ts'
import type { OperationContext, OperationHandler } from './types.ts'

async function planOf(
  context: OperationContext,
  changeset: string,
  view: ChangesetEntryView,
  choices: Choices,
) {
  if (view.port === null) {
    const plan = await planItem(context, changeset, view, choices)
    return plan === null || !plan.ok
      ? plan
      : { ok: true as const, kind: 'rebase' as const, item: plan.item, written: plan.written }
  }
  const source = await context.store.portSource(context.site.key, view.port.revision, changeset)
  if (source === null) {
    throw new HollwareError(
      'internal',
      `The revision ${view.port.revision} that the entry ${view.entry.id} ports is gone.`,
      'Read the ChangeSet again with get_changeset.',
    )
  }
  const plan = await planPort(context, changeset, view, source, choices)
  return plan.ok
    ? { ok: true as const, kind: 'port' as const, item: plan.item, written: plan.written }
    : plan
}

export const resolveItem: OperationHandler<'resolve_item'> = async (input, context) => {
  const choices = choicesOf(input.resolutions)
  const site = context.site.key
  const generation = await generationOf(context, input.id)
  if (generation === null) return { outcome: 'not_found' }
  const { changeset } = generation
  if (changeset.status !== 'open') return { outcome: 'not_open', changeset }
  if (changeset.generation !== input.generation) return { outcome: 'conflict', changeset }
  const view = generation.items.find((item) => item.entry.id === input.item)
  if (view === undefined) return { outcome: 'not_found', changeset }
  const plan = await planOf(context, input.id, view, choices)
  if (plan === null) return { outcome: 'unchanged', changeset }
  if (!plan.ok) return { outcome: 'unresolved', changeset, conflicts: [...plan.conflicts] }
  const written =
    plan.kind === 'port'
      ? await context.store.portIn(site, input.id, {
          generation: changeset.generation,
          items: [plan.item],
        })
      : await context.store.rebaseIn(site, input.id, {
          generation: changeset.generation,
          items: [plan.item],
        })
  if (written.outcome === 'too_large') {
    throw tooLarge(written.entryId, written.bytes, written.limit)
  }
  if (written.outcome !== 'rebased' && written.outcome !== 'ported')
    return { outcome: written.outcome, changeset }
  const after = await context.store.findChangeset(site, input.id)
  const now = await context.store.findEntryByIdIn(site, input.id, input.item)
  return {
    outcome: 'resolved',
    changeset: after ?? changeset,
    ...(now === null ? {} : { entry: entrySummary(now) }),
    ...(plan.written === null ? {} : plan.written),
  }
}
