import { HollwareError } from '@hollware/core'
import type { OperationContext } from './types.ts'

export function internalError(context: OperationContext, cause: string): HollwareError {
  return new HollwareError(
    'internal',
    'The operation failed on the server.',
    `Try again. If it keeps failing, give the site operator this request id: ${context.requestId}.`,
    { cause: new Error(cause) },
  )
}

export function unexpectedAnswer(
  context: OperationContext,
  call: string,
  answer: { readonly outcome: string },
): HollwareError {
  return internalError(
    context,
    `The store answered ${answer.outcome} to ${call}, which it never does.`,
  )
}

export const FENCE_MESSAGE = 'hollware: the site keeps its content in its SiteStore, not in D1'

export function isFenced(error: unknown): boolean {
  return error instanceof Error && error.message.includes(FENCE_MESSAGE)
}

export function movingError(cause: unknown): HollwareError {
  return new HollwareError(
    'unavailable',
    'The content of this site is moving to its own store, and this write was not applied.',
    'Try again in a minute, with the same input.',
    { cause },
  )
}
