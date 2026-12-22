import { boundFields, layoutOf, layoutProblems, newId, storedRecipe } from '@hollware/core'

import { SCOPES, scopeMatch } from '../db/layout-scopes.ts'

import type { D1Like } from '../db/d1.ts'
import { claimsOf } from '../db/operations.ts'
import { siteEventFor } from '../ops/event.ts'
import type { CopyJob, StructureActor } from '../ports.ts'
import { JOB_ATTEMPTS, JOB_BACKOFF_MS } from '../site/jobs.ts'
import { openedBroken } from '../ops/referrers.ts'
import { lostPage } from '../ops/route-owner.ts'
import { compiledOf, under } from '../site/reach.ts'
import { sqlStorageD1 } from '../site/sql.ts'
import { mirror } from '../structure/store.ts'

export const COPY_BATCH = 50

const READY = 'ready'
const ENDS = new Set([
  READY,
  'cancelled',
  'failed',
  'unbound',
  'unreachable',
  'invalid',
  'unresolved',
])

type End = 'cancelled' | 'failed' | 'unbound' | 'unreachable' | 'invalid' | 'unresolved'

interface Job {
  readonly id: string
  readonly cancelRequested: boolean
  readonly site: string
  readonly operation: string | null
  readonly source: string | null
  readonly target: string
  readonly mode: string
  readonly phase: string
  readonly cursor: string | null
  readonly total: number | null
}

export function startCopy(
  content: D1Like,
  input: {
    readonly site: string
    readonly at: string
    readonly event: string
    readonly job: CopyJob
    readonly owed: {
      readonly version: number
      readonly change: string
      readonly before: string | null
      readonly after: string
    }
  },
): D1PreparedStatement[] {
  const { site, at, event, job, owed } = input
  const { operation } = job
  const { actor, identity } = operation
  const written = 'EXISTS (SELECT 1 FROM outbox WHERE id = ?2 AND site_id = ?1)'
  return [
    content
      .prepare(
        `UPDATE operations SET retired_at = ?3 WHERE site_id = ?1 AND key = ?4 AND id <> ?5
          AND state IN ('refused', 'failed') AND retired_at IS NULL AND ${written}`,
      )
      .bind(site, event, at, operation.key, operation.id),
    content
      .prepare(
        `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind, actor_user_id,
          actor_token_id, actor_meta, run, parent_operation_id, on_behalf_of, agent_id, claims,
          created_at, updated_at)
          SELECT ?4, ?1, ?5, ?6, ?7, 'running', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?17, ?16, ?16
          WHERE ${written} ON CONFLICT (id) DO NOTHING`,
      )
      .bind(
        site,
        event,
        at,
        operation.id,
        operation.key,
        operation.name,
        operation.argsHash,
        actor.kind,
        actor.userId,
        actor.tokenId,
        actor.meta === null ? null : JSON.stringify(actor.meta),
        identity.run,
        identity.parent,
        identity.onBehalfOf,
        identity.agent,
        operation.at,
        claimsOf(identity),
      ),
    content
      .prepare(
        `INSERT INTO jobs (id, site_id, kind, operation_id, source, target, mode, phase, cursor,
          done, total, failure, state, created_at, updated_at, mirror_version, mirror_change,
          mirror_at, mirror_before, mirror_after, mirror_next_at)
          SELECT ?4, ?1, 'content_version_copy', ?5, ?6, ?7, ?8, 'entries', NULL, 0, NULL, NULL,
            'running', ?3, ?3, ?9, ?10, ?3, ?11, ?12, ?3
          WHERE ${written}`,
      )
      .bind(
        site,
        event,
        at,
        job.id,
        operation.id,
        job.source,
        job.target,
        job.mode,
        owed.version,
        owed.change,
        owed.before,
        owed.after,
      ),
  ]
}

function stateAt(target: string): string {
  const family = target.includes('@') ? target.slice(0, target.indexOf('@')) : target
  return `$.contentVersions."${family}".versions."${target}".state`
}

function jobNamed(sql: SqlStorage, id: string): Job | null {
  const [row] = sql
    .exec<{
      id: string
      site_id: string
      operation_id: string | null
      source: string | null
      target: string
      mode: string
      phase: string
      cursor: string | null
      total: number | null
      cancel_requested_at: string | null
    }>(
      `SELECT id, site_id, operation_id, source, target, mode, phase, cursor, total,
          cancel_requested_at
        FROM jobs WHERE id = ?1 AND kind = 'content_version_copy' AND state = 'running'`,
      id,
    )
    .toArray()
  if (row === undefined) return null
  return {
    id: row.id,
    cancelRequested: row.cancel_requested_at !== null,
    site: row.site_id,
    operation: row.operation_id,
    source: row.source,
    target: row.target,
    mode: row.mode,
    phase: row.phase,
    cursor: row.cursor,
    total: row.total,
  }
}

const CANDIDATES = `FROM entries AS s, p WHERE s.site_id = p.site AND s.collection = p.source
  AND s.changeset_id IS NULL AND s.deleted_at IS NULL
  AND (p.mode = 'drafts' OR s.published_rev IS NOT NULL)`

const WITHIN = `WITH p(site, source, mode, a0, a1, l0, l1, target, at, op) AS
    (VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)),
  batch AS MATERIALIZED (SELECT s.*, (SELECT r.translation_group FROM revisions AS r WHERE r.site_id = s.site_id
        AND r.id = CASE p.mode WHEN 'drafts' THEN s.head_rev ELSE s.published_rev END) AS copied_group
    ${CANDIDATES}
    AND (s.locale, s.slug_path) > (p.a0, p.a1) AND (s.locale, s.slug_path) <= (p.l0, p.l1)),
  copied AS (SELECT b.*, t.id AS target_id, t.head_rev AS target_rev,
      t.translation_group AS target_group,
      CASE p.mode WHEN 'drafts' THEN b.head_rev ELSE b.published_rev END AS source_rev
    FROM batch AS b JOIN p JOIN entries AS t ON t.site_id = b.site_id AND t.collection = p.target
      AND t.locale = b.locale AND t.slug = b.slug AND t.changeset_id IS NULL)`

const COPY_ENTRIES = [
  `${WITHIN}
  INSERT INTO entries (id, site_id, collection, locale, slug, parent_id, position, slug_path,
    translation_group, status, version, head_rev, created_at, updated_at, page_key)
  SELECT 'ent_' || upper(hex(randomblob(13))), b.site_id, p.target, b.locale, b.slug, NULL,
    b.position, b.slug_path, CASE WHEN EXISTS (SELECT 1 FROM entries AS h WHERE h.site_id = b.site_id
        AND h.collection = p.target AND h.locale = b.locale AND h.changeset_id IS NULL
        AND h.translation_group = b.copied_group)
      OR EXISTS (SELECT 1 FROM batch AS o WHERE o.copied_group = b.copied_group
        AND o.locale = b.locale AND o.id < b.id) THEN NULL
      ELSE b.copied_group END, 'draft', 1, 'rev_' || upper(hex(randomblob(13))),
    p.at, p.at, b.page_key
  FROM batch AS b, p`,
  `${WITHIN}
  INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version,
    pipeline_version, word_count, code_words, verdict, actor_kind, actor_user_id, actor_token_id,
    actor_meta, changeset_id, translation_group, schema_version, field_hashes, source_locale,
    source_revision_id, created_at, updated_at)
  SELECT c.target_rev, r.site_id, c.target_id, r.markdown, r.frontmatter, r.document,
    r.comark_version, r.pipeline_version, r.word_count, r.code_words, r.verdict, r.actor_kind,
    r.actor_user_id, r.actor_token_id, r.actor_meta, NULL,
    c.target_group, r.schema_version, r.field_hashes, r.source_locale, r.source_revision_id, p.at, p.at
  FROM copied AS c JOIN p JOIN revisions AS r ON r.id = c.source_rev AND r.site_id = c.site_id`,
  `${WITHIN}
  INSERT INTO revision_tags (id, site_id, revision_id, tag, created_at, updated_at)
  SELECT 'tag_' || upper(hex(randomblob(13))), g.site_id, c.target_rev, g.tag, p.at, p.at
  FROM copied AS c JOIN p JOIN revision_tags AS g ON g.revision_id = c.source_rev AND g.site_id = c.site_id`,
  `${WITHIN}
  INSERT INTO revision_sections (id, site_id, revision_id, position, section_id, heading, level,
    hash, md_start, md_end, node_start, node_end, created_at, updated_at)
  SELECT 'rsc_' || upper(hex(randomblob(13))), x.site_id, c.target_rev, x.position, x.section_id,
    x.heading, x.level, x.hash, x.md_start, x.md_end, x.node_start, x.node_end, p.at, p.at
  FROM copied AS c JOIN p JOIN revision_sections AS x
    ON x.revision_id = c.source_rev AND x.site_id = c.site_id`,
  `${WITHIN}
  INSERT INTO revision_blocks (id, site_id, revision_id, position, block_id, name, parent_block_id,
    slot, hash, line, path, created_at, updated_at)
  SELECT 'rbk_' || upper(hex(randomblob(13))), k.site_id, c.target_rev, k.position, k.block_id,
    k.name, k.parent_block_id, k.slot, k.hash, k.line, k.path, p.at, p.at
  FROM copied AS c JOIN p JOIN revision_blocks AS k
    ON k.revision_id = c.source_rev AND k.site_id = c.site_id
  ORDER BY c.target_rev, k.position`,
  `${WITHIN}
  UPDATE entries SET parent_id = m.parent
  FROM (SELECT c.target_id AS id, tp.id AS parent FROM copied AS c JOIN p
      JOIN entries AS sp ON sp.id = c.parent_id AND sp.site_id = c.site_id
      JOIN entries AS tp ON tp.site_id = c.site_id AND tp.collection = p.target
        AND tp.locale = sp.locale AND tp.slug = sp.slug AND tp.changeset_id IS NULL) AS m
  WHERE entries.id = m.id`,
]

const PUBLISH_ENTRIES = [
  `${WITHIN}
  UPDATE entries SET status = 'published', published_rev = m.rev, published_at = m.published_at,
    published_sort_key = m.sort_key, version = entries.version + 1, updated_at = m.at
  FROM (SELECT c.target_id AS id, c.target_rev AS rev, c.published_at AS published_at,
      c.published_sort_key AS sort_key, p.at AS at FROM copied AS c JOIN p) AS m
  WHERE entries.id = m.id`,
  `${WITHIN}
  INSERT INTO publications (id, site_id, entry_id, action, revision_id, verdict, acknowledged,
    actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at, operation_id)
  SELECT 'pub_' || upper(hex(randomblob(13))), c.site_id, c.target_id, 'publish', c.target_rev,
    r.verdict, '[]', o.actor_kind, o.actor_user_id, o.actor_token_id, o.actor_meta, p.at, p.at, o.id
  FROM copied AS c JOIN p JOIN revisions AS r ON r.id = c.target_rev AND r.site_id = c.site_id
    JOIN operations AS o ON o.id = p.op AND o.site_id = c.site_id`,
]

function advance(
  sql: SqlStorage,
  job: Job,
  at: string,
  change: { readonly copied: number; readonly cursor: string | null; readonly phase: string },
): void {
  sql.exec(
    `UPDATE jobs SET done = done + ?2, cursor = ?3, phase = ?4, updated_at = ?5 WHERE id = ?1`,
    job.id,
    change.copied,
    change.cursor,
    change.phase,
    at,
  )
}

function copyEntries(sql: SqlStorage, job: Job, source: string, at: string): void {
  const [a0, a1] = job.cursor === null ? ['', ''] : (JSON.parse(job.cursor) as [string, string])
  const head = `WITH p(site, source, mode) AS (VALUES (?1, ?2, ?3))`
  if (job.total === null) {
    sql.exec(
      `${head} UPDATE jobs SET total = (SELECT count(*) ${CANDIDATES}) WHERE id = ?4`,
      job.site,
      source,
      job.mode,
      job.id,
    )
  }
  const keys = sql
    .exec<{ locale: string; path: string }>(
      `WITH p(site, source, mode, a0, a1) AS (VALUES (?1, ?2, ?3, ?4, ?5))
        SELECT s.locale AS locale, s.slug_path AS path ${CANDIDATES}
          AND (s.locale, s.slug_path) > (p.a0, p.a1)
        ORDER BY s.locale, s.slug_path LIMIT ${COPY_BATCH}`,
      job.site,
      source,
      job.mode,
      a0,
      a1,
    )
    .toArray()
  const last = keys.at(-1)
  if (last !== undefined) {
    const params = [job.site, source, job.mode, a0, a1, last.locale, last.path, job.target, at]
    for (const query of [...COPY_ENTRIES, ...(job.mode === 'published' ? PUBLISH_ENTRIES : [])]) {
      sql.exec(query, ...params, job.operation).toArray()
    }
  }
  advance(
    sql,
    job,
    at,
    keys.length < COPY_BATCH || last === undefined
      ? { copied: keys.length, cursor: null, phase: 'redirects' }
      : { copied: keys.length, cursor: JSON.stringify([last.locale, last.path]), phase: 'entries' },
  )
}

function copyRedirects(sql: SqlStorage, job: Job, source: string, at: string): void {
  const after = job.cursor ?? ''
  const ids = sql
    .exec<{ id: string }>(
      `SELECT id FROM redirects WHERE site_id = ?1 AND collection = ?2 AND id > ?3
        ORDER BY id LIMIT ${COPY_BATCH}`,
      job.site,
      source,
      after,
    )
    .toArray()
  const last = ids.at(-1)
  if (last !== undefined) {
    sql.exec(
      `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id,
          created_at, updated_at)
        SELECT 'rdr_' || upper(hex(randomblob(13))), d.site_id, ?4, d.locale, d.from_slug,
          d.from_path, t.id, ?6, ?6
        FROM redirects AS d
          JOIN entries AS s ON s.id = d.entry_id AND s.site_id = d.site_id AND s.collection = ?2
            AND s.changeset_id IS NULL AND s.deleted_at IS NULL
          JOIN entries AS t ON t.site_id = d.site_id AND t.collection = ?4 AND t.locale = s.locale
            AND t.slug = s.slug AND t.changeset_id IS NULL
        WHERE d.site_id = ?1 AND d.collection = ?2 AND d.id > ?3 AND d.id <= ?5`,
      job.site,
      source,
      after,
      job.target,
      last.id,
      at,
    )
  }
  advance(
    sql,
    job,
    at,
    ids.length < COPY_BATCH || last === undefined
      ? { copied: 0, cursor: null, phase: 'finish' }
      : { copied: 0, cursor: last.id, phase: 'redirects' },
  )
}

function definitionHeld(sql: SqlStorage, site: string): string | null {
  const [row] = sql
    .exec<{ definition: string | null }>('SELECT definition FROM sites WHERE id = ?1', site)
    .toArray()
  return row?.definition ?? null
}

function settled(sql: SqlStorage, job: Job, at: string, state: string): void {
  const before = definitionHeld(sql, job.site)
  sql.exec(
    `UPDATE sites SET definition = json_set(definition, ?1, ?4), version = version + 1,
      updated_at = ?2 WHERE id = ?3`,
    stateAt(job.target),
    at,
    job.site,
    state,
  )
  const after = definitionHeld(sql, job.site)
  sql.exec(
    `UPDATE jobs SET mirror_version = (SELECT version FROM sites WHERE id = ?2), mirror_change = ?3,
        mirror_at = ?4, mirror_before = ?5, mirror_after = ?6,
        mirror_deleted_at = (SELECT deleted_at FROM sites WHERE id = ?2)
      WHERE id = ?1`,
    job.id,
    job.site,
    newId('sit'),
    at,
    before,
    after,
  )
  const event = siteEventFor({ site: job.site, at, definitions: [JSON.parse(after ?? '{}')] })
  sql.exec(
    `INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at)
      VALUES (?1, ?2, 'site.changed', NULL, ?3, NULL, ?4, ?4)`,
    event.id,
    job.site,
    event.payload,
    at,
  )
}

type Layouts = 'held' | 'unbound' | 'invalid'

function laidOut(sql: SqlStorage, job: Job): Layouts {
  const [held] = sql
    .exec<{ definition: string; readied: string }>(
      'SELECT definition, json_set(definition, ?2, ?3) AS readied FROM sites WHERE id = ?1',
      job.site,
      stateAt(job.target),
      READY,
    )
    .toArray()
  const site = held === undefined ? null : compiledOf(job.site, held.definition)
  const readied = held === undefined ? null : compiledOf(job.site, held.readied)
  const target = site?.collections.get(job.target)
  if (site === null || readied === null || target === undefined) return 'invalid'
  const before = new Set(layoutProblems(site).map((one) => JSON.stringify(one.identity)))
  if (layoutProblems(readied).some((one) => !before.has(JSON.stringify(one.identity)))) {
    return 'invalid'
  }
  if (job.mode !== 'published') return 'held'
  const layout = layoutOf(site.layouts, job.target, target.edition?.family)
  if (layout === null || (layout.field === null && layout.default === null)) return 'held'
  const holding = Object.entries(site.recipes).flatMap(([name, raw]) => {
    const parsed = storedRecipe.safeParse(raw)
    if (!parsed.success) return []
    return boundFields(parsed.data).every((one) => Object.hasOwn(target.fields, one)) ? [name] : []
  })
  const scope = {
    collection: job.target,
    field: layout.field,
    default: layout.default,
    was: null,
    ok: holding,
    fresh: [],
  }
  const [found] = sql
    .exec(
      `SELECT e.id FROM entries AS e
        JOIN revisions AS r ON r.id = e.published_rev AND r.site_id = e.site_id
        WHERE e.site_id = ?1 AND e.status = 'published' AND e.deleted_at IS NULL
          AND ${scopeMatch('r.frontmatter', 'e.collection', false).replace(SCOPES, '?2')}
        LIMIT 1`,
      job.site,
      JSON.stringify([scope]),
    )
    .toArray()
  return found === undefined ? 'held' : 'unbound'
}

function hidesPages(sql: SqlStorage, job: Job): boolean {
  const [held] = sql
    .exec<{ readied: string | null }>(
      'SELECT json_set(definition, ?2, ?3) AS readied FROM sites WHERE id = ?1',
      job.site,
      stateAt(job.target),
      READY,
    )
    .toArray()
  const site = compiledOf(job.site, held?.readied ?? null)
  if (site === null) return false
  return site.locales.some((locale) => {
    const reach = { collection: job.target, locale, prefix: '' }
    const pages = under(job.site, reach)
    return sql
      .exec<{ path: string }>(pages.sql, ...pages.values)
      .toArray()
      .some(({ path }) => lostPage(null, site, { ...reach, slugPath: path }) !== null)
  })
}

function ready(sql: SqlStorage, job: Job, at: string): void {
  const layouts = laidOut(sql, job)
  if (layouts !== 'held') {
    abandon(sql, job, at, layouts)
    return
  }
  if (hidesPages(sql, job)) {
    abandon(sql, job, at, 'unreachable')
    return
  }
  settled(sql, job, at, READY)
  advance(sql, job, at, { copied: 0, cursor: READY, phase: 'finish' })
}

function abandon(sql: SqlStorage, job: Job, at: string, end: End): void {
  settled(sql, job, at, 'deleted')
  sql.exec('UPDATE jobs SET next_run_at = NULL WHERE id = ?1', job.id)
  advance(sql, job, at, { copied: 0, cursor: end, phase: 'finish' })
}

function step(sql: SqlStorage, job: Job, at: string): void {
  sql.exec('UPDATE sites SET operation_id = ?1 WHERE id = ?2', job.operation, job.site)
  const source = job.source ?? ''
  if (job.phase === 'entries') copyEntries(sql, job, source, at)
  else if (job.phase === 'redirects') copyRedirects(sql, job, source, at)
  else ready(sql, job, at)
  sql.exec('UPDATE sites SET operation_id = NULL WHERE id = ?1', job.site)
}

const ENDED = {
  [READY]: {
    state: 'done',
    failure: null,
    receipt: `state = 'succeeded', outcome = 'updated',
      result = json_object('outcome', 'updated', 'version', (SELECT mirror_version FROM jobs WHERE operation_id = ?1 AND site_id = ?2))`,
  },
  cancelled: {
    state: 'cancelled',
    failure: null,
    receipt: `state = 'failed', outcome = 'conflict', result = json_object('code', 'conflict',
      'message', 'The copy was cancelled with cancel_operation: the version it was preparing is deleted.',
      'fix', 'Create the version again with create_content_version and another key when you want it.')`,
  },
  unbound: {
    state: 'failed',
    failure:
      'The copy would publish an entry whose layout names a recipe the version cannot lay out.',
    receipt: `state = 'failed', outcome = 'conflict', result = json_object('code', 'conflict',
      'message', 'The copy would publish an entry whose layout names a recipe the new version cannot lay out: the version it was preparing is deleted.',
      'fix', 'Name a recipe the new version lays out in each published entry of the version you copy, or pass mode drafts, and create the version again with another key.')`,
  },
  unresolved: {
    state: 'failed',
    failure:
      'The copy would show readers a page whose reference or link reaches no page they can open.',
    receipt: `state = 'failed', outcome = 'conflict', result = json_object('code', 'conflict',
      'message', 'The copy would show readers a page whose reference or link of error severity reaches no page they can open: the version it was preparing is deleted.',
      'fix', 'Publish what those pages name, or mend them in the version you copy, and create the version again with another key.')`,
  },
  unreachable: {
    state: 'failed',
    failure: 'The copy would publish a page where another route of the site answers.',
    receipt: `state = 'failed', outcome = 'conflict', result = json_object('code', 'conflict',
      'message', 'The copy would publish a page where another route of the site answers: the version it was preparing is deleted.',
      'fix', 'Free that path, or create the version again with another key.')`,
  },
  invalid: {
    state: 'failed',
    failure:
      'The copy could not check the layouts of the new version: the definition of the site does not hold it.',
    receipt: `state = 'failed', outcome = 'conflict', result = json_object('code', 'conflict',
      'message', 'The copy could not ready the new version, as the definition of the site does not hold it, or its layouts would not: the version it was preparing is deleted.',
      'fix', 'Read the structure with get_structure, mend what it names, and create the version again with another key.')`,
  },
  stopped: {
    state: 'failed',
    failure:
      'The copy failed at every attempt of one of its steps, and could not delete the version it was preparing.',
    receipt: `state = 'failed', outcome = 'internal', result = json_object('code', 'internal',
      'message', 'The copy failed at every attempt of one of its steps, and could not delete the version it was preparing: the version stays preparing, with no copy to fill it.',
      'fix', 'Delete the version with delete_content_version, then create it again with create_content_version and another key; if it fails again, report it.')`,
  },
  failed: {
    state: 'failed',
    failure: 'The copy failed at every attempt of one of its steps.',
    receipt: `state = 'failed', outcome = 'internal', result = json_object('code', 'internal',
      'message', 'The copy failed at every attempt of one of its steps: the version it was preparing is deleted.',
      'fix', 'Create the version again with create_content_version and another key; if it fails again, report it.')`,
  },
} as const

const UNMIRRORED = {
  state: 'failed',
  failure: 'The version is ready, but the directory of sites took it at no attempt.',
  receipt: `state = 'failed', outcome = 'unavailable', result = json_object('code', 'unavailable',
    'message', 'The version is ready, but the directory of sites took it at no attempt: reads do not serve it yet.',
    'fix', 'Wait: the store of the site carries the version to the directory, and so to reads, as soon as it takes it.')`,
} as const

type Ending = (typeof ENDED)[keyof typeof ENDED] | typeof UNMIRRORED

function finish(sql: SqlStorage, job: Job, at: string, end: Ending): void {
  sql.exec(
    'UPDATE jobs SET state = ?2, failure = ?3, updated_at = ?4 WHERE id = ?1',
    job.id,
    end.state,
    end.failure,
    at,
  )
  sql.exec(
    `UPDATE operations SET ${end.receipt}, updated_at = ?3
      WHERE id = ?1 AND site_id = ?2 AND state = 'running'`,
    job.operation,
    job.site,
    at,
  )
}

type Owed = {
  readonly created: string
  readonly version: number
  readonly change: string
  readonly at: string
  readonly before: string | null
  readonly after: string | null
  readonly deleted: string | null
  readonly user: string | null
  readonly meta: string | null
}

type OwedJob = { readonly id: string; readonly site: string }

function owedOf(sql: SqlStorage, job: OwedJob) {
  const [row] = sql
    .exec<Owed>(
      `SELECT s.created_at AS created, j.mirror_version AS version, j.mirror_change AS change, j.mirror_at AS at,
          j.mirror_before AS before, j.mirror_after AS after, j.mirror_deleted_at AS deleted,
          o.actor_user_id AS user,
          o.actor_meta AS meta
        FROM jobs AS j JOIN sites AS s ON s.id=j.site_id LEFT JOIN operations AS o ON o.id = j.operation_id AND o.site_id = j.site_id
        WHERE j.id = ?1 AND j.site_id = ?2`,
      job.id,
      job.site,
    )
    .toArray()
  if (row === undefined) throw new Error(`The store holds no copy ${job.id}`)
  const actor: StructureActor | null =
    row.user === null
      ? null
      : { userId: row.user, meta: row.meta === null ? null : JSON.parse(row.meta) }
  return {
    actor,
    committed: {
      createdAt: row.created,
      version: row.version,
      definition: row.after,
      deletedAt: row.deleted,
    },
    change: { id: row.change, at: row.at, before: row.before, after: row.after },
  }
}

async function carried(storage: DurableObjectStorage, d1: D1Like, job: OwedJob, at: string) {
  const owed = owedOf(storage.sql, job)
  await mirror(d1, job.site, owed.actor, at, owed.committed, owed.change)
}

async function close(storage: DurableObjectStorage, d1: D1Like, job: Job, at: string) {
  const end = ENDED[job.cursor as keyof typeof ENDED]
  await carried(storage, d1, job, at)
  storage.transactionSync(() => finish(storage.sql, job, at, end))
}

export const MIRRORS_AT_ONCE = 3

export const MIRROR_BACKOFF_CEILING_MS = 6 * 3_600_000

export function mirrorBackoff(attempts: number): number {
  return Math.min(JOB_BACKOFF_MS * 2 ** Math.min(attempts - 1, 32), MIRROR_BACKOFF_CEILING_MS)
}

type OwedRow = OwedJob & { readonly operation: string | null; readonly attempts: number }

function owing(sql: SqlStorage, owed: OwedRow, at: string, error: unknown): void {
  const attempts = owed.attempts + 1
  sql.exec(
    `UPDATE jobs SET mirror_attempts = ?2, mirror_next_at = ?3, mirror_error = ?4, updated_at = ?5
      WHERE id = ?1`,
    owed.id,
    attempts,
    new Date(Date.parse(at) + mirrorBackoff(attempts)).toISOString(),
    String(error).slice(0, 500),
    at,
  )
  if (attempts < JOB_ATTEMPTS) return
  sql.exec(
    `UPDATE operations SET result = json_set(result, '$.message', ?3), updated_at = ?4
      WHERE id = ?1 AND site_id = ?2 AND state = 'failed' AND outcome = 'unavailable'`,
    owed.operation,
    owed.site,
    `The version is ready, but the directory of sites took it at none of ${attempts} attempts: reads do not serve it yet. The last attempt failed with: ${String(error).slice(0, 200)}`,
    at,
  )
}

export async function settleMirrors(
  storage: DurableObjectStorage,
  d1: D1Like,
  now: Date,
): Promise<void> {
  const at = now.toISOString()
  const due = storage.sql
    .exec<OwedRow>(
      `SELECT id, site_id AS site, operation_id AS operation, mirror_attempts AS attempts
        FROM jobs WHERE mirror_next_at IS NOT NULL AND mirror_next_at <= ?1
        ORDER BY mirror_next_at, id LIMIT ${MIRRORS_AT_ONCE}`,
      at,
    )
    .toArray()
  for (const owed of due) {
    try {
      await carried(storage, d1, owed, at)
      storage.sql.exec(
        'UPDATE jobs SET mirror_next_at = NULL, mirror_error = NULL, updated_at = ?2 WHERE id = ?1',
        owed.id,
        at,
      )
    } catch (error) {
      owing(storage.sql, owed, at, error)
    }
  }
}

export function owedAt(storage: DurableObjectStorage, now: Date): number | null {
  const { next } = storage.sql
    .exec<{ next: string | null }>(
      'SELECT min(mirror_next_at) AS next FROM jobs WHERE mirror_next_at IS NOT NULL',
    )
    .one()
  return next === null ? null : Math.max(Date.parse(next), now.getTime())
}

export async function copyStep(
  storage: DurableObjectStorage,
  d1: D1Like,
  id: string,
  now: Date,
): Promise<void> {
  const at = now.toISOString()
  const job = jobNamed(storage.sql, id)
  if (job === null) return
  if (job.phase === 'finish' && job.cursor !== null && ENDS.has(job.cursor)) {
    await close(storage, d1, job, at)
    return
  }
  const unresolved =
    !job.cancelRequested &&
    job.phase !== 'entries' &&
    job.phase !== 'redirects' &&
    (await opensBroken(storage, job))
  storage.transactionSync(() => {
    if (job.cancelRequested) abandon(storage.sql, job, at, 'cancelled')
    else if (unresolved) abandon(storage.sql, job, at, 'unresolved')
    else step(storage.sql, job, at)
  })
}

async function opensBroken(storage: DurableObjectStorage, job: Job): Promise<boolean> {
  const [held] = storage.sql
    .exec<{ definition: string; readied: string }>(
      'SELECT definition, json_set(definition, ?2, ?3) AS readied FROM sites WHERE id = ?1',
      job.site,
      stateAt(job.target),
      READY,
    )
    .toArray()
  const was = held === undefined ? null : compiledOf(job.site, held.definition)
  const site = held === undefined ? null : compiledOf(job.site, held.readied)
  if (was === null || site === null) return false
  const { createSiteStore } = await import('../db/store.ts')
  return openedBroken(
    { site, view: 'published', store: createSiteStore(sqlStorageD1(storage)) },
    was,
  )
}

function endingOf(job: Job): Ending | null {
  if (job.phase !== 'finish' || job.cursor === null || !ENDS.has(job.cursor)) return null
  return job.cursor === READY ? UNMIRRORED : ENDED[job.cursor as End]
}

export function stopCopy(storage: DurableObjectStorage, id: string, now: Date): void {
  const job = jobNamed(storage.sql, id)
  if (job !== null) finish(storage.sql, job, now.toISOString(), endingOf(job) ?? ENDED.stopped)
}

export function failCopy(storage: DurableObjectStorage, id: string, now: Date): void {
  const { sql } = storage
  const job = jobNamed(sql, id)
  if (job === null) return
  const at = now.toISOString()
  const ending = endingOf(job)
  if (ending !== null) {
    sql.exec(
      'UPDATE jobs SET mirror_attempts = 0, mirror_next_at = ?2, mirror_error = NULL WHERE id = ?1',
      job.id,
      at,
    )
    finish(sql, job, at, ending)
    return
  }
  abandon(sql, job, at, 'failed')
}
