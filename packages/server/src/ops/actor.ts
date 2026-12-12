import { HollwareError } from '@hollware/core'
import type { Actor } from '../ports.ts'
import { internalError } from './errors.ts'
import type { OperationContext } from './types.ts'

export function actorOf(context: OperationContext): Actor {
  const { principal } = context
  if (principal.kind === 'token') {
    return {
      kind: 'token',
      userId: principal.userId,
      tokenId: principal.tokenId,
      meta: context.client,
    }
  }
  if (principal.kind === 'oauth') {
    return {
      kind: 'oauth_client',
      userId: principal.userId,
      tokenId: null,
      meta: { ...context.client, oauthClient: principal.clientId },
    }
  }
  throw internalError(
    context,
    `A write was routed for a principal of kind ${principal.kind}; only a person writes.`,
  )
}

export function decides(context: OperationContext): boolean {
  const person = context.principal.kind === 'oauth' ? context.principal.person : undefined
  return (
    person !== undefined &&
    (person.decideWith === null || person.decideWith.includes(person.signIn))
  )
}

export function personInTheLoop(context: OperationContext, action: string): void {
  if (decides(context)) return
  const person = context.principal.kind === 'oauth' ? context.principal.person : undefined
  if (person === undefined) {
    throw new HollwareError(
      'insufficient_scope',
      `Only a person signed in to the admin may ${action}: no agent, token or other app may.`,
      'Open the admin at /admin/, sign in, and do it there.',
    )
  }
  const ways = (person.decideWith ?? []).join(' or ')
  throw new HollwareError(
    'insufficient_scope',
    `This Hollware asks a person signed in with ${ways} to ${action}; you signed in with ${person.signIn}.`,
    `Sign out of the admin, then sign in with ${ways}.`,
  )
}
