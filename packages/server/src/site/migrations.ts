const SPACES =
  'char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)'

const trimmed = (value: string) => `trim(${value}, ${SPACES})`

const referenceIn = (value: string) =>
  `length(${trimmed(value)}) = 36 AND substr(${trimmed(value)}, 1, 10) = 'asset:ast_' AND substr(${trimmed(value)}, 11) NOT GLOB '*[^0-9a-f]*'`

const assetIdIn = (value: string) => `substr(${trimmed(value)}, 7)`

const tagOf = "json_extract(r.`document`, substr(n.`path`, 1, length(n.`path`) - 3) || '[0]')"

const propOf = (key: string, tag: string) =>
  `n.\`key\` = '${key}' AND n.\`path\` LIKE '%[1]' AND ${tagOf} = '${tag}'`

const ownAlt = "json_extract(r.`document`, n.`path` || '.alt')"

const REVISION_ASSET_USES = [
  'CREATE VIEW `revision_asset_uses` AS',
  `SELECT r.\`site_id\` AS \`site_id\`, r.\`id\` AS \`revision_id\`, ${assetIdIn('t.`value`')} AS \`asset_id\`, 'frontmatter' AS \`source\`, t.\`fullkey\` AS \`json_path\`, NULL AS \`node\`, 'field' AS \`kind\`, NULL AS \`alt\``,
  'FROM `revisions` AS r, json_tree(r.`frontmatter`) AS t',
  `WHERE t.\`type\` = 'text' AND ${referenceIn('t.`value`')}`,
  'UNION ALL',
  `SELECT r.\`site_id\`, r.\`id\`, ${assetIdIn('n.`value`')}, 'body', n.\`fullkey\`, CAST(substr(n.\`fullkey\`, 9) AS INTEGER),`,
  `CASE WHEN ${propOf('src', 'img')} THEN 'image' WHEN ${propOf('href', 'a')} THEN 'link' ELSE 'field' END,`,
  `CASE WHEN ${propOf('src', 'img')} AND typeof(${ownAlt}) = 'text' AND trim(${ownAlt}, ${SPACES}) <> '' THEN ${ownAlt} END`,
  "FROM `revisions` AS r, json_tree(r.`document`, '$.nodes') AS n",
  `WHERE n.\`type\` = 'text' AND ${referenceIn('n.`value`')}`,
].join('\n')

const REVISION_ASSETS_OF = (revision: string) =>
  `INSERT INTO \`revision_assets\` (\`id\`, \`site_id\`, \`revision_id\`, \`asset_id\`, \`source\`, \`json_path\`, \`node\`, \`kind\`, \`alt\`, \`created_at\`, \`updated_at\`)\n\tSELECT 'ras_' || upper(hex(randomblob(13))), u.\`site_id\`, u.\`revision_id\`, u.\`asset_id\`, u.\`source\`, u.\`json_path\`, u.\`node\`, u.\`kind\`, u.\`alt\`, ${revision}.\`updated_at\`, ${revision}.\`updated_at\`\n\tFROM \`revision_asset_uses\` AS u`

const DEFAULT_LOCALE =
  "json_extract((SELECT `definition` FROM `sites` WHERE `id` = `revisions`.`site_id`), '$.defaultLocale')"

const TRANSLATION_OF_REVISION =
  '`t`.`id` = `revisions`.`entry_id` AND `t`.`site_id` = `revisions`.`site_id` AND `t`.`translation_group` IS NOT NULL AND `t`.`locale` <> ' +
  DEFAULT_LOCALE

const SOURCE_AT_REVISION = [
  'SELECT `r`.`id` FROM `entries` AS `t`',
  'JOIN `entries` AS `s` ON `s`.`site_id` = `t`.`site_id` AND `s`.`collection` = `t`.`collection` AND `s`.`translation_group` = `t`.`translation_group` AND `s`.`locale` = ' +
    DEFAULT_LOCALE +
    ' AND `s`.`changeset_id` IS NULL AND `s`.`deleted_at` IS NULL',
  'JOIN `revisions` AS `r` ON `r`.`site_id` = `s`.`site_id` AND `r`.`entry_id` = `s`.`id` AND `r`.`changeset_id` IS NULL AND `r`.`created_at` <= `revisions`.`created_at`',
  `WHERE ${TRANSLATION_OF_REVISION}`,
  'ORDER BY `r`.`created_at` DESC, `r`.`rowid` DESC LIMIT 1',
].join('\n')

const BASE_COLLECTION = (collection: string) =>
  `CASE WHEN instr(${collection}, '@') > 0 THEN substr(${collection}, 1, instr(${collection}, '@') - 1) ELSE ${collection} END`

const IN_GRANT_PATHS = (path: string) =>
  `(\`g\`.\`paths\` IS NULL OR EXISTS (SELECT 1 FROM json_each(\`g\`.\`paths\`) AS \`gp\` WHERE ${path} = \`gp\`.\`value\` OR substr(${path}, 1, length(\`gp\`.\`value\`) + 1) = \`gp\`.\`value\` || '/'))`

const IN_GRANT = (collection: string, path: string) =>
  `(\`g\`.\`collections\` IS NULL OR EXISTS (SELECT 1 FROM json_each(\`g\`.\`collections\`) AS \`gc\` WHERE \`gc\`.\`value\` = ${BASE_COLLECTION(collection)})) AND ${IN_GRANT_PATHS(path)}`

const UNDER_GRANT = (row: 'NEW' | 'OLD', joins = '') =>
  `SELECT 1 FROM \`sites\` AS \`s\` JOIN \`operations\` AS \`o\` ON \`o\`.\`id\` = \`s\`.\`operation_id\` AND \`o\`.\`site_id\` = \`s\`.\`id\` JOIN \`grants\` AS \`g\` ON \`g\`.\`id\` = \`o\`.\`grant_id\` AND \`g\`.\`site_id\` = \`o\`.\`site_id\`${joins} WHERE \`s\`.\`id\` = ${row}.\`site_id\``

const ENTRY_OF = (row: 'NEW' | 'OLD') =>
  ` JOIN \`entries\` AS \`e\` ON \`e\`.\`id\` = ${row}.\`entry_id\` AND \`e\`.\`site_id\` = ${row}.\`site_id\``

const NOT_ITS_CHANGESET = (row: 'NEW' | 'OLD', changeset: string) =>
  `(SELECT \`c\`.\`actor_user_id\` FROM \`changesets\` AS \`c\` WHERE \`c\`.\`id\` = ${changeset} AND \`c\`.\`site_id\` = ${row}.\`site_id\`) IS NOT \`o\`.\`actor_user_id\``

const OUTSIDE_GRANT = (name: string, when: string, condition: string) =>
  `CREATE TRIGGER \`${name}\`\n${when}\nWHEN EXISTS (${condition})\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: outside_grant');\nEND`

const ITEM_OUTSIDE = (row: 'NEW' | 'OLD', also = '') =>
  `${UNDER_GRANT(row, ENTRY_OF(row))} AND (NOT (${IN_GRANT('`e`.`collection`', '`e`.`slug_path`')}) OR (${row}.\`slug_path\` IS NOT NULL AND NOT ${IN_GRANT_PATHS(`${row}.\`slug_path\``)}) OR ${NOT_ITS_CHANGESET(row, `${row}.\`changeset_id\``)}${also})`

const PATH_OF_CHANGE =
  "(SELECT '$' || group_concat('.\"' || j.`value` || '\"', '') FROM json_each(`changeset_versions`.`path`) AS j)"

const LIVE_AT_CHANGE = `(SELECT s.\`definition\` -> ${PATH_OF_CHANGE} FROM \`sites\` AS s WHERE s.\`id\` = \`changeset_versions\`.\`site_id\`)`

const GENERATION_ON_UPDATE =
  'CREATE TRIGGER `changeset_versions_generation_update`\nAFTER UPDATE ON `changeset_versions`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND'

const GRANT_TRIGGERS = [
  "CREATE TRIGGER `grants_active_limit`\nBEFORE INSERT ON `grants`\nWHEN NEW.`kind` = 'delegation' AND NOT EXISTS (SELECT 1 FROM `grants` WHERE `id` = NEW.`id`) AND (SELECT count(*) FROM `grants` WHERE `site_id` = NEW.`site_id` AND `kind` = 'delegation' AND `revoked_at` IS NULL AND `expires_at` > NEW.`created_at`) >= 100\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: limit_reached grants');\nEND",
  "CREATE TRIGGER `grants_fence`\nBEFORE UPDATE OF `checked_at` ON `grants`\nWHEN OLD.`revoked_at` IS NOT NULL OR NEW.`checked_at` >= OLD.`expires_at`\nBEGIN\n\tSELECT CASE WHEN OLD.`revoked_at` IS NOT NULL THEN RAISE(ABORT, 'hollware: grant_revoked') ELSE RAISE(ABORT, 'hollware: grant_expired') END;\nEND",
  "CREATE TRIGGER `grants_budget`\nBEFORE UPDATE OF `used_operations`, `used_revisions`, `used_bytes` ON `grants`\nWHEN NEW.`used_operations` > NEW.`max_operations` OR NEW.`used_revisions` > NEW.`max_revisions` OR NEW.`used_bytes` > NEW.`max_bytes`\nBEGIN\n\tSELECT CASE WHEN NEW.`used_operations` > NEW.`max_operations` THEN RAISE(ABORT, 'hollware: over_budget operations') WHEN NEW.`used_revisions` > NEW.`max_revisions` THEN RAISE(ABORT, 'hollware: over_budget revisions') ELSE RAISE(ABORT, 'hollware: over_budget bytes') END;\nEND",
  "CREATE TRIGGER `grants_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `kind`, `agent_user_id`, `agent`, `intent`, `scopes`, `collections`, `paths`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `created_at` ON `grants`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a grant keeps what it was issued with');\nEND",
  `CREATE TRIGGER \`grants_charge_revision\`\nAFTER INSERT ON \`revisions\`\nWHEN EXISTS (${UNDER_GRANT('NEW')})\nBEGIN\n\tUPDATE \`grants\` SET \`used_revisions\` = \`used_revisions\` + 1, \`used_bytes\` = \`used_bytes\` + length(CAST(NEW.\`markdown\` AS BLOB)) WHERE \`site_id\` = NEW.\`site_id\` AND \`id\` = (SELECT \`o\`.\`grant_id\` FROM \`sites\` AS \`s\` JOIN \`operations\` AS \`o\` ON \`o\`.\`id\` = \`s\`.\`operation_id\` AND \`o\`.\`site_id\` = \`s\`.\`id\` WHERE \`s\`.\`id\` = NEW.\`site_id\`);\nEND`,
  OUTSIDE_GRANT(
    'grant_entries_insert',
    'BEFORE INSERT ON `entries`',
    `${UNDER_GRANT('NEW')} AND NOT (${IN_GRANT('NEW.`collection`', 'NEW.`slug_path`')})`,
  ),
  OUTSIDE_GRANT(
    'grant_entries_update',
    'BEFORE UPDATE ON `entries`',
    `${UNDER_GRANT('NEW')} AND NOT (${IN_GRANT('OLD.`collection`', 'OLD.`slug_path`')} AND ${IN_GRANT('NEW.`collection`', 'NEW.`slug_path`')})`,
  ),
  OUTSIDE_GRANT(
    'grant_revisions_insert',
    'BEFORE INSERT ON `revisions`',
    `${UNDER_GRANT('NEW', ENTRY_OF('NEW'))} AND NOT (${IN_GRANT('`e`.`collection`', '`e`.`slug_path`')})`,
  ),
  OUTSIDE_GRANT(
    'grant_changeset_items_insert',
    'BEFORE INSERT ON `changeset_items`',
    ITEM_OUTSIDE('NEW'),
  ),
  OUTSIDE_GRANT(
    'grant_changeset_items_update',
    'BEFORE UPDATE ON `changeset_items`',
    ITEM_OUTSIDE(
      'NEW',
      ` OR (OLD.\`slug_path\` IS NOT NULL AND NOT ${IN_GRANT_PATHS('OLD.`slug_path`')})`,
    ),
  ),
  OUTSIDE_GRANT(
    'grant_changeset_items_delete',
    'BEFORE DELETE ON `changeset_items`',
    ITEM_OUTSIDE('OLD'),
  ),
  OUTSIDE_GRANT(
    'grant_changesets_update',
    'BEFORE UPDATE ON `changesets`',
    `${UNDER_GRANT('NEW')} AND OLD.\`actor_user_id\` IS NOT \`o\`.\`actor_user_id\``,
  ),
  OUTSIDE_GRANT(
    'grant_changesets_delete',
    'BEFORE DELETE ON `changesets`',
    `${UNDER_GRANT('OLD')} AND OLD.\`actor_user_id\` IS NOT \`o\`.\`actor_user_id\``,
  ),
  OUTSIDE_GRANT(
    'grant_review_items_insert',
    'BEFORE INSERT ON `review_items`',
    `${UNDER_GRANT('NEW', ENTRY_OF('NEW'))} AND NOT (${IN_GRANT('`e`.`collection`', '`e`.`slug_path`')})`,
  ),
]

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

const CONTRIBUTED = (name: string, when: string, changeset: string) =>
  `CREATE TRIGGER \`${name}\`\n${when}\nBEGIN\n\tINSERT INTO \`changeset_contributors\` (\`id\`, \`site_id\`, \`changeset_id\`, \`operation_id\`, \`operation\`, \`actor_kind\`, \`actor_user_id\`, \`actor_token_id\`, \`grant_id\`, \`on_behalf_of\`, \`agent\`, \`created_at\`, \`updated_at\`)\n\tSELECT 'ctb_' || upper(hex(randomblob(13))), \`s\`.\`id\`, ${changeset}, \`o\`.\`id\`, \`o\`.\`name\`, \`o\`.\`actor_kind\`, \`o\`.\`actor_user_id\`, \`o\`.\`actor_token_id\`, \`o\`.\`grant_id\`, \`o\`.\`on_behalf_of\`, CASE WHEN \`o\`.\`agent_id\` IS \`o\`.\`actor_token_id\` THEN NULL ELSE \`o\`.\`agent_id\` END, coalesce(\`o\`.\`created_at\`, ${NOW}), coalesce(\`o\`.\`created_at\`, ${NOW})\n\tFROM \`sites\` AS \`s\` LEFT JOIN \`operations\` AS \`o\` ON \`o\`.\`id\` = \`s\`.\`operation_id\` AND \`o\`.\`site_id\` = \`s\`.\`id\`\n\tWHERE \`s\`.\`id\` = ${changeset.startsWith('NEW') ? 'NEW' : 'OLD'}.\`site_id\` AND NOT EXISTS (SELECT 1 FROM \`changeset_contributors\` AS \`c\` WHERE \`c\`.\`site_id\` = \`s\`.\`id\` AND \`c\`.\`changeset_id\` = ${changeset} AND \`c\`.\`operation_id\` IS \`o\`.\`id\`);\nEND`

const ANONYMIZED = (user: string) =>
  `EXISTS (SELECT 1 FROM \`anonymizations\` WHERE \`site_id\` = OLD.\`site_id\` AND \`user_id\` = OLD.\`${user}\`)`

const FORMER_OR_KEPT = (user: string, token: string | null) =>
  `((NEW.\`${user}\` IS OLD.\`${user}\`${token === null ? '' : ` AND NEW.\`${token}\` IS OLD.\`${token}\``}) OR (${ANONYMIZED(user)} AND NEW.\`${user}\` = 'usr_00000000000000000000000000'${token === null ? '' : ` AND NEW.\`${token}\` IS NULL`}))`

const KEPT = (columns: readonly string[]) =>
  columns.map((column) => `NEW.\`${column}\` IS OLD.\`${column}\``).join(' AND ')

const CHANGESET_OUTSIDE = (changeset: string) =>
  `(EXISTS (SELECT 1 FROM \`changeset_items\` AS \`i\` JOIN \`entries\` AS \`e\` ON \`e\`.\`id\` = \`i\`.\`entry_id\` AND \`e\`.\`site_id\` = \`i\`.\`site_id\` WHERE \`i\`.\`site_id\` = \`s\`.\`id\` AND \`i\`.\`changeset_id\` = ${changeset} AND (NOT (${IN_GRANT('`e`.`collection`', '`e`.`slug_path`')}) OR (\`i\`.\`slug_path\` IS NOT NULL AND NOT ${IN_GRANT_PATHS('`i`.`slug_path`')}))) OR EXISTS (SELECT 1 FROM \`changeset_versions\` AS \`v\` WHERE \`v\`.\`site_id\` = \`s\`.\`id\` AND \`v\`.\`changeset_id\` = ${changeset}))`

const CONTRIBUTOR_ROW = (source: string, only: string) =>
  `INSERT INTO \`changeset_contributors\` (\`id\`, \`site_id\`, \`changeset_id\`, \`actor_kind\`, \`actor_user_id\`, \`actor_token_id\`, \`created_at\`, \`updated_at\`)\nSELECT 'ctb_' || upper(hex(randomblob(13))), \`k\`.\`site_id\`, \`k\`.\`changeset_id\`, \`k\`.\`actor_kind\`, \`k\`.\`actor_user_id\`, \`k\`.\`actor_token_id\`, \`k\`.\`at\`, \`k\`.\`at\` FROM (${source}) AS \`k\`\nWHERE EXISTS (SELECT 1 FROM \`changesets\` AS \`c\` WHERE \`c\`.\`id\` = \`k\`.\`changeset_id\` AND \`c\`.\`site_id\` = \`k\`.\`site_id\`) AND NOT EXISTS (SELECT 1 FROM \`changeset_contributors\` AS \`p\` WHERE \`p\`.\`site_id\` = \`k\`.\`site_id\` AND \`p\`.\`changeset_id\` = \`k\`.\`changeset_id\` AND \`p\`.\`actor_kind\` IS \`k\`.\`actor_kind\` AND \`p\`.\`actor_user_id\` IS \`k\`.\`actor_user_id\` AND \`p\`.\`actor_token_id\` IS \`k\`.\`actor_token_id\`)${only}`

const CONTRIBUTORS_BEFORE = (only = '') => [
  CONTRIBUTOR_ROW(
    'SELECT `site_id`, `id` AS `changeset_id`, `actor_kind`, `actor_user_id`, `actor_token_id`, `created_at` AS `at` FROM `changesets`',
    only,
  ),
  CONTRIBUTOR_ROW(
    'SELECT `site_id`, `changeset_id`, `actor_kind`, `actor_user_id`, `actor_token_id`, min(`created_at`) AS `at` FROM `revisions` WHERE `changeset_id` IS NOT NULL GROUP BY `site_id`, `changeset_id`, `actor_kind`, `actor_user_id`, `actor_token_id`',
    only,
  ),
  CONTRIBUTOR_ROW(
    'SELECT `site_id`, `changeset_id`, NULL AS `actor_kind`, `requested_by` AS `actor_user_id`, NULL AS `actor_token_id`, min(`created_at`) AS `at` FROM `changeset_reviews` GROUP BY `site_id`, `changeset_id`, `requested_by`',
    only,
  ),
  CONTRIBUTOR_ROW(
    'SELECT `site_id`, `id` AS `changeset_id`, NULL AS `actor_kind`, NULL AS `actor_user_id`, NULL AS `actor_token_id`, `updated_at` AS `at` FROM `changesets`',
    only,
  ),
]

const REVIEW_GRANT_TRIGGERS = [
  OUTSIDE_GRANT(
    'grant_changeset_reviews_insert',
    'BEFORE INSERT ON `changeset_reviews`',
    `${UNDER_GRANT('NEW')} AND (${NOT_ITS_CHANGESET('NEW', 'NEW.`changeset_id`')} OR ${CHANGESET_OUTSIDE('NEW.`changeset_id`')})`,
  ),
  OUTSIDE_GRANT(
    'grant_changeset_reviews_update',
    'BEFORE UPDATE ON `changeset_reviews`',
    `${UNDER_GRANT('NEW')} AND ${NOT_ITS_CHANGESET('NEW', 'OLD.`changeset_id`')}`,
  ),
]

const OWNED = (row: 'NEW' | 'OLD') => `${UNDER_GRANT(row)} AND \`g\`.\`kind\` <> 'event'`

const OWN_TRIGGERS = [
  OUTSIDE_GRANT(
    'grant_changeset_reviews_insert',
    'BEFORE INSERT ON `changeset_reviews`',
    `${OWNED('NEW')} AND ${NOT_ITS_CHANGESET('NEW', 'NEW.`changeset_id`')}`,
  ),
  OUTSIDE_GRANT(
    'grant_changeset_reviews_update',
    'BEFORE UPDATE ON `changeset_reviews`',
    `${OWNED('NEW')} AND (${NOT_ITS_CHANGESET('NEW', 'OLD.`changeset_id`')} OR OLD.\`requested_by\` IS NOT \`o\`.\`actor_user_id\`)`,
  ),
  OUTSIDE_GRANT(
    'grant_changeset_items_insert',
    'BEFORE INSERT ON `changeset_items`',
    `${OWNED('NEW')} AND ${NOT_ITS_CHANGESET('NEW', 'NEW.`changeset_id`')}`,
  ),
  OUTSIDE_GRANT(
    'grant_changeset_items_update',
    'BEFORE UPDATE ON `changeset_items`',
    `${OWNED('NEW')} AND ${NOT_ITS_CHANGESET('NEW', 'NEW.`changeset_id`')}`,
  ),
  OUTSIDE_GRANT(
    'grant_changeset_items_delete',
    'BEFORE DELETE ON `changeset_items`',
    `${OWNED('OLD')} AND ${NOT_ITS_CHANGESET('OLD', 'OLD.`changeset_id`')}`,
  ),
  OUTSIDE_GRANT(
    'grant_changesets_update',
    'BEFORE UPDATE ON `changesets`',
    `${OWNED('NEW')} AND OLD.\`actor_user_id\` IS NOT \`o\`.\`actor_user_id\``,
  ),
  OUTSIDE_GRANT(
    'grant_changesets_delete',
    'BEFORE DELETE ON `changesets`',
    `${OWNED('OLD')} AND OLD.\`actor_user_id\` IS NOT \`o\`.\`actor_user_id\``,
  ),
]

const GRANT_COLUMNS =
  '`id`, `site_id`, `kind`, `agent_user_id`, `agent`, `issued_by`, `intent`, `scopes`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `used_operations`, `used_revisions`, `used_bytes`, `revoked_at`, `checked_at`, `changeset_id`, `review_id`, `generation`, `changeset_hash`, `created_at`, `updated_at`'

const LEGACY =
  ' AND EXISTS (SELECT 1 FROM `__legacy_changesets` AS `u` WHERE `u`.`site_id` = `k`.`site_id` AND `u`.`id` = `k`.`changeset_id`)'

const MENU_DELETION_FOLLOWED =
  "UPDATE `changeset_versions` SET `base` = NULL WHERE `value` IS NULL AND `base` IS NOT NULL AND json_extract(`path`, '$[0]') = 'menus' AND json_array_length(`path`) = 2 AND EXISTS (SELECT 1 FROM `definition_changes` AS `d` WHERE `d`.`site_id` = `changeset_versions`.`site_id` AND `d`.`path` = `changeset_versions`.`path` AND `d`.`created_at` > `changeset_versions`.`updated_at`)"

const CONTRIBUTED_ON_DEFINITION_UPDATE = CONTRIBUTED(
  'changeset_contributors_definition_update',
  'AFTER UPDATE ON `changeset_versions`',
  'NEW.`changeset_id`',
)

const REVISION_IN = (json: string) =>
  `coalesce(cast(json_extract(${json}, '$.revision') AS integer), 0)`

const NO_REVISION_WAS_HIGHER = `UPDATE \`changeset_versions\` SET \`ceiling\` = (SELECT coalesce(sum(\`generation\`), 0) FROM \`changesets\`) + max(${REVISION_IN(LIVE_AT_CHANGE)}, (SELECT coalesce(max(max(${REVISION_IN('`c`.`before`')}, ${REVISION_IN('`c`.`after`')})), 0) FROM \`definition_changes\` AS \`c\` WHERE \`c\`.\`site_id\` = \`changeset_versions\`.\`site_id\` AND \`c\`.\`path\` = \`changeset_versions\`.\`path\`))`

export const SITE_MIGRATIONS: readonly (readonly string[])[] = [
  [
    'CREATE TABLE `entries` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`collection` text NOT NULL,\n\t`locale` text NOT NULL,\n\t`slug` text NOT NULL,\n\t`translation_group` text,\n\t`status` text NOT NULL,\n\t`version` integer NOT NULL,\n\t`head_rev` text NOT NULL,\n\t`published_rev` text,\n\t`published_at` text,\n\t`published_sort_key` text,\n\t`scheduled_at` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `deleted_at` text, `parent_id` text, `position` integer, `slug_path` text DEFAULT \'\' NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "entries_status" CHECK("entries"."status" IN (\'draft\', \'scheduled\', \'published\')),\n\tCONSTRAINT "entries_version" CHECK("entries"."version" >= 1),\n\tCONSTRAINT "entries_draft" CHECK("entries"."status" <> \'draft\' OR ("entries"."published_rev" IS NULL AND "entries"."published_sort_key" IS NULL AND "entries"."scheduled_at" IS NULL)),\n\tCONSTRAINT "entries_published" CHECK("entries"."status" <> \'published\' OR ("entries"."published_rev" IS NOT NULL AND "entries"."published_at" IS NOT NULL AND "entries"."published_sort_key" IS NOT NULL)),\n\tCONSTRAINT "entries_scheduled" CHECK("entries"."status" <> \'scheduled\' OR "entries"."scheduled_at" IS NOT NULL)\n)',
    'CREATE TABLE `publications` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`action` text NOT NULL,\n\t`revision_id` text,\n\t`verdict` text,\n\t`acknowledged` text NOT NULL,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "publications_action" CHECK("publications"."action" IN (\'publish\', \'unpublish\')),\n\tCONSTRAINT "publications_shape" CHECK(("publications"."action" = \'publish\' AND "publications"."revision_id" IS NOT NULL AND "publications"."verdict" IS NOT NULL) OR ("publications"."action" = \'unpublish\' AND "publications"."revision_id" IS NULL AND "publications"."verdict" IS NULL)),\n\tCONSTRAINT "publications_actor_kind" CHECK("publications"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "publications_json" CHECK(json_valid("publications"."acknowledged") AND json_type("publications"."acknowledged") = \'array\' AND ("publications"."verdict" IS NULL OR json_valid("publications"."verdict")) AND ("publications"."actor_meta" IS NULL OR json_valid("publications"."actor_meta")))\n)',
    'CREATE TABLE `revision_tags` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`revision_id` text NOT NULL,\n\t`tag` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE TABLE `revisions` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`markdown` text NOT NULL,\n\t`frontmatter` text NOT NULL,\n\t`document` text NOT NULL,\n\t`comark_version` text NOT NULL,\n\t`pipeline_version` text NOT NULL,\n\t`word_count` integer NOT NULL,\n\t`verdict` text NOT NULL,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `code_words` integer DEFAULT 0 NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "revisions_actor_kind" CHECK("revisions"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "revisions_json" CHECK(json_valid("revisions"."frontmatter") AND json_valid("revisions"."document") AND json_valid("revisions"."verdict") AND ("revisions"."actor_meta" IS NULL OR json_valid("revisions"."actor_meta"))),\n\tCONSTRAINT "revisions_word_count" CHECK("revisions"."word_count" >= 0)\n)',
    'CREATE TABLE `sites` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL\n, `definition` text, `version` integer DEFAULT 0 NOT NULL, `deleted_at` text, `content_version` integer DEFAULT 0 NOT NULL)',
    'CREATE TABLE `deliveries` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`event_id` text NOT NULL,\n\t`subscriber` text NOT NULL,\n\t`attempts` integer NOT NULL,\n\t`delivered_at` text,\n\t`last_error` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`event_id`,`site_id`) REFERENCES `outbox`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "deliveries_attempts" CHECK("deliveries"."attempts" >= 0)\n)',
    'CREATE TABLE `schedules` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`scheduled_at` text NOT NULL,\n\t`version` integer NOT NULL,\n\t`acknowledged` text NOT NULL,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `group_id` text,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "schedules_actor_kind" CHECK("schedules"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "schedules_json" CHECK(json_valid("schedules"."acknowledged") AND json_type("schedules"."acknowledged") = \'array\' AND ("schedules"."actor_meta" IS NULL OR json_valid("schedules"."actor_meta")))\n)',
    "CREATE VIRTUAL TABLE `entries_fts` USING fts5(\n\t`title`,\n\t`tags`,\n\t`body`,\n\t`entry_id` UNINDEXED,\n\t`site_id` UNINDEXED,\n\t`collection` UNINDEXED,\n\t`locale` UNINDEXED,\n\ttokenize = 'unicode61 remove_diacritics 2'\n)",
    'CREATE TABLE `entry_embeddings` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`revision_id` text NOT NULL,\n\t`model` text NOT NULL,\n\t`chunker_version` text NOT NULL,\n\t`pieces` integer NOT NULL,\n\t`related` text DEFAULT \'[]\' NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE cascade,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "entry_embeddings_pieces" CHECK("entry_embeddings"."pieces" >= 1)\n)',
    'CREATE TABLE `review_comments` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`review_id` text NOT NULL,\n\t`author_id` text NOT NULL,\n\t`author_meta` text,\n\t`body` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `entry_id` text, `line_from` integer, `line_to` integer,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`review_id`,`site_id`) REFERENCES `reviews`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "review_comments_body" CHECK(length("review_comments"."body") BETWEEN 1 AND 4000)\n)',
    'CREATE TABLE `unpublishes` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`unpublish_at` text NOT NULL,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "unpublishes_actor_kind" CHECK("unpublishes"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "unpublishes_json" CHECK("unpublishes"."actor_meta" IS NULL OR json_valid("unpublishes"."actor_meta"))\n)',
    "CREATE TABLE `redirects` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`collection` text NOT NULL,\n\t`locale` text NOT NULL,\n\t`from_slug` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `from_path` text DEFAULT '' NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action\n)",
    'CREATE TABLE "reviews" (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`revision_id` text NOT NULL,\n\t`status` text NOT NULL,\n\t`acknowledged` text NOT NULL,\n\t`requested_by` text NOT NULL,\n\t`requested_meta` text,\n\t`decided_by` text,\n\t`decided_at` text,\n\t`note` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `requested_by_name` text,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "reviews_status" CHECK("status" IN (\'pending\', \'approved\', \'changes_requested\', \'rejected\', \'cancelled\')),\n\tCONSTRAINT "reviews_decided" CHECK(("status" IN (\'pending\', \'cancelled\')) OR ("decided_by" IS NOT NULL AND "decided_at" IS NOT NULL)),\n\tCONSTRAINT "reviews_json" CHECK(json_valid("acknowledged") AND json_type("acknowledged") = \'array\' AND ("requested_meta" IS NULL OR json_valid("requested_meta")))\n)',
    'CREATE TABLE "outbox" (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`entry_id` text,\n\t`payload` text NOT NULL,\n\t`sent_at` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `abandoned_at` text,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "outbox_kind" CHECK("kind" IN (\'entry.published\', \'entry.unpublished\', \'site.changed\', \'review.requested\', \'review.decided\')),\n\tCONSTRAINT "outbox_entry" CHECK(("kind" = \'site.changed\') = ("entry_id" IS NULL)),\n\tCONSTRAINT "outbox_json" CHECK(json_valid("payload") AND json_type("payload") = \'object\')\n)',
    'CREATE TABLE `entry_purges` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`purged_by` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE TABLE `anonymizations` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`user_id` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE TABLE `review_items` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`review_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`revision_id` text,\n\t`base_revision_id` text,\n\t`action` text NOT NULL,\n\t`excluded` integer DEFAULT 0 NOT NULL,\n\t`active` integer NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`review_id`,`site_id`) REFERENCES `reviews`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`base_revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "review_items_action" CHECK("review_items"."action" IN (\'publish\', \'unpublish\')),\n\tCONSTRAINT "review_items_revision_of_action" CHECK(("review_items"."action" = \'publish\') = ("review_items"."revision_id" IS NOT NULL)),\n\tCONSTRAINT "review_items_flags" CHECK("review_items"."excluded" IN (0, 1) AND "review_items"."active" IN (0, 1))\n)',
    'CREATE TABLE `review_agent_runs` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`review_id` text NOT NULL,\n\t`agent` text NOT NULL,\n\t`status` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`review_id`,`site_id`) REFERENCES `reviews`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "review_agent_runs_status" CHECK("review_agent_runs"."status" IN (\'queued\', \'commented\', \'failed\'))\n)',
    "CREATE TABLE \"assets\" (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`sha256` text NOT NULL,\n\t`format` text NOT NULL,\n\t`width` integer,\n\t`height` integer,\n\t`bytes` integer NOT NULL,\n\t`widths` text DEFAULT '[]' NOT NULL,\n\t`original_format` text NOT NULL,\n\t`original_bytes` integer NOT NULL,\n\t`alt` text NOT NULL,\n\t`filename` text NOT NULL,\n\t`created_by` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT \"assets_formats\" CHECK(\"format\" IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/svg+xml', 'video/mp4', 'video/webm', 'application/pdf') AND \"original_format\" IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/svg+xml', 'video/mp4', 'video/webm', 'application/pdf')),\n\tCONSTRAINT \"assets_sizes\" CHECK(\"bytes\" > 0 AND \"original_bytes\" > 0 AND length(\"alt\") BETWEEN 1 AND 500 AND length(\"filename\") BETWEEN 1 AND 200 AND length(\"sha256\") = 64)\n)",
    'CREATE TABLE `uploads` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`key` text NOT NULL,\n\t`multipart_id` text NOT NULL,\n\t`filename` text NOT NULL,\n\t`alt` text NOT NULL,\n\t`bytes` integer NOT NULL,\n\t`part_bytes` integer NOT NULL,\n\t`created_by` text NOT NULL,\n\t`expires_at` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL, `claimed_at` text,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "uploads_sizes" CHECK("uploads"."bytes" > 0 AND "uploads"."part_bytes" >= 5242880 AND length("uploads"."alt") BETWEEN 1 AND 500 AND length("uploads"."filename") BETWEEN 1 AND 200)\n)',
    'CREATE INDEX `entries_head` ON `entries` (`site_id`,`collection`,`updated_at`,`id`)',
    'CREATE INDEX `entries_head_locale` ON `entries` (`site_id`,`collection`,`locale`,`updated_at`,`id`)',
    'CREATE INDEX `entries_published` ON `entries` (`site_id`,`collection`,`locale`,`published_sort_key`,`id`) WHERE "entries"."status" = \'published\'',
    'CREATE UNIQUE INDEX `entries_id_site` ON `entries` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `entries_slug` ON `entries` (`site_id`,`collection`,`locale`,`slug`)',
    'CREATE UNIQUE INDEX `entries_translation` ON `entries` (`site_id`,`collection`,`translation_group`,`locale`)',
    'CREATE INDEX `publications_entry` ON `publications` (`entry_id`,`created_at`)',
    'CREATE UNIQUE INDEX `publications_id_site` ON `publications` (`id`,`site_id`)',
    'CREATE INDEX `revision_tags_by_tag` ON `revision_tags` (`site_id`,`tag`)',
    'CREATE UNIQUE INDEX `revision_tags_id_site` ON `revision_tags` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `revision_tags_tag` ON `revision_tags` (`revision_id`,`tag`)',
    'CREATE INDEX `revisions_entry` ON `revisions` (`entry_id`,`created_at`)',
    'CREATE UNIQUE INDEX `revisions_id_site` ON `revisions` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `deliveries_id_site` ON `deliveries` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `deliveries_event_subscriber` ON `deliveries` (`event_id`,`subscriber`)',
    'CREATE INDEX `schedules_due` ON `schedules` (`scheduled_at`)',
    'CREATE UNIQUE INDEX `schedules_id_site` ON `schedules` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `schedules_entry` ON `schedules` (`site_id`,`entry_id`)',
    'CREATE UNIQUE INDEX `entry_embeddings_id_site` ON `entry_embeddings` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `entry_embeddings_entry` ON `entry_embeddings` (`site_id`,`entry_id`)',
    'CREATE INDEX `review_comments_review` ON `review_comments` (`site_id`,`review_id`,`created_at`)',
    'CREATE UNIQUE INDEX `review_comments_id_site` ON `review_comments` (`id`,`site_id`)',
    'CREATE INDEX `unpublishes_due` ON `unpublishes` (`unpublish_at`)',
    'CREATE UNIQUE INDEX `unpublishes_id_site` ON `unpublishes` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `unpublishes_entry` ON `unpublishes` (`site_id`,`entry_id`)',
    'CREATE INDEX `redirects_entry` ON `redirects` (`site_id`,`entry_id`)',
    'CREATE UNIQUE INDEX `redirects_id_site` ON `redirects` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `reviews_pending` ON `reviews` (`site_id`,`entry_id`) WHERE "reviews"."status" = \'pending\'',
    'CREATE INDEX `reviews_queue` ON `reviews` (`site_id`,`status`,`created_at`)',
    'CREATE UNIQUE INDEX `reviews_id_site` ON `reviews` (`id`,`site_id`)',
    'CREATE INDEX `outbox_unsent` ON `outbox` (`sent_at`,`created_at`)',
    'CREATE UNIQUE INDEX `outbox_id_site` ON `outbox` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `entry_purges_id_site` ON `entry_purges` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `entry_purges_entry` ON `entry_purges` (`site_id`,`entry_id`)',
    'CREATE UNIQUE INDEX `anonymizations_id_site` ON `anonymizations` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `review_items_active` ON `review_items` (`site_id`,`entry_id`) WHERE "review_items"."active" = 1',
    'CREATE INDEX `review_items_review` ON `review_items` (`site_id`,`review_id`)',
    'CREATE UNIQUE INDEX `review_items_id_site` ON `review_items` (`id`,`site_id`)',
    'CREATE INDEX `review_agent_runs_review` ON `review_agent_runs` (`site_id`,`review_id`)',
    'CREATE UNIQUE INDEX `review_agent_runs_id_site` ON `review_agent_runs` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `review_agent_runs_review_agent` ON `review_agent_runs` (`review_id`,`agent`)',
    'CREATE INDEX `assets_site_time` ON `assets` (`site_id`,`created_at`,`id`)',
    'CREATE UNIQUE INDEX `assets_id_site` ON `assets` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `assets_sha256` ON `assets` (`site_id`,`sha256`)',
    'CREATE INDEX `uploads_expiry` ON `uploads` (`expires_at`)',
    'CREATE UNIQUE INDEX `uploads_id_site` ON `uploads` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `redirects_from_path` ON `redirects` (`site_id`,`collection`,`locale`,`from_path`)',
    'CREATE INDEX `redirects_from` ON `redirects` (`site_id`,`collection`,`locale`,`from_slug`)',
    'CREATE INDEX `entries_children` ON `entries` (`site_id`,`collection`,`locale`,`parent_id`,`position`)',
    'CREATE INDEX `entries_slug_path` ON `entries` (`site_id`,`collection`,`locale`,`slug_path`)',
    "CREATE TRIGGER `revisions_no_replace`\nBEFORE INSERT ON `revisions`\nWHEN EXISTS (SELECT 1 FROM `revisions` WHERE `id` = NEW.`id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision with this id already exists');\nEND",
    "CREATE TRIGGER `revision_tags_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `revision_id`, `tag`, `created_at` ON `revision_tags`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision tag never changes');\nEND",
    "CREATE TRIGGER `revision_tags_no_replace`\nBEFORE INSERT ON `revision_tags`\nWHEN EXISTS (SELECT 1 FROM `revision_tags` WHERE `id` = NEW.`id` OR (`revision_id` = NEW.`revision_id` AND `tag` = NEW.`tag`))\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: this revision already has this tag');\nEND",
    "CREATE TRIGGER `publications_no_replace`\nBEFORE INSERT ON `publications`\nWHEN EXISTS (SELECT 1 FROM `publications` WHERE `id` = NEW.`id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a publication with this id already exists');\nEND",
    "CREATE TRIGGER `entries_fts_publication` AFTER UPDATE OF `published_rev` ON `entries`\nBEGIN\n\tDELETE FROM `entries_fts` WHERE `entry_id` = OLD.`id`;\n\tINSERT INTO `entries_fts` (`title`, `tags`, `body`, `entry_id`, `site_id`, `collection`, `locale`)\n\tSELECT\n\t\tcoalesce(json_extract(r.`frontmatter`, '$.title'), ''),\n\t\tcoalesce((SELECT group_concat(t.`tag`, ' ') FROM `revision_tags` t WHERE t.`revision_id` = r.`id`), ''),\n\t\tcoalesce((SELECT group_concat(n.`value`, ' ') FROM json_tree(r.`document`, '$.nodes') n\n\t\t\tWHERE n.`type` = 'text' AND typeof(n.`key`) = 'integer' AND n.`key` >= 2), ''),\n\t\tNEW.`id`, NEW.`site_id`, NEW.`collection`, NEW.`locale`\n\tFROM `revisions` r\n\tWHERE NEW.`published_rev` IS NOT NULL AND r.`id` = NEW.`published_rev`;\nEND",
    'CREATE TRIGGER `entries_fts_removal` AFTER DELETE ON `entries`\nBEGIN\n\tDELETE FROM `entries_fts` WHERE `entry_id` = OLD.`id`;\nEND',
    "CREATE TRIGGER `entry_purges_no_delete`\nBEFORE DELETE ON `entry_purges`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: the record of a purge is never deleted');\nEND",
    "CREATE TRIGGER `revisions_no_delete`\nBEFORE DELETE ON `revisions`\nWHEN NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision is never deleted');\nEND",
    "CREATE TRIGGER `revision_tags_no_delete`\nBEFORE DELETE ON `revision_tags`\nWHEN NOT EXISTS (\n\tSELECT 1 FROM `entry_purges` AS `p` JOIN `revisions` AS `r` ON `r`.`entry_id` = `p`.`entry_id` AND `r`.`site_id` = `p`.`site_id`\n\tWHERE `r`.`id` = OLD.`revision_id` AND `r`.`site_id` = OLD.`site_id`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision tag is never deleted');\nEND",
    "CREATE TRIGGER `publications_no_delete`\nBEFORE DELETE ON `publications`\nWHEN NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a publication is never deleted');\nEND",
    "CREATE TRIGGER `revisions_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `entry_id`, `markdown`, `verdict`, `actor_kind`, `actor_user_id`, `actor_token_id`, `actor_meta`, `created_at` ON `revisions`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`actor_user_id`)\n\tAND NEW.`actor_user_id` = 'usr_00000000000000000000000000' AND NEW.`actor_token_id` IS NULL AND NEW.`actor_meta` IS NULL\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`markdown` IS OLD.`markdown` AND NEW.`verdict` IS OLD.`verdict` AND NEW.`actor_kind` IS OLD.`actor_kind` AND NEW.`created_at` IS OLD.`created_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: only the derived columns of a revision change');\nEND",
    "CREATE TRIGGER `publications_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `entry_id`, `action`, `revision_id`, `verdict`, `acknowledged`, `actor_kind`, `actor_user_id`, `actor_token_id`, `actor_meta`, `created_at` ON `publications`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`actor_user_id`)\n\tAND NEW.`actor_user_id` = 'usr_00000000000000000000000000' AND NEW.`actor_token_id` IS NULL AND NEW.`actor_meta` IS NULL\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`action` IS OLD.`action` AND NEW.`revision_id` IS OLD.`revision_id` AND NEW.`verdict` IS OLD.`verdict` AND NEW.`acknowledged` IS OLD.`acknowledged` AND NEW.`actor_kind` IS OLD.`actor_kind` AND NEW.`created_at` IS OLD.`created_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a publication never changes');\nEND",
    "CREATE TRIGGER `entry_purges_immutable`\nBEFORE UPDATE ON `entry_purges`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`purged_by`)\n\tAND NEW.`purged_by` = 'usr_00000000000000000000000000'\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`updated_at` IS OLD.`updated_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: the record of a purge never changes');\nEND",
    "CREATE TRIGGER `reviews_close_items`\nAFTER UPDATE OF `status` ON `reviews`\nWHEN OLD.`status` = 'pending' AND NEW.`status` <> 'pending'\nBEGIN\n\tUPDATE `review_items` SET `active` = 0, `updated_at` = NEW.`updated_at`\n\tWHERE `site_id` = NEW.`site_id` AND `review_id` = NEW.`id` AND `active` = 1;\nEND",
    "CREATE TRIGGER `assets_no_delete`\nBEFORE DELETE ON `assets`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: an asset is never deleted, since a revision may name it');\nEND",
    "CREATE TRIGGER `assets_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `sha256`, `format`, `width`, `height`, `bytes`, `original_format`, `original_bytes`, `filename`, `created_by`, `created_at` ON `assets`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`created_by`)\n\tAND NEW.`created_by` = 'usr_00000000000000000000000000'\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`sha256` IS OLD.`sha256` AND NEW.`format` IS OLD.`format` AND NEW.`width` IS OLD.`width` AND NEW.`height` IS OLD.`height` AND NEW.`bytes` IS OLD.`bytes` AND NEW.`original_format` IS OLD.`original_format` AND NEW.`original_bytes` IS OLD.`original_bytes` AND NEW.`filename` IS OLD.`filename` AND NEW.`created_at` IS OLD.`created_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: only the alt of an asset changes');\nEND",
    'CREATE TRIGGER `entries_content_version_insert`\nAFTER INSERT ON `entries`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `entries_content_version_update`\nAFTER UPDATE ON `entries`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `entries_content_version_delete`\nAFTER DELETE ON `entries`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = OLD.`site_id`;\nEND',
    'CREATE TRIGGER `redirects_content_version_insert`\nAFTER INSERT ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `redirects_content_version_update`\nAFTER UPDATE ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `redirects_content_version_delete`\nAFTER DELETE ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = OLD.`site_id`;\nEND',
    'CREATE TRIGGER `assets_content_version_insert`\nAFTER INSERT ON `assets`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `assets_content_version_update`\nAFTER UPDATE ON `assets`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `entry_embeddings_content_version_insert`\nAFTER INSERT ON `entry_embeddings`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `entry_embeddings_content_version_update`\nAFTER UPDATE ON `entry_embeddings`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `entry_embeddings_content_version_delete`\nAFTER DELETE ON `entry_embeddings`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = OLD.`site_id`;\nEND',
    "CREATE TRIGGER `reviews_requested_event`\nAFTER INSERT ON `reviews`\nWHEN NEW.`status` = 'pending'\nBEGIN\n\tINSERT INTO `outbox` (`id`, `site_id`, `kind`, `entry_id`, `payload`, `sent_at`, `created_at`, `updated_at`)\n\tSELECT 'evt_' || upper(hex(randomblob(13))), NEW.`site_id`, 'review.requested', NEW.`entry_id`,\n\t\tjson_object(\n\t\t\t'id', NULL,\n\t\t\t'kind', 'review.requested',\n\t\t\t'site', NEW.`site_id`,\n\t\t\t'at', NEW.`updated_at`,\n\t\t\t'cacheTags', json('[]'),\n\t\t\t'review', json_object(\n\t\t\t\t'id', NEW.`id`,\n\t\t\t\t'status', NEW.`status`,\n\t\t\t\t'requestedBy', NEW.`requested_by_name`,\n\t\t\t\t'note', NEW.`note`\n\t\t\t),\n\t\t\t'entry', json_object(\n\t\t\t\t'id', `entries`.`id`,\n\t\t\t\t'collection', `entries`.`collection`,\n\t\t\t\t'locale', `entries`.`locale`,\n\t\t\t\t'slug', `entries`.`slug`,\n\t\t\t\t'translationGroup', `entries`.`translation_group`\n\t\t\t),\n\t\t\t'adminPath', '/admin/reviews?review=' || NEW.`id`\n\t\t),\n\t\tNULL, NEW.`updated_at`, NEW.`updated_at`\n\tFROM `entries`\n\tWHERE `entries`.`id` = NEW.`entry_id` AND `entries`.`site_id` = NEW.`site_id`;\n\tUPDATE `outbox` SET `payload` = json_set(`payload`, '$.id', `id`) WHERE `rowid` = last_insert_rowid();\nEND",
    "CREATE TRIGGER `reviews_decided_event`\nAFTER UPDATE OF `status` ON `reviews`\nWHEN OLD.`status` = 'pending' AND NEW.`status` <> 'pending'\nBEGIN\n\tINSERT INTO `outbox` (`id`, `site_id`, `kind`, `entry_id`, `payload`, `sent_at`, `created_at`, `updated_at`)\n\tSELECT 'evt_' || upper(hex(randomblob(13))), NEW.`site_id`, 'review.decided', NEW.`entry_id`,\n\t\tjson_object(\n\t\t\t'id', NULL,\n\t\t\t'kind', 'review.decided',\n\t\t\t'site', NEW.`site_id`,\n\t\t\t'at', NEW.`updated_at`,\n\t\t\t'cacheTags', json('[]'),\n\t\t\t'review', json_object(\n\t\t\t\t'id', NEW.`id`,\n\t\t\t\t'status', NEW.`status`,\n\t\t\t\t'requestedBy', NEW.`requested_by_name`,\n\t\t\t\t'note', NEW.`note`\n\t\t\t),\n\t\t\t'entry', json_object(\n\t\t\t\t'id', `entries`.`id`,\n\t\t\t\t'collection', `entries`.`collection`,\n\t\t\t\t'locale', `entries`.`locale`,\n\t\t\t\t'slug', `entries`.`slug`,\n\t\t\t\t'translationGroup', `entries`.`translation_group`\n\t\t\t),\n\t\t\t'items', json((SELECT coalesce(json_group_array(json_object('entryId', `item`.`entry_id`, 'action', `item`.`action`)), '[]')\n\t\t\t\tFROM (SELECT `entry_id`, `action` FROM `review_items` WHERE `site_id` = NEW.`site_id` AND `review_id` = NEW.`id` ORDER BY `rowid`) AS `item`)),\n\t\t\t'adminPath', '/admin/reviews?review=' || NEW.`id`\n\t\t),\n\t\tNULL, NEW.`updated_at`, NEW.`updated_at`\n\tFROM `entries`\n\tWHERE `entries`.`id` = NEW.`entry_id` AND `entries`.`site_id` = NEW.`site_id`;\n\tUPDATE `outbox` SET `payload` = json_set(`payload`, '$.id', `id`) WHERE `rowid` = last_insert_rowid();\nEND",
  ],
  ["ALTER TABLE `sites` ADD `store` text DEFAULT 'd1' NOT NULL"],
  [
    'DROP TRIGGER `revisions_no_delete`',
    "CREATE TRIGGER `revisions_no_delete`\nBEFORE DELETE ON `revisions`\nWHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision is never deleted');\nEND",
    'DROP TRIGGER `revision_tags_no_delete`',
    "CREATE TRIGGER `revision_tags_no_delete`\nBEFORE DELETE ON `revision_tags`\nWHEN (NOT EXISTS (\n\tSELECT 1 FROM `entry_purges` AS `p` JOIN `revisions` AS `r` ON `r`.`entry_id` = `p`.`entry_id` AND `r`.`site_id` = `p`.`site_id`\n\tWHERE `r`.`id` = OLD.`revision_id` AND `r`.`site_id` = OLD.`site_id`\n)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision tag is never deleted');\nEND",
    'DROP TRIGGER `publications_no_delete`',
    "CREATE TRIGGER `publications_no_delete`\nBEFORE DELETE ON `publications`\nWHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a publication is never deleted');\nEND",
    'DROP TRIGGER `entry_purges_no_delete`',
    "CREATE TRIGGER `entry_purges_no_delete`\nBEFORE DELETE ON `entry_purges`\nWHEN NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: the record of a purge is never deleted');\nEND",
    'DROP TRIGGER `assets_no_delete`',
    "CREATE TRIGGER `assets_no_delete`\nBEFORE DELETE ON `assets`\nWHEN NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: an asset is never deleted, since a revision may name it');\nEND",
  ],
  [
    'DROP INDEX `entries_slug`',
    'DROP INDEX `entries_translation`',
    'ALTER TABLE `entries` ADD `changeset_id` text',
    'CREATE UNIQUE INDEX `entries_slug` ON `entries` (`site_id`,`collection`,`locale`,`slug`) WHERE "entries"."changeset_id" IS NULL',
    'CREATE UNIQUE INDEX `entries_translation` ON `entries` (`site_id`,`collection`,`translation_group`,`locale`) WHERE "entries"."changeset_id" IS NULL',
    'ALTER TABLE `revisions` ADD `changeset_id` text',
    'DROP TRIGGER `revisions_immutable`',
    "CREATE TRIGGER `revisions_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `entry_id`, `markdown`, `verdict`, `actor_kind`, `actor_user_id`, `actor_token_id`, `actor_meta`, `changeset_id`, `created_at` ON `revisions`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`actor_user_id`)\n\tAND NEW.`actor_user_id` = 'usr_00000000000000000000000000' AND NEW.`actor_token_id` IS NULL AND NEW.`actor_meta` IS NULL\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`markdown` IS OLD.`markdown` AND NEW.`verdict` IS OLD.`verdict` AND NEW.`actor_kind` IS OLD.`actor_kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`created_at` IS OLD.`created_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: only the derived columns of a revision change');\nEND",
  ],
  [
    'CREATE TABLE `changesets` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`status` text NOT NULL,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`abandoned_at` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changesets_status" CHECK("changesets"."status" IN (\'open\', \'abandoned\')),\n\tCONSTRAINT "changesets_abandoned" CHECK(("changesets"."status" = \'abandoned\') = ("changesets"."abandoned_at" IS NOT NULL)),\n\tCONSTRAINT "changesets_actor_kind" CHECK("changesets"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "changesets_json" CHECK("changesets"."actor_meta" IS NULL OR json_valid("changesets"."actor_meta"))\n)',
    'CREATE INDEX `changesets_list` ON `changesets` (`site_id`,`status`,`created_at`,`id`)',
    'CREATE UNIQUE INDEX `changesets_id_site` ON `changesets` (`id`,`site_id`)',
  ],
  [
    'CREATE TABLE `changeset_items` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`revision_id` text,\n\t`version` integer NOT NULL,\n\t`slug` text,\n\t`slug_path` text,\n\t`parent_id` text,\n\t`unpublish` integer DEFAULT false NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`parent_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changeset_items_version" CHECK("changeset_items"."version" >= 1),\n\tCONSTRAINT "changeset_items_move" CHECK(("changeset_items"."slug" is null) = ("changeset_items"."slug_path" is null) and ("changeset_items"."parent_id" is null or "changeset_items"."slug_path" is not null))\n)',
    'CREATE UNIQUE INDEX `changeset_items_id_site` ON `changeset_items` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `changeset_items_entry` ON `changeset_items` (`site_id`,`changeset_id`,`entry_id`)',
    'CREATE UNIQUE INDEX `entries_changeset_slug` ON `entries` (`site_id`,`changeset_id`,`collection`,`locale`,`slug`) WHERE "entries"."changeset_id" IS NOT NULL',
  ],
  [
    'ALTER TABLE `changesets` ADD `generation` integer DEFAULT 0 NOT NULL',
    'CREATE TRIGGER `changeset_items_generation_insert`\nAFTER INSERT ON `changeset_items`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `changeset_items_generation_update`\nAFTER UPDATE ON `changeset_items`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND',
  ],
  [
    'ALTER TABLE `sites` ADD `activation_seq` integer DEFAULT 0 NOT NULL',
    'CREATE TRIGGER `entries_activation_seq_update`\nAFTER UPDATE ON `entries`\nWHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position` OR NEW.`translation_group` IS NOT OLD.`translation_group`)\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `redirects_activation_seq_insert`\nAFTER INSERT ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `redirects_activation_seq_delete`\nAFTER DELETE ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = OLD.`site_id`;\nEND',
    'CREATE TRIGGER `assets_activation_seq_insert`\nAFTER INSERT ON `assets`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `assets_activation_seq_update`\nAFTER UPDATE ON `assets`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\nEND',
  ],
  [
    'CREATE TABLE `changeset_reviews` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`generation` integer NOT NULL,\n\t`hash` text NOT NULL,\n\t`status` text NOT NULL,\n\t`requested_by` text NOT NULL,\n\t`decided_by` text,\n\t`decided_at` text,\n\t`decision` integer,\n\t`base_release_id` text,\n\t`base_activation_seq` integer,\n\t`note` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changeset_reviews_status" CHECK("changeset_reviews"."status" IN (\'pending\', \'approved\', \'changes_requested\', \'rejected\', \'cancelled\')),\n\tCONSTRAINT "changeset_reviews_decided" CHECK(("changeset_reviews"."status" IN (\'pending\', \'cancelled\')) = ("changeset_reviews"."decision" IS NULL) AND ("changeset_reviews"."decision" IS NULL) = ("changeset_reviews"."decided_by" IS NULL) AND ("changeset_reviews"."decided_by" IS NULL) = ("changeset_reviews"."decided_at" IS NULL)),\n\tCONSTRAINT "changeset_reviews_base" CHECK(("changeset_reviews"."status" = \'approved\') = ("changeset_reviews"."base_activation_seq" IS NOT NULL) AND "changeset_reviews"."base_release_id" IS NULL)\n)',
    'CREATE UNIQUE INDEX `changeset_reviews_pending` ON `changeset_reviews` (`site_id`,`changeset_id`) WHERE "changeset_reviews"."status" = \'pending\'',
    'CREATE UNIQUE INDEX `changeset_reviews_decision` ON `changeset_reviews` (`site_id`,`changeset_id`,`decision`)',
    'CREATE UNIQUE INDEX `changeset_reviews_id_site` ON `changeset_reviews` (`id`,`site_id`)',
    "CREATE TRIGGER `changesets_abandon_reviews`\nAFTER UPDATE OF `status` ON `changesets`\nWHEN OLD.`status` = 'open' AND NEW.`status` = 'abandoned'\nBEGIN\n\tUPDATE `changeset_reviews` SET `status` = 'cancelled', `updated_at` = NEW.`updated_at` WHERE `site_id` = NEW.`site_id` AND `changeset_id` = NEW.`id` AND `status` = 'pending';\nEND",
  ],
  [
    'ALTER TABLE `sites` ADD `release_id` text',
    "UPDATE `sites` SET `store` = 'd1' WHERE `store` = 'moving'",
    'CREATE TABLE `production_changes` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`seq` integer NOT NULL,\n\t`subject` text NOT NULL,\n\t`subject_id` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`before` text,\n\t`after` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "production_changes_subject_kind" CHECK("production_changes"."subject" IN (\'entry\', \'redirect\')),\n\tCONSTRAINT "production_changes_json" CHECK(("production_changes"."before" IS NULL OR json_valid("production_changes"."before")) AND ("production_changes"."after" IS NULL OR json_valid("production_changes"."after")) AND ("production_changes"."before" IS NOT NULL OR "production_changes"."after" IS NOT NULL))\n)',
    'CREATE INDEX `production_changes_seq` ON `production_changes` (`site_id`,`seq`)',
    'CREATE INDEX `production_changes_subject` ON `production_changes` (`site_id`,`subject`,`subject_id`,`seq`)',
    'CREATE UNIQUE INDEX `production_changes_id_site` ON `production_changes` (`id`,`site_id`)',
    'CREATE TABLE `releases` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`seq` integer NOT NULL,\n\t`previous_id` text,\n\t`kind` text NOT NULL,\n\t`changeset_id` text,\n\t`review_id` text,\n\t`generation` integer,\n\t`hash` text,\n\t`created_by` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "releases_kind" CHECK("releases"."kind" IN (\'genesis\', \'changeset\', \'rollback\')),\n\tCONSTRAINT "releases_chain" CHECK(("releases"."kind" = \'genesis\') = ("releases"."previous_id" IS NULL) AND ("releases"."kind" = \'genesis\') = ("releases"."created_by" IS NULL)),\n\tCONSTRAINT "releases_changeset" CHECK(("releases"."kind" = \'changeset\') = ("releases"."changeset_id" IS NOT NULL) AND ("releases"."changeset_id" IS NULL) = ("releases"."review_id" IS NULL) AND ("releases"."changeset_id" IS NULL) = ("releases"."generation" IS NULL) AND ("releases"."changeset_id" IS NULL) = ("releases"."hash" IS NULL))\n)',
    'CREATE INDEX `releases_seq` ON `releases` (`site_id`,`seq`)',
    'CREATE UNIQUE INDEX `releases_id_site` ON `releases` (`id`,`site_id`)',
    'DROP TRIGGER `entries_activation_seq_update`',
    'DROP TRIGGER `redirects_activation_seq_insert`',
    'DROP TRIGGER `redirects_activation_seq_delete`',
    "CREATE TRIGGER `entries_production_change`\nAFTER UPDATE ON `entries`\nWHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position` OR NEW.`translation_group` IS NOT OLD.`translation_group`)\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'entry', NEW.`id`, NEW.`id`, json_object('status', OLD.`status`, 'publishedRev', OLD.`published_rev`, 'publishedAt', OLD.`published_at`, 'publishedSortKey', OLD.`published_sort_key`, 'slug', OLD.`slug`, 'slugPath', OLD.`slug_path`, 'parentId', OLD.`parent_id`, 'position', OLD.`position`, 'translationGroup', OLD.`translation_group`), json_object('status', NEW.`status`, 'publishedRev', NEW.`published_rev`, 'publishedAt', NEW.`published_at`, 'publishedSortKey', NEW.`published_sort_key`, 'slug', NEW.`slug`, 'slugPath', NEW.`slug_path`, 'parentId', NEW.`parent_id`, 'position', NEW.`position`, 'translationGroup', NEW.`translation_group`), NEW.`updated_at`, NEW.`updated_at`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    "CREATE TRIGGER `redirects_production_change_insert`\nAFTER INSERT ON `redirects`\nWHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` = 'd1')\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, NULL, json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    "CREATE TRIGGER `redirects_production_change_update`\nAFTER UPDATE ON `redirects`\nWHEN (NEW.`collection` IS NOT OLD.`collection` OR NEW.`locale` IS NOT OLD.`locale` OR NEW.`from_slug` IS NOT OLD.`from_slug` OR NEW.`from_path` IS NOT OLD.`from_path` OR NEW.`entry_id` IS NOT OLD.`entry_id`)\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    "CREATE TRIGGER `redirects_production_change_delete`\nAFTER DELETE ON `redirects`\nWHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'd1')\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = OLD.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), OLD.`site_id`, `activation_seq`, 'redirect', OLD.`id`, OLD.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n\tFROM `sites` WHERE `id` = OLD.`site_id`;\nEND",
    "CREATE TRIGGER `production_changes_immutable`\nBEFORE UPDATE ON `production_changes`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a change of production is never changed');\nEND",
    "CREATE TRIGGER `production_changes_no_delete`\nBEFORE DELETE ON `production_changes`\nWHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`)) AND NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a change of production is never deleted');\nEND",
    "CREATE TRIGGER `production_changes_no_replace`\nBEFORE INSERT ON `production_changes`\nWHEN EXISTS (SELECT 1 FROM `production_changes` WHERE `id` = NEW.`id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a change of production with this id already exists');\nEND",
    "CREATE TRIGGER `releases_immutable`\nBEFORE UPDATE ON `releases`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`created_by`)\n\tAND NEW.`created_by` = 'usr_00000000000000000000000000'\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`seq` IS OLD.`seq` AND NEW.`previous_id` IS OLD.`previous_id` AND NEW.`kind` IS OLD.`kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`review_id` IS OLD.`review_id` AND NEW.`generation` IS OLD.`generation` AND NEW.`hash` IS OLD.`hash` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`updated_at` IS OLD.`updated_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a release is never changed');\nEND",
    "CREATE TRIGGER `releases_no_delete`\nBEFORE DELETE ON `releases`\nWHEN NOT EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'site')\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a release is never deleted');\nEND",
    "CREATE TRIGGER `releases_no_replace`\nBEFORE INSERT ON `releases`\nWHEN EXISTS (SELECT 1 FROM `releases` WHERE `id` = NEW.`id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a release with this id already exists');\nEND",
    'DROP TRIGGER `changeset_items_generation_insert`',
    'DROP TRIGGER `changeset_items_generation_update`',
    'DROP TRIGGER `changesets_abandon_reviews`',
    'CREATE TABLE `__kept_changeset_items` AS SELECT * FROM `changeset_items`',
    'DELETE FROM `changeset_items`',
    'CREATE TABLE `__kept_changeset_reviews` AS SELECT * FROM `changeset_reviews`',
    'DROP TABLE `changeset_reviews`',
    'CREATE TABLE `__new_changesets` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`status` text NOT NULL,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`abandoned_at` text,\n\t`generation` integer DEFAULT 0 NOT NULL,\n\t`activated_at` text,\n\t`release_id` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changesets_status" CHECK("status" IN (\'open\', \'abandoned\', \'activated\')),\n\tCONSTRAINT "changesets_abandoned" CHECK(("status" = \'abandoned\') = ("abandoned_at" IS NOT NULL)),\n\tCONSTRAINT "changesets_activated" CHECK(("status" = \'activated\') = ("activated_at" IS NOT NULL) AND ("activated_at" IS NULL) = ("release_id" IS NULL)),\n\tCONSTRAINT "changesets_actor_kind" CHECK("actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "changesets_json" CHECK("actor_meta" IS NULL OR json_valid("actor_meta"))\n)',
    'INSERT INTO `__new_changesets`("id", "site_id", "title", "status", "actor_kind", "actor_user_id", "actor_token_id", "actor_meta", "abandoned_at", "generation", "activated_at", "release_id", "created_at", "updated_at") SELECT "id", "site_id", "title", "status", "actor_kind", "actor_user_id", "actor_token_id", "actor_meta", "abandoned_at", "generation", NULL, NULL, "created_at", "updated_at" FROM `changesets`',
    'DROP TABLE `changesets`',
    'ALTER TABLE `__new_changesets` RENAME TO `changesets`',
    'CREATE INDEX `changesets_list` ON `changesets` (`site_id`,`status`,`created_at`,`id`)',
    'CREATE UNIQUE INDEX `changesets_id_site` ON `changesets` (`id`,`site_id`)',
    'CREATE TABLE `changeset_reviews` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`generation` integer NOT NULL,\n\t`hash` text NOT NULL,\n\t`status` text NOT NULL,\n\t`requested_by` text NOT NULL,\n\t`decided_by` text,\n\t`decided_at` text,\n\t`decision` integer,\n\t`base_release_id` text,\n\t`base_activation_seq` integer,\n\t`note` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changeset_reviews_status" CHECK("changeset_reviews"."status" IN (\'pending\', \'approved\', \'changes_requested\', \'rejected\', \'cancelled\')),\n\tCONSTRAINT "changeset_reviews_decided" CHECK(("changeset_reviews"."status" IN (\'pending\', \'cancelled\')) = ("changeset_reviews"."decision" IS NULL) AND ("changeset_reviews"."decision" IS NULL) = ("changeset_reviews"."decided_by" IS NULL) AND ("changeset_reviews"."decided_by" IS NULL) = ("changeset_reviews"."decided_at" IS NULL)),\n\tCONSTRAINT "changeset_reviews_base" CHECK(("changeset_reviews"."status" = \'approved\') = ("changeset_reviews"."base_activation_seq" IS NOT NULL) AND ("changeset_reviews"."base_release_id" IS NULL OR "changeset_reviews"."status" = \'approved\'))\n)',
    'INSERT INTO `changeset_reviews`("id", "site_id", "changeset_id", "generation", "hash", "status", "requested_by", "decided_by", "decided_at", "decision", "base_release_id", "base_activation_seq", "note", "created_at", "updated_at") SELECT "id", "site_id", "changeset_id", "generation", "hash", "status", "requested_by", "decided_by", "decided_at", "decision", "base_release_id", "base_activation_seq", "note", "created_at", "updated_at" FROM `__kept_changeset_reviews`',
    'DROP TABLE `__kept_changeset_reviews`',
    'CREATE UNIQUE INDEX `changeset_reviews_pending` ON `changeset_reviews` (`site_id`,`changeset_id`) WHERE "changeset_reviews"."status" = \'pending\'',
    'CREATE UNIQUE INDEX `changeset_reviews_decision` ON `changeset_reviews` (`site_id`,`changeset_id`,`decision`)',
    'CREATE UNIQUE INDEX `changeset_reviews_id_site` ON `changeset_reviews` (`id`,`site_id`)',
    "CREATE TRIGGER `changesets_abandon_reviews`\nAFTER UPDATE OF `status` ON `changesets`\nWHEN OLD.`status` = 'open' AND NEW.`status` = 'abandoned'\nBEGIN\n\tUPDATE `changeset_reviews` SET `status` = 'cancelled', `updated_at` = NEW.`updated_at` WHERE `site_id` = NEW.`site_id` AND `changeset_id` = NEW.`id` AND `status` = 'pending';\nEND",
    'INSERT INTO `changeset_items`("id", "site_id", "changeset_id", "entry_id", "revision_id", "version", "slug", "slug_path", "parent_id", "unpublish", "created_at", "updated_at") SELECT "id", "site_id", "changeset_id", "entry_id", "revision_id", "version", "slug", "slug_path", "parent_id", "unpublish", "created_at", "updated_at" FROM `__kept_changeset_items`',
    'DROP TABLE `__kept_changeset_items`',
    'CREATE TRIGGER `changeset_items_generation_insert`\nAFTER INSERT ON `changeset_items`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `changeset_items_generation_update`\nAFTER UPDATE ON `changeset_items`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND',
  ],
  [
    'CREATE TABLE `activation_receipts` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`key` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`release_id` text NOT NULL,\n\t`replaced_drafts` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "activation_receipts_json" CHECK(json_valid("activation_receipts"."replaced_drafts"))\n)',
    'CREATE UNIQUE INDEX `activation_receipts_id_site` ON `activation_receipts` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `activation_receipts_key` ON `activation_receipts` (`site_id`,`key`)',
  ],
  [
    'CREATE TABLE `activation_jobs` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`key` text NOT NULL,\n\t`run_at` text NOT NULL,\n\t`state` text NOT NULL,\n\t`write` text NOT NULL,\n\t`failure` text,\n\t`release_id` text,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "activation_jobs_state" CHECK("activation_jobs"."state" IN (\'scheduled\', \'done\', \'failed\', \'cancelled\')),\n\tCONSTRAINT "activation_jobs_done" CHECK(("activation_jobs"."state" = \'done\') = ("activation_jobs"."release_id" IS NOT NULL)),\n\tCONSTRAINT "activation_jobs_failed" CHECK(("activation_jobs"."state" = \'failed\') = ("activation_jobs"."failure" IS NOT NULL)),\n\tCONSTRAINT "activation_jobs_actor_kind" CHECK("activation_jobs"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "activation_jobs_json" CHECK(json_valid("activation_jobs"."write") AND ("activation_jobs"."actor_meta" IS NULL OR json_valid("activation_jobs"."actor_meta")))\n)',
    'CREATE UNIQUE INDEX `activation_jobs_scheduled` ON `activation_jobs` (`site_id`,`changeset_id`) WHERE "activation_jobs"."state" = \'scheduled\'',
    'CREATE INDEX `activation_jobs_due` ON `activation_jobs` (`site_id`,`state`,`run_at`)',
    'CREATE UNIQUE INDEX `activation_jobs_id_site` ON `activation_jobs` (`id`,`site_id`)',
  ],
  [
    'ALTER TABLE `releases` ADD `base_seq` integer',
    'ALTER TABLE `releases` ADD `target_id` text',
    'ALTER TABLE `releases` ADD `key` text',
    'CREATE UNIQUE INDEX `releases_key` ON `releases` (`site_id`,`key`)',
    'DROP TRIGGER `releases_immutable`',
    "CREATE TRIGGER `releases_immutable`\nBEFORE UPDATE ON `releases`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`created_by`)\n\tAND NEW.`created_by` = 'usr_00000000000000000000000000'\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`seq` IS OLD.`seq` AND NEW.`previous_id` IS OLD.`previous_id` AND NEW.`kind` IS OLD.`kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`review_id` IS OLD.`review_id` AND NEW.`generation` IS OLD.`generation` AND NEW.`hash` IS OLD.`hash` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`updated_at` IS OLD.`updated_at` AND NEW.`base_seq` IS OLD.`base_seq` AND NEW.`target_id` IS OLD.`target_id` AND NEW.`key` IS OLD.`key`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a release is never changed');\nEND",
  ],
  [
    "CREATE TRIGGER `entries_trash_generation`\nAFTER UPDATE OF `deleted_at` ON `entries`\nWHEN OLD.`deleted_at` IS NOT NEW.`deleted_at`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `site_id` = NEW.`site_id` AND `status` = 'open' AND `id` IN (SELECT `changeset_id` FROM `changeset_items` WHERE `site_id` = NEW.`site_id` AND `entry_id` = NEW.`id`);\nEND",
  ],
  [
    'ALTER TABLE `entries` ADD `published_translation_group` text',
    'CREATE INDEX `entries_published_translation` ON `entries` (`site_id`,`collection`,`published_translation_group`,`locale`) WHERE "entries"."status" = \'published\'',
    'ALTER TABLE `revisions` ADD `translation_group` text',
    'UPDATE `revisions` SET `translation_group` = (SELECT `translation_group` FROM `entries` WHERE `entries`.`id` = `revisions`.`entry_id` AND `entries`.`site_id` = `revisions`.`site_id`)',
    'UPDATE `entries` SET `published_translation_group` = `translation_group` WHERE `published_rev` IS NOT NULL',
    'DROP TRIGGER `entries_production_change`',
    "CREATE TRIGGER `entries_production_change`\nAFTER UPDATE ON `entries`\nWHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position`)\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'entry', NEW.`id`, NEW.`id`, json_object('status', OLD.`status`, 'publishedRev', OLD.`published_rev`, 'publishedAt', OLD.`published_at`, 'publishedSortKey', OLD.`published_sort_key`, 'slug', OLD.`slug`, 'slugPath', OLD.`slug_path`, 'parentId', OLD.`parent_id`, 'position', OLD.`position`), json_object('status', NEW.`status`, 'publishedRev', NEW.`published_rev`, 'publishedAt', NEW.`published_at`, 'publishedSortKey', NEW.`published_sort_key`, 'slug', NEW.`slug`, 'slugPath', NEW.`slug_path`, 'parentId', NEW.`parent_id`, 'position', NEW.`position`), NEW.`updated_at`, NEW.`updated_at`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    'CREATE TRIGGER `entries_published_translation`\nAFTER UPDATE OF `published_rev` ON `entries`\nBEGIN\n\tUPDATE `entries` SET `published_translation_group` = (SELECT `translation_group` FROM `revisions` WHERE `id` = NEW.`published_rev` AND `site_id` = NEW.`site_id`) WHERE `id` = NEW.`id` AND `site_id` = NEW.`site_id`;\nEND',
  ],
  [
    'CREATE TRIGGER `changeset_items_generation_delete`\nAFTER DELETE ON `changeset_items`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = OLD.`changeset_id` AND `site_id` = OLD.`site_id`;\nEND',
  ],
  [
    'DROP TRIGGER `revisions_no_delete`',
    "CREATE TRIGGER `revisions_no_delete`\nBEFORE DELETE ON `revisions`\nWHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`))\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision is never deleted');\nEND",
    'DROP TRIGGER `revision_tags_no_delete`',
    "CREATE TRIGGER `revision_tags_no_delete`\nBEFORE DELETE ON `revision_tags`\nWHEN (NOT EXISTS (\n\tSELECT 1 FROM `entry_purges` AS `p` JOIN `revisions` AS `r` ON `r`.`entry_id` = `p`.`entry_id` AND `r`.`site_id` = `p`.`site_id`\n\tWHERE `r`.`id` = OLD.`revision_id` AND `r`.`site_id` = OLD.`site_id`\n))\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a revision tag is never deleted');\nEND",
    'DROP TRIGGER `publications_no_delete`',
    "CREATE TRIGGER `publications_no_delete`\nBEFORE DELETE ON `publications`\nWHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`))\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a publication is never deleted');\nEND",
    'DROP TRIGGER `entry_purges_no_delete`',
    "CREATE TRIGGER `entry_purges_no_delete`\nBEFORE DELETE ON `entry_purges`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: the record of a purge is never deleted');\nEND",
    'DROP TRIGGER `assets_no_delete`',
    "CREATE TRIGGER `assets_no_delete`\nBEFORE DELETE ON `assets`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: an asset is never deleted, since a revision may name it');\nEND",
    'DROP TRIGGER `redirects_production_change_insert`',
    "CREATE TRIGGER `redirects_production_change_insert`\nAFTER INSERT ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, NULL, json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    'DROP TRIGGER `redirects_production_change_delete`',
    "CREATE TRIGGER `redirects_production_change_delete`\nAFTER DELETE ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = OLD.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), OLD.`site_id`, `activation_seq`, 'redirect', OLD.`id`, OLD.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n\tFROM `sites` WHERE `id` = OLD.`site_id`;\nEND",
    'DROP TRIGGER `production_changes_no_delete`',
    "CREATE TRIGGER `production_changes_no_delete`\nBEFORE DELETE ON `production_changes`\nWHEN (NOT EXISTS (SELECT 1 FROM `entry_purges` WHERE `site_id` = OLD.`site_id` AND `entry_id` = OLD.`entry_id`))\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a change of production is never deleted');\nEND",
    'DROP TRIGGER `releases_no_delete`',
    "CREATE TRIGGER `releases_no_delete`\nBEFORE DELETE ON `releases`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a release is never deleted');\nEND",
    'ALTER TABLE `sites` DROP COLUMN `store`',
  ],
  [
    'ALTER TABLE `revisions` ADD `schema_version` text',
    'ALTER TABLE `revisions` ADD `field_hashes` text',
    'CREATE INDEX `revisions_unsectioned` ON `revisions` (`site_id`,`id`) WHERE "revisions"."schema_version" IS NULL',
    'CREATE TABLE `revision_sections` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`revision_id` text NOT NULL,\n\t`position` integer NOT NULL,\n\t`section_id` text NOT NULL,\n\t`heading` text,\n\t`level` integer NOT NULL,\n\t`hash` text NOT NULL,\n\t`md_start` integer NOT NULL,\n\t`md_end` integer NOT NULL,\n\t`node_start` integer NOT NULL,\n\t`node_end` integer NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE UNIQUE INDEX `revision_sections_id_site` ON `revision_sections` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `revision_sections_position` ON `revision_sections` (`revision_id`,`position`)',
    'CREATE UNIQUE INDEX `revision_sections_section` ON `revision_sections` (`revision_id`,`section_id`)',
    'ALTER TABLE `changeset_items` ADD `base_revision_id` text',
    "UPDATE `changeset_items` SET `base_revision_id` = (SELECT `published_rev` FROM `entries` WHERE `entries`.`id` = `changeset_items`.`entry_id` AND `entries`.`site_id` = `changeset_items`.`site_id`) WHERE EXISTS (SELECT 1 FROM `changesets` WHERE `changesets`.`id` = `changeset_items`.`changeset_id` AND `changesets`.`site_id` = `changeset_items`.`site_id` AND `changesets`.`status` = 'open')",
  ],
  [
    'CREATE TABLE `operations` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`key` text NOT NULL,\n\t`name` text NOT NULL,\n\t`args_hash` text NOT NULL,\n\t`state` text NOT NULL,\n\t`outcome` text,\n\t`result` text,\n\t`actor_kind` text NOT NULL,\n\t`actor_user_id` text NOT NULL,\n\t`actor_token_id` text,\n\t`actor_meta` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "operations_state" CHECK("operations"."state" IN (\'running\', \'succeeded\', \'refused\', \'failed\')),\n\tCONSTRAINT "operations_settled" CHECK(("operations"."state" = \'running\') = ("operations"."result" IS NULL) AND ("operations"."result" IS NULL) = ("operations"."outcome" IS NULL)),\n\tCONSTRAINT "operations_actor_kind" CHECK("operations"."actor_kind" IN (\'token\', \'user\', \'oauth_client\')),\n\tCONSTRAINT "operations_json" CHECK(("operations"."result" IS NULL OR json_valid("operations"."result")) AND ("operations"."actor_meta" IS NULL OR json_valid("operations"."actor_meta")))\n)',
    'CREATE INDEX `operations_created` ON `operations` (`site_id`,`created_at`)',
    'CREATE UNIQUE INDEX `operations_id_site` ON `operations` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `operations_key` ON `operations` (`site_id`,`key`)',
    'DROP TABLE `activation_receipts`',
    'ALTER TABLE `sites` ADD `operation_id` text',
    'ALTER TABLE `publications` ADD `operation_id` text',
    'DROP TRIGGER `publications_immutable`',
    "CREATE TRIGGER `publications_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `entry_id`, `action`, `revision_id`, `verdict`, `acknowledged`, `actor_kind`, `actor_user_id`, `actor_token_id`, `actor_meta`, `created_at`, `operation_id` ON `publications`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`actor_user_id`)\n\tAND NEW.`actor_user_id` = 'usr_00000000000000000000000000' AND NEW.`actor_token_id` IS NULL AND NEW.`actor_meta` IS NULL\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`action` IS OLD.`action` AND NEW.`revision_id` IS OLD.`revision_id` AND NEW.`verdict` IS OLD.`verdict` AND NEW.`acknowledged` IS OLD.`acknowledged` AND NEW.`actor_kind` IS OLD.`actor_kind` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`operation_id` IS OLD.`operation_id`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a publication never changes');\nEND",
    'ALTER TABLE `production_changes` ADD `operation_id` text',
    'DROP TRIGGER `entries_production_change`',
    "CREATE TRIGGER `entries_production_change`\nAFTER UPDATE ON `entries`\nWHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position`)\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`, `operation_id`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'entry', NEW.`id`, NEW.`id`, json_object('status', OLD.`status`, 'publishedRev', OLD.`published_rev`, 'publishedAt', OLD.`published_at`, 'publishedSortKey', OLD.`published_sort_key`, 'slug', OLD.`slug`, 'slugPath', OLD.`slug_path`, 'parentId', OLD.`parent_id`, 'position', OLD.`position`), json_object('status', NEW.`status`, 'publishedRev', NEW.`published_rev`, 'publishedAt', NEW.`published_at`, 'publishedSortKey', NEW.`published_sort_key`, 'slug', NEW.`slug`, 'slugPath', NEW.`slug_path`, 'parentId', NEW.`parent_id`, 'position', NEW.`position`), NEW.`updated_at`, NEW.`updated_at`, `operation_id`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    'DROP TRIGGER `redirects_production_change_insert`',
    "CREATE TRIGGER `redirects_production_change_insert`\nAFTER INSERT ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`, `operation_id`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, NULL, json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`, `operation_id`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    'DROP TRIGGER `redirects_production_change_update`',
    "CREATE TRIGGER `redirects_production_change_update`\nAFTER UPDATE ON `redirects`\nWHEN (NEW.`collection` IS NOT OLD.`collection` OR NEW.`locale` IS NOT OLD.`locale` OR NEW.`from_slug` IS NOT OLD.`from_slug` OR NEW.`from_path` IS NOT OLD.`from_path` OR NEW.`entry_id` IS NOT OLD.`entry_id`)\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`, `operation_id`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'redirect', NEW.`id`, NEW.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), json_object('collection', NEW.`collection`, 'locale', NEW.`locale`, 'fromSlug', NEW.`from_slug`, 'fromPath', NEW.`from_path`, 'entryId', NEW.`entry_id`), NEW.`updated_at`, NEW.`updated_at`, `operation_id`\n\tFROM `sites` WHERE `id` = NEW.`site_id`;\nEND",
    'DROP TRIGGER `redirects_production_change_delete`',
    "CREATE TRIGGER `redirects_production_change_delete`\nAFTER DELETE ON `redirects`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = OLD.`site_id`;\n\tINSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`, `operation_id`)\n\tSELECT 'pch_' || upper(hex(randomblob(13))), OLD.`site_id`, `activation_seq`, 'redirect', OLD.`id`, OLD.`entry_id`, json_object('collection', OLD.`collection`, 'locale', OLD.`locale`, 'fromSlug', OLD.`from_slug`, 'fromPath', OLD.`from_path`, 'entryId', OLD.`entry_id`), NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), `operation_id`\n\tFROM `sites` WHERE `id` = OLD.`site_id`;\nEND",
    'DROP TRIGGER `releases_immutable`',
    'DROP INDEX `releases_key`',
    'ALTER TABLE `releases` DROP COLUMN `key`',
    'ALTER TABLE `releases` ADD `operation_id` text',
    "CREATE TRIGGER `releases_immutable`\nBEFORE UPDATE ON `releases`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`created_by`)\n\tAND NEW.`created_by` = 'usr_00000000000000000000000000'\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`seq` IS OLD.`seq` AND NEW.`previous_id` IS OLD.`previous_id` AND NEW.`kind` IS OLD.`kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`review_id` IS OLD.`review_id` AND NEW.`generation` IS OLD.`generation` AND NEW.`hash` IS OLD.`hash` AND NEW.`created_at` IS OLD.`created_at` AND NEW.`updated_at` IS OLD.`updated_at` AND NEW.`base_seq` IS OLD.`base_seq` AND NEW.`target_id` IS OLD.`target_id` AND NEW.`operation_id` IS OLD.`operation_id`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a release is never changed');\nEND",
    'ALTER TABLE `activation_jobs` DROP COLUMN `key`',
    'ALTER TABLE `activation_jobs` ADD `operation_id` text',
  ],
  [
    'ALTER TABLE `operations` ADD `run` text',
    'ALTER TABLE `operations` ADD `parent_operation_id` text',
    'ALTER TABLE `operations` ADD `on_behalf_of` text',
    'ALTER TABLE `operations` ADD `agent_id` text',
    'CREATE INDEX `operations_run` ON `operations` (`site_id`,`run`,`id`)',
  ],
  [
    'CREATE TABLE `indexed_fields` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`collection` text NOT NULL,\n\t`field` text NOT NULL,\n\t`filled_to` text,\n\t`ready_at` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE UNIQUE INDEX `indexed_fields_id_site` ON `indexed_fields` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `indexed_fields_field` ON `indexed_fields` (`site_id`,`collection`,`field`)',
    'CREATE TABLE `field_index` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`collection` text NOT NULL,\n\t`locale` text NOT NULL,\n\t`entry_id` text NOT NULL,\n\t`field` text NOT NULL,\n\t`value_text` text,\n\t`value_number` real,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE INDEX `field_index_text` ON `field_index` (`site_id`,`collection`,`field`,`value_text`,`entry_id`)',
    'CREATE INDEX `field_index_number` ON `field_index` (`site_id`,`collection`,`field`,`value_number`,`entry_id`)',
    'CREATE INDEX `field_index_entry` ON `field_index` (`site_id`,`entry_id`,`field`)',
    'CREATE UNIQUE INDEX `field_index_id_site` ON `field_index` (`id`,`site_id`)',
    "CREATE VIEW `field_values` AS\nSELECT `e`.`site_id`, `e`.`collection`, `e`.`locale`, `e`.`id` AS `entry_id`, `f`.`field`,\n\tCASE WHEN `v`.`type` = 'text' THEN `v`.`value` END AS `value_text`,\n\tCASE WHEN `v`.`type` <> 'text' THEN `v`.`value` END AS `value_number`\nFROM `entries` AS `e`\nJOIN `indexed_fields` AS `f` ON `f`.`site_id` = `e`.`site_id` AND `f`.`collection` = `e`.`collection`\nJOIN `revisions` AS `r` ON `r`.`site_id` = `e`.`site_id` AND `r`.`id` = `e`.`published_rev`\nJOIN json_each(`r`.`frontmatter`) AS `j` ON `j`.`key` = `f`.`field`\nJOIN json_each(CASE WHEN `j`.`type` = 'array' THEN `j`.`value` ELSE json_array(`j`.`value`) END) AS `v`\nWHERE `v`.`type` IN ('text', 'integer', 'real')",
    "CREATE TRIGGER `field_index_publish`\nAFTER UPDATE OF `published_rev` ON `entries`\nBEGIN\n\tDELETE FROM `field_index` WHERE `site_id` = NEW.`site_id` AND `entry_id` = NEW.`id`;\n\tINSERT INTO `field_index` (`id`, `site_id`, `collection`, `locale`, `entry_id`, `field`, `value_text`, `value_number`, `created_at`, `updated_at`)\n\tSELECT 'fvl_' || upper(hex(randomblob(13))), `site_id`, `collection`, `locale`, `entry_id`, `field`, `value_text`, `value_number`, NEW.`updated_at`, NEW.`updated_at`\n\tFROM `field_values` WHERE `site_id` = NEW.`site_id` AND `entry_id` = NEW.`id`;\nEND",
  ],
  [
    'ALTER TABLE `changeset_items` ADD `base_slug_path` text',
    'ALTER TABLE `changeset_reviews` ADD `items` text',
    'DROP TRIGGER `changeset_items_generation_update`',
    "UPDATE `changeset_items` SET `base_slug_path` = (SELECT `slug_path` FROM `entries` WHERE `entries`.`id` = `changeset_items`.`entry_id` AND `entries`.`site_id` = `changeset_items`.`site_id`) WHERE EXISTS (SELECT 1 FROM `changesets` WHERE `changesets`.`id` = `changeset_items`.`changeset_id` AND `changesets`.`site_id` = `changeset_items`.`site_id` AND `changesets`.`status` = 'open')",
    'CREATE TRIGGER `changeset_items_generation_update`\nAFTER UPDATE ON `changeset_items`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND',
    "UPDATE `changeset_reviews` SET `items` = (SELECT json_group_array(json_object('entry', `i`.`entry_id`, 'revision', `i`.`revision_id`, 'slugPath', `i`.`slug_path`, 'unpublish', json(CASE WHEN `i`.`unpublish` THEN 'true' ELSE 'false' END))) FROM `changeset_items` AS `i` JOIN `entries` AS `e` ON `e`.`id` = `i`.`entry_id` AND `e`.`site_id` = `i`.`site_id` AND `e`.`deleted_at` IS NULL WHERE `i`.`changeset_id` = `changeset_reviews`.`changeset_id` AND `i`.`site_id` = `changeset_reviews`.`site_id`) WHERE `status` IN ('pending', 'approved') AND EXISTS (SELECT 1 FROM `changesets` WHERE `changesets`.`id` = `changeset_reviews`.`changeset_id` AND `changesets`.`site_id` = `changeset_reviews`.`site_id` AND `changesets`.`status` = 'open' AND `changesets`.`generation` = `changeset_reviews`.`generation`)",
  ],
  [
    'ALTER TABLE `entries` ADD `page_key` text',
    'UPDATE `entries` SET `page_key` = `id`',
    'CREATE INDEX `entries_page_key` ON `entries` (`site_id`,`page_key`,`locale`,`collection`)',
    'CREATE TABLE `page_relations` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`page_key` text NOT NULL,\n\t`other` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "page_relations_kind" CHECK("page_relations"."kind" IN (\'splitFrom\', \'mergedInto\'))\n)',
    'CREATE INDEX `page_relations_other` ON `page_relations` (`site_id`,`other`)',
    'CREATE UNIQUE INDEX `page_relations_id_site` ON `page_relations` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `page_relations_pair` ON `page_relations` (`site_id`,`page_key`,`kind`,`other`)',
    'CREATE TABLE `content_version_jobs` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`operation_id` text,\n\t`source` text,\n\t`target` text NOT NULL,\n\t`mode` text NOT NULL,\n\t`phase` text NOT NULL,\n\t`cursor` text,\n\t`copied` integer DEFAULT 0 NOT NULL,\n\t`total` integer,\n\t`failure` text,\n\t`state` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "content_version_jobs_mode" CHECK("content_version_jobs"."mode" IN (\'empty\', \'published\', \'drafts\')),\n\tCONSTRAINT "content_version_jobs_phase" CHECK("content_version_jobs"."phase" IN (\'ids\', \'entries\', \'redirects\', \'links\', \'finish\')),\n\tCONSTRAINT "content_version_jobs_state" CHECK("content_version_jobs"."state" IN (\'running\', \'done\', \'failed\')),\n\tCONSTRAINT "content_version_jobs_failed" CHECK(("content_version_jobs"."state" = \'failed\') = ("content_version_jobs"."failure" IS NOT NULL)),\n\tCONSTRAINT "content_version_jobs_copied" CHECK("content_version_jobs"."copied" >= 0)\n)',
    'CREATE UNIQUE INDEX `content_version_jobs_running` ON `content_version_jobs` (`site_id`,`target`) WHERE "content_version_jobs"."state" = \'running\'',
    'CREATE INDEX `content_version_jobs_due` ON `content_version_jobs` (`site_id`,`state`,`updated_at`)',
    'CREATE UNIQUE INDEX `content_version_jobs_id_site` ON `content_version_jobs` (`id`,`site_id`)',
    'ALTER TABLE `changeset_items` ADD `port_base_revision_id` text',
    'ALTER TABLE `changeset_items` ADD `port_revision_id` text',
    "CREATE TRIGGER `entries_archived_insert`\nBEFORE INSERT ON `entries`\nWHEN json_extract((SELECT `definition` FROM `sites` WHERE `id` = NEW.`site_id`), '$.contentVersions.\"' || CASE WHEN instr(NEW.`collection`, '@') > 0 THEN substr(NEW.`collection`, 1, instr(NEW.`collection`, '@') - 1) ELSE NEW.`collection` END || '\".versions.\"' || NEW.`collection` || '\".maintenance') = 'archived'\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: archived');\nEND",
    "CREATE TRIGGER `entries_archived_update`\nBEFORE UPDATE ON `entries`\nWHEN json_extract((SELECT `definition` FROM `sites` WHERE `id` = NEW.`site_id`), '$.contentVersions.\"' || CASE WHEN instr(NEW.`collection`, '@') > 0 THEN substr(NEW.`collection`, 1, instr(NEW.`collection`, '@') - 1) ELSE NEW.`collection` END || '\".versions.\"' || NEW.`collection` || '\".maintenance') = 'archived'\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: archived');\nEND",
    "CREATE TRIGGER `changeset_items_archived_insert`\nBEFORE INSERT ON `changeset_items`\nWHEN EXISTS (SELECT 1 FROM `entries` AS `e` JOIN `sites` AS `s` ON `s`.`id` = `e`.`site_id` WHERE `e`.`id` = NEW.`entry_id` AND `e`.`site_id` = NEW.`site_id` AND json_extract(`s`.`definition`, '$.contentVersions.\"' || CASE WHEN instr(`e`.`collection`, '@') > 0 THEN substr(`e`.`collection`, 1, instr(`e`.`collection`, '@') - 1) ELSE `e`.`collection` END || '\".versions.\"' || `e`.`collection` || '\".maintenance') = 'archived')\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: archived');\nEND",
  ],
  [
    'CREATE TABLE `changeset_versions` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`path` text NOT NULL,\n\t`value` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changeset_versions_json" CHECK(json_valid("changeset_versions"."path") AND ("changeset_versions"."value" IS NULL OR json_valid("changeset_versions"."value")))\n)',
    'CREATE UNIQUE INDEX `changeset_versions_id_site` ON `changeset_versions` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `changeset_versions_path` ON `changeset_versions` (`site_id`,`changeset_id`,`path`)',
    'CREATE TABLE `definition_changes` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`seq` integer NOT NULL,\n\t`path` text NOT NULL,\n\t`before` text,\n\t`after` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "definition_changes_json" CHECK(json_valid("definition_changes"."path") AND ("definition_changes"."before" IS NULL OR json_valid("definition_changes"."before")) AND ("definition_changes"."after" IS NULL OR json_valid("definition_changes"."after")))\n)',
    'CREATE UNIQUE INDEX `definition_changes_id_site` ON `definition_changes` (`id`,`site_id`)',
    'CREATE INDEX `definition_changes_seq` ON `definition_changes` (`site_id`,`seq`)',
    'CREATE INDEX `definition_changes_path` ON `definition_changes` (`site_id`,`path`,`seq`)',
    'CREATE TRIGGER `changeset_versions_generation_insert`\nAFTER INSERT ON `changeset_versions`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;\nEND',
    GENERATION_ON_UPDATE,
    'CREATE TRIGGER `changeset_versions_generation_delete`\nAFTER DELETE ON `changeset_versions`\nBEGIN\n\tUPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = OLD.`changeset_id` AND `site_id` = OLD.`site_id`;\nEND',
    "CREATE TRIGGER `definition_changes_immutable`\nBEFORE UPDATE ON `definition_changes`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a change of the definition is never changed');\nEND",
    "CREATE TRIGGER `definition_changes_no_delete`\nBEFORE DELETE ON `definition_changes`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a change of the definition is never deleted');\nEND",
  ],
  [
    'CREATE TABLE `revision_assets` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`revision_id` text NOT NULL,\n\t`asset_id` text NOT NULL,\n\t`source` text NOT NULL,\n\t`json_path` text NOT NULL,\n\t`node` integer,\n\t`kind` text NOT NULL,\n\t`alt` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "revision_assets_source" CHECK("revision_assets"."source" IN (\'frontmatter\', \'body\')),\n\tCONSTRAINT "revision_assets_kind" CHECK("revision_assets"."kind" IN (\'image\', \'link\', \'field\')),\n\tCONSTRAINT "revision_assets_node" CHECK(("revision_assets"."source" = \'body\') = ("revision_assets"."node" IS NOT NULL))\n)',
    'CREATE INDEX `revision_assets_asset` ON `revision_assets` (`site_id`,`asset_id`,`revision_id`)',
    'CREATE INDEX `revision_assets_revision` ON `revision_assets` (`site_id`,`revision_id`)',
    'CREATE UNIQUE INDEX `revision_assets_id_site` ON `revision_assets` (`id`,`site_id`)',
    REVISION_ASSET_USES,
    `CREATE TRIGGER \`revision_assets_insert\`\nAFTER INSERT ON \`revisions\`\nBEGIN\n\t${REVISION_ASSETS_OF('NEW')}\n\tWHERE u.\`site_id\` = NEW.\`site_id\` AND u.\`revision_id\` = NEW.\`id\`;\nEND`,
    `CREATE TRIGGER \`revision_assets_update\`\nAFTER UPDATE OF \`document\`, \`frontmatter\` ON \`revisions\`\nBEGIN\n\tDELETE FROM \`revision_assets\` WHERE \`site_id\` = NEW.\`site_id\` AND \`revision_id\` = NEW.\`id\`;\n\t${REVISION_ASSETS_OF('NEW')}\n\tWHERE u.\`site_id\` = NEW.\`site_id\` AND u.\`revision_id\` = NEW.\`id\`;\nEND`,
    `${REVISION_ASSETS_OF('x')}\n\tJOIN \`revisions\` AS x ON x.\`id\` = u.\`revision_id\` AND x.\`site_id\` = u.\`site_id\`\n\tWHERE (u.\`site_id\`, u.\`revision_id\`) IN (SELECT \`site_id\`, \`head_rev\` FROM \`entries\` UNION SELECT \`site_id\`, \`published_rev\` FROM \`entries\` WHERE \`published_rev\` IS NOT NULL UNION SELECT \`site_id\`, \`revision_id\` FROM \`changeset_items\` WHERE \`revision_id\` IS NOT NULL)`,
  ],
  [
    'CREATE TABLE `asset_alts` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`asset_id` text NOT NULL,\n\t`locale` text NOT NULL,\n\t`alt` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`asset_id`,`site_id`) REFERENCES `assets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "asset_alts_alt" CHECK(length("asset_alts"."alt") BETWEEN 1 AND 500)\n)',
    'CREATE UNIQUE INDEX `asset_alts_id_site` ON `asset_alts` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `asset_alts_locale` ON `asset_alts` (`site_id`,`asset_id`,`locale`)',
    'CREATE TRIGGER `asset_alts_content_version_insert`\nAFTER INSERT ON `asset_alts`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `asset_alts_content_version_update`\nAFTER UPDATE ON `asset_alts`\nBEGIN\n\tUPDATE `sites` SET `content_version` = `content_version` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `asset_alts_activation_seq_insert`\nAFTER INSERT ON `asset_alts`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\nEND',
    'CREATE TRIGGER `asset_alts_activation_seq_update`\nAFTER UPDATE ON `asset_alts`\nBEGIN\n\tUPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;\nEND',
  ],
  [
    'ALTER TABLE `uploads` ADD `token_hash` text',
    'ALTER TABLE `uploads` ADD `sha256` text',
    "ALTER TABLE `uploads` ADD `etags` text DEFAULT '{}' NOT NULL",
  ],
  [
    'ALTER TABLE `revisions` ADD `source_locale` text',
    'ALTER TABLE `revisions` ADD `source_revision_id` text',
    `UPDATE \`revisions\` SET \`source_locale\` = ${DEFAULT_LOCALE}, \`source_revision_id\` = (${SOURCE_AT_REVISION})\nWHERE EXISTS (SELECT 1 FROM \`entries\` AS \`t\` WHERE ${TRANSLATION_OF_REVISION})`,
    'DROP TRIGGER `revisions_immutable`',
    "CREATE TRIGGER `revisions_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `entry_id`, `markdown`, `verdict`, `actor_kind`, `actor_user_id`, `actor_token_id`, `actor_meta`, `changeset_id`, `source_locale`, `source_revision_id`, `created_at` ON `revisions`\nWHEN NOT (\n\tEXISTS (SELECT 1 FROM `anonymizations` WHERE `site_id` = OLD.`site_id` AND `user_id` = OLD.`actor_user_id`)\n\tAND NEW.`actor_user_id` = 'usr_00000000000000000000000000' AND NEW.`actor_token_id` IS NULL AND NEW.`actor_meta` IS NULL\n\tAND NEW.`id` IS OLD.`id` AND NEW.`site_id` IS OLD.`site_id` AND NEW.`entry_id` IS OLD.`entry_id` AND NEW.`markdown` IS OLD.`markdown` AND NEW.`verdict` IS OLD.`verdict` AND NEW.`actor_kind` IS OLD.`actor_kind` AND NEW.`changeset_id` IS OLD.`changeset_id` AND NEW.`source_locale` IS OLD.`source_locale` AND NEW.`source_revision_id` IS OLD.`source_revision_id` AND NEW.`created_at` IS OLD.`created_at`\n)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: only the derived columns of a revision change');\nEND",
  ],
  ['ALTER TABLE `operations` ADD `claims` text', 'ALTER TABLE `operations` ADD `result_hash` text'],
  [
    "CREATE TRIGGER `changesets_open_limit`\nBEFORE INSERT ON `changesets`\nWHEN NEW.`status` = 'open' AND (SELECT count(*) FROM `changesets` WHERE `site_id` = NEW.`site_id` AND `status` = 'open') >= 200\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: limit_reached changesets');\nEND",
    "CREATE TRIGGER `changeset_items_limit`\nBEFORE INSERT ON `changeset_items`\nWHEN NOT EXISTS (SELECT 1 FROM `changeset_items` WHERE `site_id` = NEW.`site_id` AND `changeset_id` = NEW.`changeset_id` AND `entry_id` = NEW.`entry_id`) AND (SELECT count(*) FROM `changeset_items` WHERE `site_id` = NEW.`site_id` AND `changeset_id` = NEW.`changeset_id`) >= 1000\nBEGIN\n\tSELECT RAISE(ABORT, 'hollware: limit_reached changeset_items');\nEND",
  ],
  [
    'ALTER TABLE `operations` ADD `grant_id` text',
    'ALTER TABLE `operations` ADD `retired_at` text',
    "UPDATE `operations` SET `grant_id` = `actor_token_id` WHERE `actor_token_id` LIKE 'agt_%'",
    'DROP INDEX `operations_key`',
    'CREATE UNIQUE INDEX `operations_key` ON `operations` (`site_id`,`key`) WHERE "operations"."retired_at" IS NULL',
    'CREATE INDEX `operations_grant` ON `operations` (`site_id`,`grant_id`)',
    'CREATE TABLE `grants` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`agent_user_id` text NOT NULL,\n\t`agent` text NOT NULL,\n\t`issued_by` text,\n\t`intent` text,\n\t`scopes` text NOT NULL,\n\t`collections` text,\n\t`paths` text,\n\t`expires_at` text NOT NULL,\n\t`max_operations` integer,\n\t`max_revisions` integer,\n\t`max_bytes` integer,\n\t`used_operations` integer DEFAULT 0 NOT NULL,\n\t`used_revisions` integer DEFAULT 0 NOT NULL,\n\t`used_bytes` integer DEFAULT 0 NOT NULL,\n\t`revoked_at` text,\n\t`checked_at` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "grants_kind" CHECK("grants"."kind" IN (\'event\', \'delegation\')),\n\tCONSTRAINT "grants_json" CHECK(json_valid("grants"."scopes") AND ("grants"."collections" IS NULL OR json_valid("grants"."collections")) AND ("grants"."paths" IS NULL OR json_valid("grants"."paths"))),\n\tCONSTRAINT "grants_used" CHECK("grants"."used_operations" >= 0 AND "grants"."used_revisions" >= 0 AND "grants"."used_bytes" >= 0)\n)',
    'CREATE INDEX `grants_active` ON `grants` (`site_id`,`kind`,`expires_at`)',
    'CREATE UNIQUE INDEX `grants_id_site` ON `grants` (`id`,`site_id`)',
    ...GRANT_TRIGGERS,
  ],
  [
    'ALTER TABLE `changeset_versions` ADD `base` text',
    'ALTER TABLE `changeset_versions` ADD `revision` integer DEFAULT 1 NOT NULL',
    'DROP TRIGGER `changeset_versions_generation_update`',
    `UPDATE \`changeset_versions\` SET \`base\` = CASE WHEN ${LIVE_AT_CHANGE} IS NULL THEN '[]' ELSE '[' || ${LIVE_AT_CHANGE} || ']' END`,
    "UPDATE `changeset_versions` SET `base` = NULL WHERE json_extract(`path`, '$[0]') = 'menus' AND json_array_length(`path`) = 2 AND (json_extract(`value`, '$.revision') IS NULL OR coalesce(json_extract(`base`, '$[0].revision'), 0) <> json_extract(`value`, '$.revision') - 1)",
    GENERATION_ON_UPDATE,
  ],
  [
    'CREATE TABLE `__kept_grants` AS SELECT * FROM `grants`',
    'DROP TABLE `grants`',
    'CREATE TABLE `grants` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`agent_user_id` text NOT NULL,\n\t`agent` text NOT NULL,\n\t`issued_by` text,\n\t`intent` text,\n\t`scopes` text NOT NULL,\n\t`collections` text,\n\t`paths` text,\n\t`expires_at` text NOT NULL,\n\t`max_operations` integer,\n\t`max_revisions` integer,\n\t`max_bytes` integer,\n\t`used_operations` integer DEFAULT 0 NOT NULL,\n\t`used_revisions` integer DEFAULT 0 NOT NULL,\n\t`used_bytes` integer DEFAULT 0 NOT NULL,\n\t`revoked_at` text,\n\t`checked_at` text,\n\t`changeset_id` text,\n\t`review_id` text,\n\t`generation` integer,\n\t`changeset_hash` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "grants_kind" CHECK("grants"."kind" IN (\'event\', \'delegation\', \'changeset_review\') AND ("grants"."kind" = \'changeset_review\') = ("grants"."changeset_id" IS NOT NULL AND "grants"."review_id" IS NOT NULL AND "grants"."generation" IS NOT NULL AND "grants"."changeset_hash" IS NOT NULL)),\n\tCONSTRAINT "grants_json" CHECK(json_valid("grants"."scopes") AND ("grants"."collections" IS NULL OR json_valid("grants"."collections")) AND ("grants"."paths" IS NULL OR json_valid("grants"."paths"))),\n\tCONSTRAINT "grants_used" CHECK("grants"."used_operations" >= 0 AND "grants"."used_revisions" >= 0 AND "grants"."used_bytes" >= 0)\n)',
    'INSERT INTO `grants` (`id`, `site_id`, `kind`, `agent_user_id`, `agent`, `issued_by`, `intent`, `scopes`, `collections`, `paths`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `used_operations`, `used_revisions`, `used_bytes`, `revoked_at`, `checked_at`, `created_at`, `updated_at`) SELECT `id`, `site_id`, `kind`, `agent_user_id`, `agent`, `issued_by`, `intent`, `scopes`, `collections`, `paths`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `used_operations`, `used_revisions`, `used_bytes`, `revoked_at`, `checked_at`, `created_at`, `updated_at` FROM `__kept_grants`',
    'DROP TABLE `__kept_grants`',
    'CREATE INDEX `grants_active` ON `grants` (`site_id`,`kind`,`expires_at`)',
    'CREATE UNIQUE INDEX `grants_id_site` ON `grants` (`id`,`site_id`)',
    ...GRANT_TRIGGERS.slice(0, 3),
    "CREATE TRIGGER `grants_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `kind`, `agent_user_id`, `agent`, `intent`, `scopes`, `collections`, `paths`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `changeset_id`, `review_id`, `generation`, `changeset_hash`, `created_at` ON `grants`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a grant keeps what it was issued with');\nEND",
    'CREATE TABLE `changeset_contributors` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`operation_id` text,\n\t`operation` text,\n\t`actor_kind` text,\n\t`actor_user_id` text,\n\t`actor_token_id` text,\n\t`grant_id` text,\n\t`on_behalf_of` text,\n\t`agent` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action\n)',
    'CREATE UNIQUE INDEX `changeset_contributors_id_site` ON `changeset_contributors` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `changeset_contributors_operation` ON `changeset_contributors` (`site_id`,`changeset_id`,`operation_id`)',
    ...CONTRIBUTORS_BEFORE(),
    CONTRIBUTED('changeset_contributors_open', 'AFTER INSERT ON `changesets`', 'NEW.`id`'),
    CONTRIBUTED(
      'changeset_contributors_item_insert',
      'AFTER INSERT ON `changeset_items`',
      'NEW.`changeset_id`',
    ),
    CONTRIBUTED(
      'changeset_contributors_item_update',
      'AFTER UPDATE ON `changeset_items`',
      'NEW.`changeset_id`',
    ),
    CONTRIBUTED(
      'changeset_contributors_item_delete',
      'AFTER DELETE ON `changeset_items`',
      'OLD.`changeset_id`',
    ),
    CONTRIBUTED(
      'changeset_contributors_definition_insert',
      'AFTER INSERT ON `changeset_versions`',
      'NEW.`changeset_id`',
    ),
    CONTRIBUTED_ON_DEFINITION_UPDATE,
    CONTRIBUTED(
      'changeset_contributors_definition_delete',
      'AFTER DELETE ON `changeset_versions`',
      'OLD.`changeset_id`',
    ),
    CONTRIBUTED(
      'changeset_contributors_review',
      'AFTER INSERT ON `changeset_reviews`',
      'NEW.`changeset_id`',
    ),
    `CREATE TRIGGER \`changeset_contributors_immutable\`\nBEFORE UPDATE ON \`changeset_contributors\`\nWHEN NOT (${KEPT(['id', 'site_id', 'changeset_id', 'operation_id', 'operation', 'actor_kind', 'grant_id', 'agent', 'created_at'])} AND ${FORMER_OR_KEPT('actor_user_id', 'actor_token_id')} AND ${FORMER_OR_KEPT('on_behalf_of', null)})\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: who changed a ChangeSet is never changed');\nEND`,
    "CREATE TRIGGER `changeset_contributors_no_replace`\nBEFORE INSERT ON `changeset_contributors`\nWHEN EXISTS (SELECT 1 FROM `changeset_contributors` WHERE `id` = NEW.`id` OR (`site_id` = NEW.`site_id` AND `changeset_id` = NEW.`changeset_id` AND `operation_id` = NEW.`operation_id`))\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: who changed a ChangeSet is never replaced');\nEND",
    "CREATE TRIGGER `changeset_contributors_no_delete`\nBEFORE DELETE ON `changeset_contributors`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: who changed a ChangeSet is never deleted');\nEND",
    'CREATE TABLE `changeset_evidence` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`changeset_id` text NOT NULL,\n\t`generation` integer NOT NULL,\n\t`hash` text NOT NULL,\n\t`activation_seq` integer NOT NULL,\n\t`definition_version` integer NOT NULL,\n\t`build` text NOT NULL,\n\t`check` text NOT NULL,\n\t`verdict` text NOT NULL,\n\t`findings` text NOT NULL,\n\t`coverage` text NOT NULL,\n\t`complete` integer NOT NULL,\n\t`tool` text,\n\t`tool_version` text,\n\t`claims` text,\n\t`operation_id` text NOT NULL,\n\t`producer_kind` text NOT NULL,\n\t`producer_user_id` text NOT NULL,\n\t`producer_token_id` text,\n\t`producer_grant_id` text,\n\t`producer_on_behalf_of` text,\n\t`producer_agent` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "changeset_evidence_verdict" CHECK("changeset_evidence"."verdict" IN (\'pass\', \'fail\', \'warn\', \'error\')),\n\tCONSTRAINT "changeset_evidence_producer" CHECK("changeset_evidence"."producer_kind" IN (\'person\', \'agent\')),\n\tCONSTRAINT "changeset_evidence_json" CHECK(json_valid("changeset_evidence"."build") AND json_valid("changeset_evidence"."findings") AND json_type("changeset_evidence"."findings") = \'array\' AND json_valid("changeset_evidence"."coverage") AND json_type("changeset_evidence"."coverage") = \'array\' AND ("changeset_evidence"."claims" IS NULL OR json_valid("changeset_evidence"."claims")))\n)',
    'CREATE INDEX `changeset_evidence_changeset` ON `changeset_evidence` (`site_id`,`changeset_id`,`id`)',
    'CREATE UNIQUE INDEX `changeset_evidence_id_site` ON `changeset_evidence` (`id`,`site_id`)',
    OUTSIDE_GRANT(
      'grant_changeset_evidence_insert',
      'BEFORE INSERT ON `changeset_evidence`',
      `${UNDER_GRANT('NEW')} AND NOT (\`g\`.\`kind\` = 'changeset_review' AND \`g\`.\`changeset_id\` = NEW.\`changeset_id\` AND \`g\`.\`generation\` = NEW.\`generation\` AND \`g\`.\`changeset_hash\` = NEW.\`hash\`)`,
    ),
    ...REVIEW_GRANT_TRIGGERS,
    `CREATE TRIGGER \`changeset_evidence_immutable\`\nBEFORE UPDATE ON \`changeset_evidence\`\nWHEN NOT (${KEPT(['id', 'site_id', 'changeset_id', 'generation', 'hash', 'activation_seq', 'definition_version', 'build', 'check', 'verdict', 'findings', 'coverage', 'complete', 'tool', 'tool_version', 'operation_id', 'producer_kind', 'producer_grant_id', 'producer_agent', 'created_at'])} AND (NEW.\`claims\` IS OLD.\`claims\` OR (${ANONYMIZED('producer_user_id')} AND NEW.\`claims\` IS NULL)) AND ${FORMER_OR_KEPT('producer_user_id', 'producer_token_id')} AND ${FORMER_OR_KEPT('producer_on_behalf_of', null)})\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: evidence is never changed');\nEND`,
    "CREATE TRIGGER `changeset_evidence_no_replace`\nBEFORE INSERT ON `changeset_evidence`\nWHEN EXISTS (SELECT 1 FROM `changeset_evidence` WHERE `id` = NEW.`id`)\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: evidence with this id already exists');\nEND",
    "CREATE TRIGGER `changeset_evidence_no_delete`\nBEFORE DELETE ON `changeset_evidence`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: evidence is never deleted');\nEND",
  ],
  [
    'CREATE TABLE `jobs` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`operation_id` text,\n\t`source` text,\n\t`target` text NOT NULL,\n\t`mode` text NOT NULL,\n\t`phase` text NOT NULL,\n\t`cursor` text,\n\t`done` integer DEFAULT 0 NOT NULL,\n\t`total` integer,\n\t`attempts` integer DEFAULT 0 NOT NULL,\n\t`next_run_at` text,\n\t`last_error` text,\n\t`cancel_requested_at` text,\n\t`failure` text,\n\t`state` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "jobs_kind" CHECK("jobs"."kind" IN (\'content_version_copy\')),\n\tCONSTRAINT "jobs_mode" CHECK("jobs"."mode" IN (\'empty\', \'published\', \'drafts\')),\n\tCONSTRAINT "jobs_phase" CHECK("jobs"."phase" IN (\'ids\', \'entries\', \'redirects\', \'links\', \'finish\')),\n\tCONSTRAINT "jobs_state" CHECK("jobs"."state" IN (\'running\', \'done\', \'failed\', \'cancelled\')),\n\tCONSTRAINT "jobs_failed" CHECK(("jobs"."state" = \'failed\') = ("jobs"."failure" IS NOT NULL)),\n\tCONSTRAINT "jobs_counts" CHECK("jobs"."done" >= 0 AND "jobs"."attempts" >= 0)\n)',
    "INSERT INTO `jobs` (`id`, `site_id`, `kind`, `operation_id`, `source`, `target`, `mode`, `phase`, `cursor`, `done`, `total`, `failure`, `state`, `created_at`, `updated_at`) SELECT `id`, `site_id`, 'content_version_copy', `operation_id`, `source`, `target`, `mode`, `phase`, `cursor`, `copied`, `total`, `failure`, `state`, `created_at`, `updated_at` FROM `content_version_jobs`",
    'DROP TABLE `content_version_jobs`',
    'CREATE UNIQUE INDEX `jobs_running` ON `jobs` (`site_id`,`kind`,`target`) WHERE "jobs"."state" = \'running\'',
    'CREATE INDEX `jobs_due` ON `jobs` (`site_id`,`state`,`updated_at`)',
    'CREATE INDEX `jobs_operation` ON `jobs` (`site_id`,`operation_id`)',
    'CREATE UNIQUE INDEX `jobs_id_site` ON `jobs` (`id`,`site_id`)',
  ],
  [
    'CREATE TABLE `revision_blocks` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`revision_id` text NOT NULL,\n\t`position` integer NOT NULL,\n\t`block_id` text NOT NULL,\n\t`name` text NOT NULL,\n\t`parent_block_id` text,\n\t`slot` text,\n\t`hash` text NOT NULL,\n\t`line` integer,\n\t`path` text NOT NULL,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tFOREIGN KEY (`revision_id`,`parent_block_id`,`site_id`) REFERENCES `revision_blocks`(`revision_id`,`block_id`,`site_id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "revision_blocks_shape" CHECK("revision_blocks"."position" >= 0 AND "revision_blocks"."block_id" GLOB \'blk_[0-9a-f]*\' AND length("revision_blocks"."block_id") = 20 AND ("revision_blocks"."parent_block_id" IS NULL) = ("revision_blocks"."slot" IS NULL) AND ("revision_blocks"."parent_block_id" IS NULL OR "revision_blocks"."parent_block_id" <> "revision_blocks"."block_id") AND json_valid("revision_blocks"."path") AND json_type("revision_blocks"."path") = \'array\')\n)',
    'CREATE INDEX `revision_blocks_name` ON `revision_blocks` (`site_id`,`name`)',
    'CREATE UNIQUE INDEX `revision_blocks_id_site` ON `revision_blocks` (`id`,`site_id`)',
    'CREATE UNIQUE INDEX `revision_blocks_position` ON `revision_blocks` (`revision_id`,`position`)',
    'CREATE UNIQUE INDEX `revision_blocks_block` ON `revision_blocks` (`revision_id`,`block_id`,`site_id`)',
    'ALTER TABLE `changeset_items` ADD `block_migration` text',
  ],
  [
    "CREATE TABLE `__legacy_changesets` AS SELECT `site_id`, `id` FROM `changesets` AS `c` WHERE NOT EXISTS (SELECT 1 FROM `changeset_contributors` AS `p` WHERE `p`.`site_id` = `c`.`site_id` AND `p`.`changeset_id` = `c`.`id` AND `p`.`operation` = 'create_changeset')",
    ...CONTRIBUTORS_BEFORE(LEGACY),
    'DROP TABLE `__legacy_changesets`',
    'DROP TRIGGER `changeset_versions_generation_update`',
    MENU_DELETION_FOLLOWED,
    GENERATION_ON_UPDATE,
    'DROP TRIGGER `grant_entries_insert`',
    'DROP TRIGGER `grant_entries_update`',
    'DROP TRIGGER `grant_revisions_insert`',
    'DROP TRIGGER `grant_review_items_insert`',
    'DROP TRIGGER IF EXISTS `grant_changeset_reviews_insert`',
    'DROP TRIGGER IF EXISTS `grant_changeset_reviews_update`',
    'DROP TRIGGER `grant_changeset_items_insert`',
    'DROP TRIGGER `grant_changeset_items_update`',
    'DROP TRIGGER `grant_changeset_items_delete`',
    'DROP TRIGGER `grant_changesets_update`',
    'DROP TRIGGER `grant_changesets_delete`',
    ...OWN_TRIGGERS,
    'CREATE TABLE `__kept_grants` AS SELECT * FROM `grants`',
    'DROP TABLE `grants`',
    'CREATE TABLE `grants` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`site_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`agent_user_id` text NOT NULL,\n\t`agent` text NOT NULL,\n\t`issued_by` text,\n\t`intent` text,\n\t`scopes` text NOT NULL,\n\t`expires_at` text NOT NULL,\n\t`max_operations` integer,\n\t`max_revisions` integer,\n\t`max_bytes` integer,\n\t`used_operations` integer DEFAULT 0 NOT NULL,\n\t`used_revisions` integer DEFAULT 0 NOT NULL,\n\t`used_bytes` integer DEFAULT 0 NOT NULL,\n\t`revoked_at` text,\n\t`checked_at` text,\n\t`changeset_id` text,\n\t`review_id` text,\n\t`generation` integer,\n\t`changeset_hash` text,\n\t`created_at` text NOT NULL,\n\t`updated_at` text NOT NULL,\n\tFOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,\n\tCONSTRAINT "grants_kind" CHECK("grants"."kind" IN (\'event\', \'delegation\', \'changeset_review\') AND ("grants"."kind" = \'changeset_review\') = ("grants"."changeset_id" IS NOT NULL AND "grants"."review_id" IS NOT NULL AND "grants"."generation" IS NOT NULL AND "grants"."changeset_hash" IS NOT NULL)),\n\tCONSTRAINT "grants_json" CHECK(json_valid("grants"."scopes")),\n\tCONSTRAINT "grants_used" CHECK("grants"."used_operations" >= 0 AND "grants"."used_revisions" >= 0 AND "grants"."used_bytes" >= 0)\n)',
    `INSERT INTO \`grants\` (${GRANT_COLUMNS}) SELECT ${GRANT_COLUMNS} FROM \`__kept_grants\``,
    'DROP TABLE `__kept_grants`',
    'CREATE INDEX `grants_active` ON `grants` (`site_id`,`kind`,`expires_at`)',
    'CREATE UNIQUE INDEX `grants_id_site` ON `grants` (`id`,`site_id`)',
    ...GRANT_TRIGGERS.slice(0, 3),
    "CREATE TRIGGER `grants_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `kind`, `agent_user_id`, `agent`, `intent`, `scopes`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `changeset_id`, `review_id`, `generation`, `changeset_hash`, `created_at` ON `grants`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a grant keeps what it was issued with');\nEND",
    'CREATE INDEX `changeset_evidence_producer_grant` ON `changeset_evidence` (`site_id`,`producer_grant_id`)',
  ],
  [
    'ALTER TABLE `jobs` ADD `mirror_version` integer',
    'ALTER TABLE `jobs` ADD `mirror_change` text',
    'ALTER TABLE `jobs` ADD `mirror_attempts` integer DEFAULT 0 NOT NULL',
    'ALTER TABLE `jobs` ADD `mirror_next_at` text',
    'ALTER TABLE `jobs` ADD `mirror_error` text',
    'ALTER TABLE `jobs` ADD `mirror_at` text',
    'ALTER TABLE `jobs` ADD `mirror_before` text',
    'ALTER TABLE `jobs` ADD `mirror_after` text',
    'ALTER TABLE `jobs` ADD `mirror_deleted_at` text',
    'CREATE INDEX `jobs_mirror` ON `jobs` (`site_id`,`mirror_next_at`) WHERE "jobs"."mirror_next_at" IS NOT NULL',
    "UPDATE `operations` SET `state` = 'failed', `outcome` = 'conflict', `result` = json_object('code', 'conflict', 'message', 'The copy was running when the site moved past 2.1, which does not take it over: it ended, and the version it was preparing stays as it was.', 'fix', 'Delete the version with delete_content_version, then copy it again with create_content_version.'), `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `state` = 'running' AND `id` IN (SELECT `operation_id` FROM `jobs` WHERE `kind` = 'content_version_copy' AND `state` = 'running')",
    "UPDATE `jobs` SET `state` = 'failed', `failure` = 'The copy was running when the site moved past 2.1, which does not take it over.', `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `kind` = 'content_version_copy' AND `state` = 'running'",
  ],
  [
    'ALTER TABLE `grants` ADD `snapshot` text',
    'DROP TRIGGER `grants_immutable`',
    "CREATE TRIGGER `grants_immutable`\nBEFORE UPDATE OF `id`, `site_id`, `kind`, `agent_user_id`, `agent`, `intent`, `scopes`, `expires_at`, `max_operations`, `max_revisions`, `max_bytes`, `changeset_id`, `review_id`, `generation`, `changeset_hash`, `snapshot`, `created_at` ON `grants`\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: a grant keeps what it was issued with');\nEND",
    'ALTER TABLE `changeset_evidence` ADD `digest` text',
    'DROP TRIGGER `changeset_evidence_immutable`',
    `CREATE TRIGGER \`changeset_evidence_immutable\`\nBEFORE UPDATE ON \`changeset_evidence\`\nWHEN NOT (${KEPT(['id', 'site_id', 'changeset_id', 'generation', 'hash', 'activation_seq', 'definition_version', 'digest', 'build', 'check', 'verdict', 'findings', 'coverage', 'complete', 'tool', 'tool_version', 'operation_id', 'producer_kind', 'producer_grant_id', 'producer_agent', 'created_at'])} AND (NEW.\`claims\` IS OLD.\`claims\` OR (${ANONYMIZED('producer_user_id')} AND NEW.\`claims\` IS NULL)) AND ${FORMER_OR_KEPT('producer_user_id', 'producer_token_id')} AND ${FORMER_OR_KEPT('producer_on_behalf_of', null)})\nBEGIN\n\tSELECT RAISE(ABORT, 'append-only: evidence is never changed');\nEND`,
  ],
  [
    'ALTER TABLE `changeset_versions` ADD `ceiling` integer DEFAULT 0 NOT NULL',
    'DROP TRIGGER `changeset_versions_generation_update`',
    'DROP TRIGGER `changeset_contributors_definition_update`',
    NO_REVISION_WAS_HIGHER,
    GENERATION_ON_UPDATE,
    CONTRIBUTED_ON_DEFINITION_UPDATE,
  ],
]
