import { CHUNKER_VERSION, COMARK_VERSION, PIPELINE_VERSION } from '@hollware/core'

import type { D1Like } from '../db/d1.ts'
import { OPERATION_RETENTION_DAYS } from '../db/operations.ts'
import { CLAIM_MINUTES } from '../ops/uploads.ts'
import { BEHIND, DEFINITION_STALE_MS } from '../structure/repair.ts'
import { RELATED_REFRESH_MS, RELATED_RETRY_MS } from '../semantic/index-entry.ts'

export const COPY_STALE_MS = 60_000

export interface DueWork {
  readonly version: number
  readonly definition: boolean
  readonly schedules: boolean
  readonly unpublishes: boolean
  readonly uploads: boolean
  readonly revisions: boolean
  readonly sections: boolean
  readonly fields: boolean
  readonly outbox: boolean
  readonly vectors: boolean
  readonly related: boolean
  readonly activations: boolean
  readonly operations: boolean
  readonly copies: boolean
}

const VERSION_AT = 11

const exists = (query: string) => `SELECT EXISTS (${query}) AS due`

export async function dueWork(
  db: D1Like,
  input: {
    readonly site: string
    readonly now: Date
    readonly version: number
    readonly model: string | null
    readonly indexed: string
  },
): Promise<DueWork> {
  const { site, model } = input
  const now = input.now.toISOString()
  const at = (ms: number) => new Date(input.now.getTime() - ms).toISOString()
  const statements = [
    db
      .prepare(exists('SELECT 1 FROM schedules WHERE site_id = ?1 AND scheduled_at <= ?2'))
      .bind(site, now),
    db
      .prepare(exists('SELECT 1 FROM unpublishes WHERE site_id = ?1 AND unpublish_at <= ?2'))
      .bind(site, now),
    db
      .prepare(
        exists(
          `SELECT 1 FROM uploads WHERE site_id = ?1 AND expires_at <= ?2
            AND (claimed_at IS NULL OR claimed_at <= ?3)`,
        ),
      )
      .bind(site, now, at(CLAIM_MINUTES * 60_000)),
    db
      .prepare(
        exists(
          `SELECT 1 FROM revisions AS r JOIN entries AS e ON e.id = r.entry_id AND e.site_id = r.site_id
            WHERE r.site_id = ?1 AND (r.pipeline_version != ?2 OR r.comark_version != ?3)`,
        ),
      )
      .bind(site, PIPELINE_VERSION, COMARK_VERSION),
    db
      .prepare(exists('SELECT 1 FROM revisions WHERE site_id = ?1 AND schema_version IS NULL'))
      .bind(site),
    db
      .prepare(
        exists(
          `SELECT 1 FROM json_each(?2) AS d WHERE NOT EXISTS (SELECT 1 FROM indexed_fields
              WHERE site_id = ?1 AND collection = json_extract(d.value, '$[0]')
                AND field = json_extract(d.value, '$[1]') AND ready_at IS NOT NULL)
            UNION ALL
            SELECT 1 FROM indexed_fields WHERE site_id = ?1 AND (collection, field) NOT IN
              (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))`,
        ),
      )
      .bind(site, input.indexed),
    db
      .prepare(
        exists(
          "SELECT 1 FROM outbox WHERE site_id = ?1 AND state = 'pending' AND created_at <= ?2",
        ),
      )
      .bind(site, now),
    db
      .prepare(
        exists(
          "SELECT 1 FROM activation_jobs WHERE site_id = ?1 AND state = 'scheduled' AND run_at <= ?2",
        ),
      )
      .bind(site, now),
    db
      .prepare(exists('SELECT 1 FROM operations WHERE site_id = ?1 AND created_at < ?2'))
      .bind(site, at(OPERATION_RETENTION_DAYS * 86_400_000)),
    db
      .prepare(
        exists(
          `SELECT 1 FROM jobs WHERE site_id = ?1 AND state = 'running' AND updated_at <= ?2
            UNION ALL
            SELECT 1 FROM jobs WHERE site_id = ?1 AND mirror_next_at IS NOT NULL AND mirror_next_at <= ?3`,
        ),
      )
      .bind(site, at(COPY_STALE_MS), now),
    db.prepare(exists(BEHIND)).bind(site, input.version, at(DEFINITION_STALE_MS)),
    db.prepare('SELECT coalesce((SELECT version FROM sites WHERE id = ?1), 0) AS due').bind(site),
  ]
  if (model !== null) {
    statements.push(
      db
        .prepare(
          exists(
            `SELECT 1 FROM entries AS e LEFT JOIN entry_embeddings AS m
                ON m.entry_id = e.id AND m.site_id = e.site_id
              WHERE e.site_id = ?1 AND e.published_rev IS NOT NULL
                AND (m.id IS NULL OR m.revision_id != e.published_rev OR m.model != ?2
                  OR m.chunker_version != ?3)
            UNION ALL
            SELECT 1 FROM entry_embeddings AS m JOIN entries AS e
                ON e.id = m.entry_id AND e.site_id = m.site_id
              WHERE m.site_id = ?1 AND e.published_rev IS NULL`,
          ),
        )
        .bind(site, model, CHUNKER_VERSION),
      db
        .prepare(
          exists(
            `SELECT 1 FROM entry_embeddings AS m JOIN entries AS e
                ON e.id = m.entry_id AND e.site_id = m.site_id
              WHERE m.site_id = ?1 AND e.published_rev IS NOT NULL
                AND ((m.related = '[]' AND m.updated_at <= ?2) OR m.updated_at <= ?3)`,
          ),
        )
        .bind(site, at(RELATED_RETRY_MS), at(RELATED_REFRESH_MS)),
    )
  }
  const found = (await db.batch<{ due: number }>(statements)).map(
    (result) => result.results[0]?.due ?? 0,
  )
  const version = found.splice(VERSION_AT, 1)[0] ?? 0
  const due = found.map((one) => one === 1)
  const [
    schedules = false,
    unpublishes = false,
    uploads = false,
    revisions = false,
    sections = false,
    fields = false,
    outbox = false,
    activations = false,
    operations = false,
    copies = false,
    definition = false,
    vectors = false,
    related = false,
  ] = due
  return {
    version,
    definition,
    schedules,
    unpublishes,
    uploads,
    revisions,
    sections,
    fields,
    outbox,
    vectors,
    related,
    activations,
    operations,
    copies,
  }
}
