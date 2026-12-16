import { PIPELINE_VERSION } from '@hollware/core'
import manifest from '../../package.json' with { type: 'json' }
import type {
  ChangesetContributor,
  EvidenceBuild,
  EvidenceQuery,
  EvidenceSnapshot,
  EvidenceWrite,
  StoredEvidence,
} from '../ports.ts'
import type { D1Like } from './d1.ts'

const BUILD: EvidenceBuild = { hollware: manifest.version, pipeline: PIPELINE_VERSION }

interface EvidenceRow {
  readonly id: string
  readonly changeset_id: string
  readonly generation: number
  readonly hash: string
  readonly activation_seq: number
  readonly definition_version: number
  readonly build: string
  readonly check: string
  readonly verdict: StoredEvidence['verdict']
  readonly findings: string
  readonly coverage: string
  readonly complete: number
  readonly tool: string | null
  readonly tool_version: string | null
  readonly claims: string | null
  readonly producer_kind: StoredEvidence['producer']['kind']
  readonly producer_user_id: string
  readonly producer_token_id: string | null
  readonly producer_grant_id: string | null
  readonly producer_on_behalf_of: string | null
  readonly producer_agent: string | null
  readonly grant_revoked_at: string | null
  readonly created_at: string
}

const SELECTED = `e.id, e.changeset_id, e.generation, e.hash, e.activation_seq, e.definition_version,
  e.build, e."check", e.verdict, e.findings, e.coverage, e.complete, e.tool, e.tool_version,
  e.claims, e.producer_kind, e.producer_user_id, e.producer_token_id, e.producer_grant_id,
  e.producer_on_behalf_of, e.producer_agent, g.revoked_at AS grant_revoked_at, e.created_at`

const FROM = `FROM changeset_evidence AS e
  LEFT JOIN grants AS g ON g.id = e.producer_grant_id AND g.site_id = e.site_id`

const CURRENT = `e.generation = ?3 AND e.hash = ?4 AND e.activation_seq = ?5
  AND e.definition_version = ?6 AND e.build = ?7 AND g.revoked_at IS NULL`

const BUILD_TEXT = JSON.stringify({ hollware: BUILD.hollware, pipeline: BUILD.pipeline })

function currentParams(snapshot: EvidenceSnapshot): unknown[] {
  return [
    snapshot.generation,
    snapshot.hash,
    snapshot.activationSeq,
    snapshot.definitionVersion,
    BUILD_TEXT,
  ]
}

function toEvidence(row: EvidenceRow): StoredEvidence {
  return {
    id: row.id,
    changeset: row.changeset_id,
    snapshot: {
      generation: row.generation,
      hash: row.hash,
      activationSeq: row.activation_seq,
      definitionVersion: row.definition_version,
    },
    build: JSON.parse(row.build),
    buildCurrent: row.build === BUILD_TEXT,
    check: row.check,
    verdict: row.verdict,
    findings: JSON.parse(row.findings),
    coverage: JSON.parse(row.coverage),
    complete: row.complete === 1,
    tool: row.tool,
    toolVersion: row.tool_version,
    claims: row.claims === null ? null : JSON.parse(row.claims),
    producer: {
      kind: row.producer_kind,
      userId: row.producer_user_id,
      tokenId: row.producer_token_id,
      grantId: row.producer_grant_id,
      onBehalfOf: row.producer_on_behalf_of,
      agent: row.producer_agent,
    },
    grantRevoked: row.grant_revoked_at !== null,
    recordedAt: row.created_at,
  }
}

export async function recordEvidence(
  db: D1Like,
  site: string,
  write: EvidenceWrite,
  now: string,
): Promise<StoredEvidence | null> {
  const { snapshot } = write
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO changeset_evidence (id, site_id, changeset_id, generation, hash, activation_seq,
          definition_version, build, "check", verdict, findings, coverage, complete, tool,
          tool_version, claims, operation_id, producer_kind, producer_user_id, producer_token_id,
          producer_grant_id, producer_on_behalf_of, producer_agent, created_at, updated_at)
        SELECT ?1, c.site_id, c.id, c.generation, ?4, s.activation_seq, s.version, ?7, ?8, ?9, ?10,
          ?11, ?12, ?13, ?14, o.claims, o.id, ?15, o.actor_user_id, o.actor_token_id, o.grant_id,
          o.on_behalf_of, CASE WHEN o.agent_id IS o.actor_token_id THEN NULL ELSE o.agent_id END,
          ?16, ?16
        FROM changesets AS c
        JOIN sites AS s ON s.id = c.site_id
        JOIN operations AS o ON o.id = s.operation_id AND o.site_id = s.id
        WHERE c.site_id = ?2 AND c.id = ?3 AND c.status = 'open' AND c.generation = ?17
          AND s.activation_seq = ?5 AND s.version = ?6
          AND (o.grant_id IS NULL OR EXISTS (SELECT 1 FROM grants AS g
            WHERE g.id = o.grant_id AND g.site_id = o.site_id AND g.kind <> 'changeset_review')
            OR EXISTS (SELECT 1 FROM grants AS g
            JOIN changeset_reviews AS r ON r.id = g.review_id AND r.site_id = g.site_id
            WHERE g.id = o.grant_id AND g.site_id = o.site_id AND g.kind = 'changeset_review'
              AND g.changeset_id = c.id AND g.generation = c.generation AND g.changeset_hash = ?4
              AND r.changeset_id = c.id AND r.status = 'pending' AND r.generation = c.generation
              AND r.hash = ?4))
        RETURNING id`,
      )
      .bind(
        write.id,
        site,
        write.changeset,
        snapshot.hash,
        snapshot.activationSeq,
        snapshot.definitionVersion,
        BUILD_TEXT,
        write.check,
        write.verdict,
        JSON.stringify(write.findings),
        JSON.stringify(write.coverage),
        write.complete ? 1 : 0,
        write.tool,
        write.toolVersion,
        write.producerKind,
        now,
        snapshot.generation,
      ),
  ])
  if ((inserted?.results ?? []).length === 0) return null
  const row = await db
    .prepare(`SELECT ${SELECTED} ${FROM} WHERE e.site_id = ?1 AND e.id = ?2`)
    .bind(site, write.id)
    .first<EvidenceRow>()
  return row === null ? null : toEvidence(row)
}

export async function listEvidence(
  db: D1Like,
  site: string,
  query: EvidenceQuery,
): Promise<StoredEvidence[]> {
  const current =
    query.current === null ? [null, null, null, null, null] : currentParams(query.current)
  const { results } = await db
    .prepare(
      `SELECT ${SELECTED} ${FROM}
        WHERE e.site_id = ?1 AND e.changeset_id = ?2 AND (?8 IS NULL OR e.id < ?8)
          AND (?3 IS NULL OR (${CURRENT}))
          AND (?10 IS NULL OR (e.generation = ?10 AND e.hash = ?11))
        ORDER BY e.id DESC LIMIT ?9`,
    )
    .bind(
      site,
      query.changeset,
      ...current,
      query.cursor,
      query.limit,
      query.only?.generation ?? null,
      query.only?.hash ?? null,
    )
    .all<EvidenceRow>()
  return results.map(toEvidence)
}

export async function evidenceTally(
  db: D1Like,
  site: string,
  changeset: string,
  current: EvidenceSnapshot,
  only?: Pick<EvidenceSnapshot, 'generation' | 'hash'>,
): Promise<{ readonly current: number; readonly stale: number }> {
  const row = await db
    .prepare(
      `SELECT count(*) AS total, coalesce(sum(CASE WHEN ${CURRENT} THEN 1 ELSE 0 END), 0) AS current
        ${FROM} WHERE e.site_id = ?1 AND e.changeset_id = ?2
          AND (?8 IS NULL OR (e.generation = ?8 AND e.hash = ?9))`,
    )
    .bind(site, changeset, ...currentParams(current), only?.generation ?? null, only?.hash ?? null)
    .first<{ total: number; current: number }>()
  const total = row?.total ?? 0
  const fresh = row?.current ?? 0
  return { current: fresh, stale: total - fresh }
}

interface ContributorRow {
  readonly operation: string | null
  readonly actor_kind: string | null
  readonly actor_user_id: string | null
  readonly actor_token_id: string | null
  readonly grant_id: string | null
  readonly on_behalf_of: string | null
  readonly agent: string | null
}

export async function changesetContributors(
  db: D1Like,
  site: string,
  changeset: string,
): Promise<ChangesetContributor[]> {
  const { results } = await db
    .prepare(
      `SELECT operation, actor_kind, actor_user_id, actor_token_id, grant_id, on_behalf_of, agent
        FROM changeset_contributors WHERE site_id = ?1 AND changeset_id = ?2
        ORDER BY rowid`,
    )
    .bind(site, changeset)
    .all<ContributorRow>()
  return results.map((row) => ({
    operation: row.operation,
    actorKind: row.actor_kind,
    userId: row.actor_user_id,
    tokenId: row.actor_token_id,
    grantId: row.grant_id,
    onBehalfOf: row.on_behalf_of,
    agent: row.agent,
  }))
}
