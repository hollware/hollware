import { claimsOf, keyHeldBy } from '../db/operations.ts'
import type { OperationStamp } from '../ports.ts'
import type { Execute, Statement } from './sql.ts'

const READ = /^\s*select\b/i

export function stamped(execute: Execute, site: string, operation: OperationStamp): Execute {
  const { id, key, name, argsHash, actor, identity, at } = operation
  const opening: readonly Statement[] = [
    {
      query:
        "DELETE FROM operations WHERE site_id = ?1 AND key = ?2 AND id <> ?3 AND state IN ('refused', 'failed')",
      params: [site, key, id],
    },
    {
      query: `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind,
        actor_user_id, actor_token_id, actor_meta, run, parent_operation_id, on_behalf_of, agent_id,
        claims, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, 'running', ?6, ?7, ?8, ?9, ?11, ?12, ?13, ?14, ?15, ?10, ?10)
        ON CONFLICT (id) DO NOTHING`,
      params: [
        id,
        site,
        key,
        name,
        argsHash,
        actor.kind,
        actor.userId,
        actor.tokenId,
        actor.meta === null ? null : JSON.stringify(actor.meta),
        at,
        identity.run,
        identity.parent,
        identity.onBehalfOf,
        identity.agent,
        claimsOf(identity),
      ],
    },
    { query: 'UPDATE sites SET operation_id = ?1 WHERE id = ?2', params: [id, site] },
  ]
  const closing: Statement = {
    query: 'UPDATE sites SET operation_id = NULL WHERE id = ?1',
    params: [site],
  }
  return async (statements) => {
    if (statements.every(({ query }) => READ.test(query))) return execute(statements)
    try {
      return (await execute([...opening, ...statements, closing])).slice(opening.length, -1)
    } catch (error) {
      throw keyHeldBy(error, key) ?? error
    }
  }
}
