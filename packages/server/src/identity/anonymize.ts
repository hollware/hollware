import { FORMER_PERSON, newId } from '@hollware/core'

import { siteDb, type ContentBindings } from '../site/content.ts'

const FORMER = `'${FORMER_PERSON}'`

const OPEN = 'EXISTS (SELECT 1 FROM anonymizations WHERE site_id = ?1 AND user_id = ?2)'

const REMOVED = `SELECT target_id FROM audit_log
  WHERE site_id = ?1 AND target_type = 'user' AND action = 'member.remove' AND outcome = 'ok'`

const OPENS =
  'INSERT INTO anonymizations (id, site_id, user_id, created_at, updated_at) VALUES (?3, ?1, ?2, ?4, ?4)'

const CLOSES = 'DELETE FROM anonymizations WHERE site_id = ?1 AND user_id = ?2'

const IN_CONTENT = [
  `UPDATE outbox SET payload = json_set(payload, '$.review.requestedBy', NULL)
    WHERE site_id = ?1 AND kind IN ('review.requested', 'review.decided')
      AND json_extract(payload, '$.review.id') IN (SELECT id FROM reviews WHERE site_id = ?1 AND requested_by = ?2)`,
  'DELETE FROM operations WHERE site_id = ?1 AND instr(result, ?2) > 0',
  'UPDATE operations SET agent_id = NULL WHERE site_id = ?1 AND actor_user_id = ?2 AND agent_id = actor_token_id',
  `UPDATE operations SET on_behalf_of = ${FORMER} WHERE site_id = ?1 AND on_behalf_of = ?2`,
  'UPDATE operations SET claims = NULL WHERE site_id = ?1 AND actor_user_id = ?2',
  ...[
    'revisions',
    'publications',
    'schedules',
    'unpublishes',
    'changesets',
    'activation_jobs',
    'operations',
  ].map(
    (table) =>
      `UPDATE ${table} SET actor_user_id = ${FORMER}, actor_token_id = NULL, actor_meta = NULL WHERE site_id = ?1 AND actor_user_id = ?2`,
  ),
  `UPDATE reviews SET requested_by = ${FORMER}, requested_by_name = NULL, requested_meta = NULL WHERE site_id = ?1 AND requested_by = ?2`,
  `UPDATE reviews SET decided_by = ${FORMER} WHERE site_id = ?1 AND decided_by = ?2`,
  `UPDATE changeset_reviews SET requested_by = ${FORMER} WHERE site_id = ?1 AND requested_by = ?2`,
  `UPDATE changeset_reviews SET decided_by = ${FORMER} WHERE site_id = ?1 AND decided_by = ?2`,
  `UPDATE releases SET created_by = ${FORMER} WHERE site_id = ?1 AND created_by = ?2`,
  `UPDATE review_comments SET author_id = ${FORMER}, author_meta = NULL WHERE site_id = ?1 AND author_id = ?2`,
  `UPDATE assets SET created_by = ${FORMER} WHERE site_id = ?1 AND created_by = ?2`,
  `UPDATE entry_purges SET purged_by = ${FORMER} WHERE site_id = ?1 AND purged_by = ?2`,
  `UPDATE grants SET issued_by = ${FORMER} WHERE site_id = ?1 AND issued_by = ?2`,
  `UPDATE changeset_contributors SET actor_user_id = ${FORMER}, actor_token_id = NULL WHERE site_id = ?1 AND actor_user_id = ?2`,
  `UPDATE changeset_contributors SET on_behalf_of = ${FORMER} WHERE site_id = ?1 AND on_behalf_of = ?2`,
  `UPDATE changeset_evidence SET producer_user_id = ${FORMER}, producer_token_id = NULL, claims = NULL WHERE site_id = ?1 AND producer_user_id = ?2`,
  `UPDATE changeset_evidence SET producer_on_behalf_of = ${FORMER} WHERE site_id = ?1 AND producer_on_behalf_of = ?2`,
]

const JOBS_CANCEL = `UPDATE activation_jobs SET state = 'cancelled', updated_at = ?3
  WHERE site_id = ?1 AND actor_user_id = ?2 AND state = 'scheduled'`

const UPLOADS_EXPIRE = `UPDATE uploads SET created_by = ${FORMER}, expires_at = ?3, updated_at = ?3
  WHERE site_id = ?1 AND created_by = ?2`

const IN_D1 = [
  `UPDATE site_changes SET actor_user_id = ${FORMER}, actor_meta = NULL WHERE site_id = ?1 AND actor_user_id = ?2 AND ${OPEN}`,
  `UPDATE audit_log SET actor_user_id = ${FORMER}, actor_token_id = NULL, actor_meta = NULL, ip_hash = NULL,
      detail = CASE WHEN action = 'token.create' THEN json_remove(detail, '$.label') ELSE detail END
    WHERE site_id = ?1 AND actor_user_id = ?2 AND ${OPEN}`,
  `UPDATE audit_log SET target_id = ${FORMER} WHERE site_id = ?1 AND target_type = 'user' AND target_id = ?2 AND ${OPEN}`,
  `DELETE FROM invitations WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN}`,
  `DELETE FROM tokens WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN}`,
  `DELETE FROM agent_grants WHERE site_id = ?1 AND (user_id = ?2 OR issued_by = ?2) AND ${OPEN}`,
  `DELETE FROM preview_grants WHERE site_id = ?1 AND created_by = ?2 AND ${OPEN}`,
  `DELETE FROM presence WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN}`,
]

const GONE = [
  'members WHERE user_id = ?1',
  'tokens WHERE user_id = ?1',
  'agent_grants WHERE user_id = ?1 OR issued_by = ?1',
  'invitations WHERE user_id = ?1',
  'site_changes WHERE actor_user_id = ?1',
  'audit_log WHERE actor_user_id = ?1',
  "audit_log WHERE target_type = 'user' AND target_id = ?1",
]
  .map((rows) => `NOT EXISTS (SELECT 1 FROM ${rows})`)
  .join(' AND ')

const EVERYWHERE = [
  `DELETE FROM preview_grants WHERE created_by = ?1 AND ${GONE}`,
  `DELETE FROM presence WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM passkeys WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM sessions WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM auth_challenges WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM identities WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM users WHERE id = ?1 AND ${GONE}`,
]

const CLEANS = `INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at)
  VALUES (?3, ?1, ?2, NOT EXISTS (SELECT 1 FROM users WHERE id = ?2), ?4, ?4)
  ON CONFLICT (site_id, user_id) DO UPDATE SET id = excluded.id, everywhere = excluded.everywhere, cursor = NULL, updated_at = excluded.updated_at`

export const ERASES: readonly string[] = [
  ...IN_CONTENT,
  JOBS_CANCEL,
  UPLOADS_EXPIRE,
  CLOSES,
  ...IN_D1,
  ...EVERYWHERE,
]

export interface FormerPerson {
  readonly id: string
  readonly name: string | null
}

export async function formerPeople(db: D1Database, site: string): Promise<FormerPerson[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name FROM users
        WHERE id IN (${REMOVED}) AND id <> ${FORMER}
          AND id NOT IN (SELECT user_id FROM members WHERE site_id = ?1)
      UNION SELECT grant_cleanups.user_id AS id, users.name AS name FROM grant_cleanups
        LEFT JOIN users ON users.id = grant_cleanups.user_id
        WHERE grant_cleanups.site_id = ?1
          AND grant_cleanups.user_id NOT IN (SELECT user_id FROM members WHERE site_id = ?1)
        ORDER BY name, id`,
    )
    .bind(site)
    .all<FormerPerson>()
  return results
}

export async function anonymizePerson(
  env: ContentBindings,
  input: {
    readonly site: string
    readonly userId: string
    readonly now: string
  },
): Promise<'anonymized' | 'gone' | 'member' | 'not_found'> {
  const { DB: db } = env
  const found = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM members WHERE site_id = ?1 AND user_id = ?2) AS member,
              ?2 IN (${REMOVED}) AND ?2 <> ${FORMER} AS removed`,
    )
    .bind(input.site, input.userId)
    .first<{ member: number; removed: number }>()
  if (found?.member === 1) return 'member'
  if (found?.removed !== 1) return 'not_found'
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, name, role, created_at, updated_at) VALUES (${FORMER}, 'Former member', 'reviewer', ?1, ?1)`,
    )
    .bind(input.now)
    .run()
  const content = siteDb(env, input.site)
  await content.batch([
    content.prepare(OPENS).bind(input.site, input.userId, newId('anm'), input.now),
    content.prepare(JOBS_CANCEL).bind(input.site, input.userId, input.now),
    ...IN_CONTENT.map((statement) => content.prepare(statement).bind(input.site, input.userId)),
    content.prepare(UPLOADS_EXPIRE).bind(input.site, input.userId, input.now),
    content.prepare(CLOSES).bind(input.site, input.userId),
  ])
  await db.batch([
    db.prepare(OPENS).bind(input.site, input.userId, newId('anm'), input.now),
    ...IN_D1.map((statement) => db.prepare(statement).bind(input.site, input.userId)),
    db.prepare(CLOSES).bind(input.site, input.userId),
    ...EVERYWHERE.map((statement) => db.prepare(statement).bind(input.userId)),
    db.prepare(CLEANS).bind(input.site, input.userId, newId('anm'), input.now),
  ])
  const left = await db
    .prepare('SELECT 1 AS found FROM users WHERE id = ?1')
    .bind(input.userId)
    .first<{ found: number }>()
  return left === null ? 'gone' : 'anonymized'
}

export async function cleaningAfter(
  db: D1Database,
  site: string,
  userId: string,
): Promise<'anonymized' | 'gone' | null> {
  const everywhere = await db
    .prepare('SELECT everywhere FROM grant_cleanups WHERE site_id = ?1 AND user_id = ?2')
    .bind(site, userId)
    .first<number>('everywhere')
  if (everywhere === null) return null
  return everywhere === 1 ? 'gone' : 'anonymized'
}
