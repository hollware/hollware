import { compileSites, type ResolvedSite } from '@hollware/core'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { describe, expect, it } from 'vite-plus/test'

import { createSiteStore } from '../src/db/store.ts'
import { runScheduledActivation } from '../src/ops/changeset-activate.ts'
import { getChangeset } from '../src/ops/changesets.ts'
import { listEvidence } from '../src/ops/evidence.ts'
import type { OperationContext } from '../src/ops/types.ts'
import type { ContentStore } from '../src/ports.ts'
import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
import { d1Over, type Execute } from '../src/site/sql.ts'
import { migratedSite } from './support/site-schema.ts'
import STAGING from './support/staging-site-migrations.json' with { type: 'json' }

const RELEASED_IN_2_1 = 24

const AT = '2026-12-01T00:00:00.000Z'

const NOW = new Date('2026-12-16T00:00:00.000Z')

const HASH = '4ece0c47869642dfa987bde8cc445d686d7557dbb20908c4e850841341562cb8'

const TITLE = { type: 'object', properties: { title: { type: 'string' } } }

const ROUTES = { en: '/docs/:contentVersion/:slug/' }

const DEFINITION = {
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: { schema: TITLE, routes: ROUTES },
    'docs@2': { schema: TITLE, routes: ROUTES },
  },
  contentVersions: {
    docs: {
      next: 3,
      aliases: { stable: '1.x' },
      versions: { docs: { key: '1.x', order: 1 }, 'docs@2': { key: '2.x', order: 2 } },
    },
  },
}

const SEED_2_1 = [
  `INSERT INTO sites (id, definition, version, content_version, activation_seq, created_at, updated_at)
    VALUES ('s', '${JSON.stringify(DEFINITION)}', 1, 1, 0, '${AT}', '${AT}')`,
  `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
    VALUES ('chs_stable', 's', 'Stable is 2.x', 'open', 'token', 'usr_author', 'tok_author', '${AT}', '${AT}')`,
  `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
    VALUES ('csv_stable', 's', 'chs_stable', '["contentVersions","docs","aliases","stable"]', '"2.x"', '${AT}', '${AT}')`,
  `INSERT INTO changeset_reviews (id, site_id, changeset_id, generation, hash, status, requested_by, decided_by, decided_at, decision, base_activation_seq, created_at, updated_at)
    VALUES ('rvw_stable', 's', 'chs_stable', 1, '${HASH}', 'approved', 'usr_asker', 'usr_decider', '${AT}', 1, 0, '${AT}', '${AT}')`,
  `INSERT INTO activation_jobs (id, site_id, changeset_id, run_at, state, write, actor_kind, actor_user_id, created_at, updated_at)
    VALUES ('acj_stable', 's', 'chs_stable', '${AT}', 'scheduled', '{"generation":1,"hash":"${HASH}","review":"rvw_stable","baseSeq":0}', 'user', 'usr_decider', '${AT}', '${AT}')`,
]

const LATER = '2026-12-05T00:00:00.000Z'

const MENU = { revision: 2, label: {}, items: [] }

const SEED_LEGACY = [
  `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, created_at, updated_at)
    VALUES ('ent_guide', 's', 'docs', 'en', 'guide', 'guide', 'draft', 1, 'rev_guide', '${AT}', '${AT}')`,
  `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, created_at, updated_at)
    VALUES ('rev_guide', 's', 'ent_guide', '# Guide', '{}', '{}', '0.7.0', '1', 1, '{}', 'user', 'usr_author', '${AT}', '${AT}')`,
  `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
    VALUES ('chs_legacy', 's', 'Legacy', 'open', 'token', 'usr_author', 'tok_author', '${AT}', '${AT}')`,
  `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
    VALUES ('chs_menus', 's', 'Menus', 'open', 'token', 'usr_author', 'tok_author', '${AT}', '${AT}')`,
  `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
    VALUES ('csv_followed', 's', 'chs_menus', '["menus","main"]', NULL, '${AT}', '${AT}')`,
  `INSERT INTO changeset_versions (id, site_id, changeset_id, path, value, created_at, updated_at)
    VALUES ('csv_last', 's', 'chs_menus', '["menus","footer"]', NULL, '${LATER}', '${LATER}')`,
  `UPDATE sites SET definition = json_set(definition, '$.menus', json('${JSON.stringify({ main: MENU, footer: MENU })}')) WHERE id = 's'`,
  `INSERT INTO definition_changes (id, site_id, seq, path, before, after, created_at, updated_at)
    VALUES ('dch_main', 's', 2, '["menus","main"]', NULL, '${JSON.stringify(MENU)}', '${LATER}', '${LATER}')`,
  `INSERT INTO definition_changes (id, site_id, seq, path, before, after, created_at, updated_at)
    VALUES ('dch_footer', 's', 1, '["menus","footer"]', NULL, '${JSON.stringify(MENU)}', '${AT}', '${AT}')`,
]

const EDITED_ON_STAGING = [
  `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
    VALUES ('opn_edit', 's', 'edit-legacy', 'update_draft', 'hash', 'running', 'token', 'usr_editor', 'tok_editor', '${AT}', '${AT}')`,
  "UPDATE sites SET operation_id = 'opn_edit' WHERE id = 's'",
  `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, created_at, updated_at)
    VALUES ('chi_legacy', 's', 'chs_legacy', 'ent_guide', 1, '${AT}', '${AT}')`,
  "UPDATE sites SET operation_id = NULL WHERE id = 's'",
]

const STAGED: Readonly<Record<string, readonly string[]>> = STAGING

const PATHS = {
  release: { before: SITE_MIGRATIONS.slice(RELEASED_IN_2_1), after: [] },
  staging: {
    before: [
      ...SITE_MIGRATIONS.slice(RELEASED_IN_2_1, 31),
      STAGED['32'] ?? [],
      STAGED['33'] ?? [],
      EDITED_ON_STAGING,
    ],
    after: SITE_MIGRATIONS.slice(33),
  },
}

const OPENED_ON_STAGING = [
  `INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
    VALUES ('opn_new', 's', 'open-new', 'create_changeset', 'hash', 'running', 'token', 'usr_new', 'tok_new', '${AT}', '${AT}')`,
  "UPDATE sites SET operation_id = 'opn_new' WHERE id = 's'",
  `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
    VALUES ('chs_new', 's', 'New', 'open', 'token', 'usr_new', 'tok_new', '${AT}', '${AT}')`,
  "UPDATE sites SET operation_id = NULL WHERE id = 's'",
]

function bound(value: unknown): SQLInputValue {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === undefined) return null
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  ) {
    return value
  }
  throw new TypeError(`No SQLite value for ${JSON.stringify(value)}`)
}

function storageValue(cell: unknown): SqlStorageValue {
  if (typeof cell === 'bigint') return Number(cell)
  if (cell instanceof Uint8Array) return cell.slice().buffer
  if (cell === null || typeof cell === 'string' || typeof cell === 'number') return cell
  throw new TypeError(`No storage value for ${JSON.stringify(cell)}`)
}

function executeOn(db: DatabaseSync): Execute {
  return async (statements) => {
    db.exec('BEGIN')
    try {
      const executed = statements.map(({ query, params }) => {
        const statement = db.prepare(query)
        statement.setReturnArrays(true)
        const columns = statement.columns().map((column) => column.name)
        const rows = statement.all(...params.map(bound)).map((row) => Object.values(row))
        const after = db.prepare('SELECT changes() AS changes, last_insert_rowid() AS id').get()
        return {
          columns,
          rows: rows.map((row) => row.map(storageValue)),
          changes: Number(after?.['changes'] ?? 0),
          lastRowId: Number(after?.['id'] ?? 0),
        }
      })
      db.exec('COMMIT')
      return executed
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

function upgraded(path: keyof typeof PATHS) {
  const db = migratedSite(RELEASED_IN_2_1)
  db.exec('PRAGMA foreign_keys = ON')
  for (const statement of [...SEED_2_1, ...SEED_LEGACY]) db.exec(statement)
  for (const statements of PATHS[path].before) {
    for (const statement of statements) db.exec(statement)
  }
  if (path === 'staging') for (const statement of OPENED_ON_STAGING) db.exec(statement)
  for (const statements of PATHS[path].after) {
    for (const statement of statements) db.exec(statement)
  }
  const content = createSiteStore(d1Over(executeOn(db)), { clock: { now: () => NOW } })
  const store: ContentStore = {
    ...content,
    within: () => store,
    requestReview: async (site, write) =>
      content.requestReview(site, { ...write, requesterName: null }),
  }
  const site: ResolvedSite | undefined = compileSites({ s: DEFINITION }).sites.get('s')
  if (site === undefined) throw new Error('no site s')
  const context: OperationContext = {
    site,
    principal: {
      kind: 'oauth',
      userId: 'usr_decider',
      clientId: 'admin',
      site: 's',
      scopes: ['content:read', 'content:publish'],
    },
    view: 'head',
    store,
    clock: { now: () => NOW },
    client: null,
    requestId: 'req_upgrade',
  }
  return { db, store, context }
}

const schemaOf = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all()

const contributorsOf = (db: DatabaseSync, changeset: string) =>
  db
    .prepare(
      `SELECT actor_kind, actor_user_id, actor_token_id FROM changeset_contributors
        WHERE changeset_id = ?1 ORDER BY actor_user_id`,
    )
    .all(changeset)

const grantTriggersOf = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'grant_changeset%' ORDER BY name",
    )
    .all()
    .map((row) => row['name'])

describe('the upgrade of a site of 2.1', () => {
  it('ends in one schema and the same contributors, from 2.1 directly or through the migrations 32 and 33 that staging ran before they changed, and leaves a ChangeSet opened since with its own, each change of which moves the generation', () => {
    const release = upgraded('release')
    const staging = upgraded('staging')

    expect(schemaOf(staging.db)).toEqual(schemaOf(release.db))
    expect(grantTriggersOf(staging.db)).toEqual([
      'grant_changeset_evidence_insert',
      'grant_changeset_items_delete',
      'grant_changeset_items_insert',
      'grant_changeset_items_update',
      'grant_changeset_reviews_insert',
      'grant_changeset_reviews_update',
      'grant_changesets_delete',
      'grant_changesets_update',
    ])
    expect(contributorsOf(release.db, 'chs_stable')).toEqual([
      { actor_kind: null, actor_user_id: null, actor_token_id: null },
      { actor_kind: null, actor_user_id: 'usr_asker', actor_token_id: null },
      { actor_kind: 'token', actor_user_id: 'usr_author', actor_token_id: 'tok_author' },
    ])
    expect(contributorsOf(staging.db, 'chs_stable')).toEqual(
      contributorsOf(release.db, 'chs_stable'),
    )
    expect(contributorsOf(staging.db, 'chs_new')).toEqual([
      { actor_kind: 'token', actor_user_id: 'usr_new', actor_token_id: 'tok_new' },
    ])
    expect(
      [release.db, staging.db].map((db) =>
        db.prepare("SELECT generation FROM changesets WHERE id = 'chs_stable'").get(),
      ),
    ).toEqual([{ generation: 1 }, { generation: 2 }])
    for (const db of [release.db, staging.db]) {
      db.exec(`UPDATE changeset_versions SET value = '"1.x"' WHERE id = 'csv_stable'`)
    }
    expect(
      [release.db, staging.db].map((db) =>
        db.prepare("SELECT generation FROM changesets WHERE id = 'chs_stable'").get(),
      ),
    ).toEqual([{ generation: 2 }, { generation: 3 }])
  })

  it('gives a ChangeSet of 2.1 that staging changed after the old 33 every author it had and the unknown one, so no evidence on it reads as independent', async () => {
    const release = upgraded('release')
    const staging = upgraded('staging')
    for (const { db } of [release, staging]) {
      db.exec(`INSERT INTO changeset_evidence (id, site_id, changeset_id, generation, hash, activation_seq, definition_version, build, "check", verdict, findings, coverage, complete, operation_id, producer_kind, producer_user_id, created_at, updated_at)
        VALUES ('evd_outsider', 's', 'chs_legacy', 0, '${HASH}', 0, 1, '{}', 'links', 'pass', '[]', '[]', 1, 'opn_outsider', 'agent', 'usr_outsider', '${AT}', '${AT}')`)
    }
    const independence = async ({ context }: ReturnType<typeof upgraded>) => {
      const listed = await listEvidence(
        { changeset: 'chs_legacy', includeStale: true, limit: 10 },
        context,
      )
      return listed.evidence?.map((one) => [one.id, one.producer.independent])
    }

    expect(contributorsOf(staging.db, 'chs_legacy')).toEqual([
      { actor_kind: null, actor_user_id: null, actor_token_id: null },
      { actor_kind: 'token', actor_user_id: 'usr_author', actor_token_id: 'tok_author' },
      { actor_kind: 'token', actor_user_id: 'usr_editor', actor_token_id: 'tok_editor' },
    ])
    expect([await independence(release), await independence(staging)]).toEqual([
      [['evd_outsider', false]],
      [['evd_outsider', false]],
    ])
  })

  it('takes the base from a deletion of a menu that staging based on the live menu of the old 32 only when the site changed that menu after it', () => {
    const bases = (db: DatabaseSync) =>
      db
        .prepare(
          "SELECT id, base FROM changeset_versions WHERE changeset_id = 'chs_menus' ORDER BY id",
        )
        .all()

    expect([bases(upgraded('release').db), bases(upgraded('staging').db)]).toEqual([
      [
        { id: 'csv_followed', base: null },
        { id: 'csv_last', base: null },
      ],
      [
        { id: 'csv_followed', base: null },
        { id: 'csv_last', base: `[${JSON.stringify(MENU)}]` },
      ],
    ])
  })

  it('moves the generation of no ChangeSet whose menu deletion migration 36 takes the base from', () => {
    const generations = (path: keyof typeof PATHS) => {
      const db = migratedSite(RELEASED_IN_2_1)
      for (const statement of [...SEED_2_1, ...SEED_LEGACY]) db.exec(statement)
      for (const statements of PATHS[path].before) {
        for (const statement of statements) db.exec(statement)
      }
      if (path === 'staging') for (const statement of OPENED_ON_STAGING) db.exec(statement)
      const of = () =>
        db.prepare("SELECT generation FROM changesets WHERE id = 'chs_menus'").get()?.['generation']
      const before = of()
      for (const statements of PATHS[path].after) {
        for (const statement of statements) db.exec(statement)
      }
      return [before, of()]
    }

    const [before, after] = generations('staging')

    expect([typeof before, after]).toEqual(['number', before])
  })

  it('keeps an approval and a scheduled activation of 2.1 valid, read and run by the handlers of 2.2', async () => {
    const { context, store } = upgraded('release')

    const read = await getChangeset({ id: 'chs_stable', limit: 50, conflicts: false }, context)
    const [job] = await store.dueActivations('s', NOW.toISOString())
    const ran = job === undefined ? null : await runScheduledActivation(context, job)

    expect([read.hash, read.approval?.status, read.approval?.reason]).toEqual([HASH, 'valid', null])
    expect([ran?.failure, ran?.ran, typeof ran?.release]).toEqual([null, true, 'string'])
  })
})
