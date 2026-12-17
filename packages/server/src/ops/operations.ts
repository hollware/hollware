import { HollwareError, OPERATIONS } from '@hollware/core'
import type { OperationRecord } from '../ports.ts'
import { mayReadAnswer } from './follow.ts'
import { DIGEST_FORMAT } from './receipts.ts'
import type { OperationHandler } from './types.ts'

function summaryOf(record: OperationRecord) {
  return {
    id: record.id,
    key: record.key,
    name: record.name,
    state: record.state,
    outcome: record.outcome,
    actor: record.actorUserId,
    agent: record.identity.agent,
    onBehalfOf: record.identity.onBehalfOf,
    run: record.identity.run,
    parent: record.identity.parent,
    claims: [...(record.identity.claims ?? [])],
    grant: record.grant,
    inputDigest: record.argsHash.startsWith(DIGEST_FORMAT) ? record.argsHash : null,
    resultDigest: record.resultHash,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export const getOperation: OperationHandler<'get_operation'> = async (input, context) => {
  const ref =
    input.id !== undefined && input.key === undefined
      ? { id: input.id }
      : input.key !== undefined && input.id === undefined
        ? { key: input.key }
        : null
  if (ref === null) {
    throw new HollwareError(
      'invalid_input',
      'get_operation reads one operation, by its id or by its key.',
      'Pass id, as a receipt gave it, or key, the idempotencyKey it ran under: one of them.',
    )
  }
  const found = await context.store.findOperation(context.site.key, ref)
  if (found === null) return { outcome: 'not_found' }
  const progress =
    found.name === 'create_content_version'
      ? await context.store.copyProgress(context.site.key, found.id)
      : null
  const spec = OPERATIONS.find((operation) => operation.name === found.name)
  const readable = mayReadAnswer(found, spec, context.principal)
  return {
    outcome: 'ok',
    operation: {
      ...summaryOf(found),
      ...(readable ? { answer: found.result } : { answer: null, withheld: true as const }),
      ...(progress === null ? {} : { progress }),
    },
  }
}

export const listOperations: OperationHandler<'list_operations'> = async (input, context) => {
  const rows = await context.store.listOperations(context.site.key, {
    limit: input.limit + 1,
    cursor: input.cursor ?? null,
    name: input.name ?? null,
    run: input.run ?? null,
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    outcome: 'ok',
    operations: page.map(summaryOf),
    nextCursor: rows.length > input.limit && last !== undefined ? last.id : null,
  }
}
