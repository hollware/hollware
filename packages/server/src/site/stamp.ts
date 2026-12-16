import { claimsOf, keyHeldBy } from '../db/operations.ts'
import type { GrantRecord, OperationStamp } from '../ports.ts'
import type { Execute, Statement } from './sql.ts'

const READ = /^\s*select\b/i

export function grantInsert(site: string, grant: GrantRecord, conflict: string): Statement {
  return {
    query: `INSERT INTO grants (id, site_id, kind, agent_user_id, agent, issued_by, intent, scopes,
      collections, paths, expires_at, max_operations, max_revisions, max_bytes, changeset_id,
      review_id, generation, changeset_hash, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?16, ?17, ?18, ?19, ?15, ?15)${conflict}`,
    params: [
      grant.id,
      site,
      grant.kind,
      grant.agentUserId,
      grant.agent,
      grant.issuedBy,
      grant.intent,
      JSON.stringify(grant.scopes),
      grant.collections === null ? null : JSON.stringify(grant.collections),
      grant.paths === null ? null : JSON.stringify(grant.paths),
      grant.expiresAt,
      grant.budget.operations,
      grant.budget.revisions,
      grant.budget.bytes,
      grant.issuedAt,
      grant.target?.changeset ?? null,
      grant.target?.review ?? null,
      grant.target?.generation ?? null,
      grant.target?.hash ?? null,
    ],
  }
}

function grantOpening(site: string, id: string, grant: GrantRecord, now: string): Statement[] {
  return [
    grantInsert(site, grant, ' ON CONFLICT (id) DO NOTHING'),
    {
      query: 'UPDATE grants SET checked_at = ?3 WHERE id = ?1 AND site_id = ?2',
      params: [grant.id, site, now],
    },
    {
      query: `UPDATE grants SET used_operations = used_operations + 1, updated_at = ?3
        WHERE id = ?1 AND site_id = ?2 AND NOT EXISTS (SELECT 1 FROM operations WHERE id = ?4)`,
      params: [grant.id, site, now, id],
    },
  ]
}

export function stamped(
  execute: Execute,
  site: string,
  operation: OperationStamp,
  clock: () => string,
): Execute {
  const { id, key, name, argsHash, actor, identity, at, grant } = operation
  const opening = (now: string): readonly Statement[] => [
    ...(grant === undefined ? [] : grantOpening(site, id, grant, now)),
    {
      query: `UPDATE operations SET retired_at = ?4 WHERE site_id = ?1 AND key = ?2 AND id <> ?3
        AND state IN ('refused', 'failed') AND retired_at IS NULL`,
      params: [site, key, id, now],
    },
    {
      query: `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind,
        actor_user_id, actor_token_id, actor_meta, run, parent_operation_id, on_behalf_of, agent_id,
        claims, grant_id, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, 'running', ?6, ?7, ?8, ?9, ?11, ?12, ?13, ?14, ?15, ?16, ?10, ?10)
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
        grant?.id ?? null,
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
    const opened = opening(clock())
    try {
      return (await execute([...opened, ...statements, closing])).slice(opened.length, -1)
    } catch (error) {
      throw keyHeldBy(error, key) ?? error
    }
  }
}
