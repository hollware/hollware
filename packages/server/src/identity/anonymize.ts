import { FORMER_PERSON, newId } from '@hollware/core'

import { siteDb, type ContentBindings, type Placement } from '../site/content.ts'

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
  ...['revisions', 'publications', 'schedules', 'unpublishes', 'changesets', 'activation_jobs'].map(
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
]

const JOBS_CANCEL = `UPDATE activation_jobs SET state = 'cancelled', updated_at = ?3
  WHERE site_id = ?1 AND actor_user_id = ?2 AND state = 'scheduled'`

const UPLOADS_EXPIRE = `UPDATE uploads SET created_by = ${FORMER}, expires_at = ?3, updated_at = ?3
  WHERE site_id = ?1 AND created_by = ?2`

const UNNAMED_TOKEN = [
  'revisions',
  'publications',
  'schedules',
  'unpublishes',
  'changesets',
  'activation_jobs',
]
  .map(
    (table) =>
      `NOT EXISTS (SELECT 1 FROM ${table} WHERE site_id = tokens.site_id AND actor_token_id = tokens.id)`,
  )
  .join(' AND ')

const TOKENS_REVOKE = `UPDATE tokens SET label = 'Former member', revoked_at = coalesce(revoked_at, ?3), updated_at = ?3
  WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN}`

const IN_D1 = [
  `UPDATE site_changes SET actor_user_id = ${FORMER}, actor_meta = NULL WHERE site_id = ?1 AND actor_user_id = ?2 AND ${OPEN}`,
  `UPDATE audit_log SET actor_user_id = ${FORMER}, actor_token_id = NULL, actor_meta = NULL, ip_hash = NULL,
      detail = CASE WHEN action = 'token.create' THEN json_remove(detail, '$.label') ELSE detail END
    WHERE site_id = ?1 AND actor_user_id = ?2 AND ${OPEN}`,
  `UPDATE audit_log SET target_id = ${FORMER} WHERE site_id = ?1 AND target_type = 'user' AND target_id = ?2 AND ${OPEN}`,
  `DELETE FROM invitations WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN}`,
  `DELETE FROM tokens WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN} AND ${UNNAMED_TOKEN}`,
  `DELETE FROM agent_grants WHERE site_id = ?1 AND user_id = ?2 AND ${OPEN}`,
]

const GONE = [
  'members WHERE user_id = ?1',
  'tokens WHERE user_id = ?1',
  'agent_grants WHERE user_id = ?1',
  'invitations WHERE user_id = ?1',
  'revisions WHERE actor_user_id = ?1',
  'publications WHERE actor_user_id = ?1',
  'schedules WHERE actor_user_id = ?1',
  'unpublishes WHERE actor_user_id = ?1',
  'changesets WHERE actor_user_id = ?1',
  'activation_jobs WHERE actor_user_id = ?1',
  'changeset_reviews WHERE requested_by = ?1 OR decided_by = ?1',
  'releases WHERE created_by = ?1',
  'reviews WHERE requested_by = ?1 OR decided_by = ?1',
  'review_comments WHERE author_id = ?1',
  'assets WHERE created_by = ?1',
  'entry_purges WHERE purged_by = ?1',
  'uploads WHERE created_by = ?1',
  'site_changes WHERE actor_user_id = ?1',
  'audit_log WHERE actor_user_id = ?1',
  "audit_log WHERE target_type = 'user' AND target_id = ?1",
]
  .map((rows) => `NOT EXISTS (SELECT 1 FROM ${rows})`)
  .join(' AND ')

const EVERYWHERE = [
  `DELETE FROM presence WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM passkeys WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM sessions WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM auth_challenges WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM identities WHERE user_id = ?1 AND ${GONE}`,
  `DELETE FROM users WHERE id = ?1 AND ${GONE}`,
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
    readonly placement: Placement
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
  const content = siteDb(env, input.placement, input.site)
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
    db.prepare(TOKENS_REVOKE).bind(input.site, input.userId, input.now),
    db.prepare(CLOSES).bind(input.site, input.userId),
  ])
  await db.batch(EVERYWHERE.map((statement) => db.prepare(statement).bind(input.userId)))
  const left = await db
    .prepare('SELECT 1 AS found FROM users WHERE id = ?1')
    .bind(input.userId)
    .first<{ found: number }>()
  return left === null ? 'gone' : 'anonymized'
}
