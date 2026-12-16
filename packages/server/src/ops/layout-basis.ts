import { HollwareError } from '@hollware/core'
import type { DefinitionBasis } from '../ports.ts'
import { assessCandidate } from './candidate.ts'
import type { OperationContext } from './types.ts'

export async function judgedBasis(context: OperationContext): Promise<DefinitionBasis> {
  if (context.definitionVersion !== undefined) return { version: context.definitionVersion }
  return { version: (await context.store.changesetDefinition(context.site.key, null)).version }
}

export function definitionChanged(what: string): HollwareError {
  return new HollwareError(
    'conflict',
    `The definition of the site changed while ${what} was written, so nothing was.`,
    'Make the change again: it is judged against the definition the site has now.',
  )
}

export async function withLiveDefinition(context: OperationContext): Promise<OperationContext> {
  const held = await context.store.changesetDefinition(context.site.key, null)
  const made = assessCandidate(
    context.site.key,
    held.definition === null ? null : JSON.parse(held.definition),
  )
  if (made.site === null) throw definitionChanged('it')
  return { ...context, site: made.site, definitionVersion: held.version }
}
