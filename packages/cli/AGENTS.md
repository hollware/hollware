# hollware CLI

- Only the entry point in `src/index.ts` touches process. Inject streams, clock, randomness,
  working directory, temporary files and Wrangler through `Io`. Trust Node and system CAs for TLS-inspecting proxies.
  Load commands lazily so help and version avoid the MCP client.
- `src/vite.ts` is `hollware/vite`: `hollware()`, the plugin a project's `vite.config.ts` builds its
  Worker with, resolves the shims from the Vite root, as Vite does, sets the startup chunk and adds
  `hollwareChunks()`, which merges two lazy chunks only when neither reaches the other through a third.
- Never load hollware.config.ts. Use the nearest project Wrangler binary, with inherited
  credentials, never a global Wrangler or npx. Otherwise call Hollware over MCP.
  See `tests/wrangler.test.ts`, `tests/token.test.ts`, `tests/init.test.ts`,
  `tests/boundary.test.ts` and `tests/bin.test.ts`.
- Bad arguments raise UsageError. Other actionable failures raise CliError. Print one message
  with the command on stderr and return 1. Let bugs escape except in import and export,
  which use withoutToken while holding credentials.

- `hollwareChunks()` groups by default only the Cloudflare plugin's
  Worker, found by its entry in `rolldownOptions` or `rollupOptions` once every plugin configured it
  (refuse none or several, `environments` names them) afresh at each `config`, its output read and
  written only in `rolldownOptions`, where Vite reads it (ignore `rollupOptions` beside it; refuse
  any option only there unless it is the same object, as Vite 8 makes it), one plan per environment, reset at each `buildStart`, never keyed by
  rolldown's context objects, and module keys from the root Vite resolved, never a realpath of it.
  See `tests/vite.test.ts`.

## Database and deployment

- Read the project only through `src/cloudflare-config.ts`: `cloudflare.config.ts` loaded by
  `@cloudflare/config`, in the mode of `--mode`, before the command. The project's wrangler gets the Wrangler
  config derived from it (`--config`, the migrations of `@hollware/server`, local state in
  `.cloudflare/state` named as `vp dev` names it). See `tests/cloudflare-config.test.ts`.
- Use `src/d1.ts` for DB in cloudflare.config.ts or the explicit database. Always select local
  (default) or remote explicitly. Build SQL only in `src/sql.ts`. Validate IDs, scopes,
  labels, keys, expiry and database names before quoting values in fixed templates.
  See `tests/sql.test.ts` and `tests/integration.test.ts`.
- Refuse init if an owner exists. Run its SQL file in one transaction from a private
  temporary directory with cleanup in finally. Print tokens once, store only SHA-256
  and never select the hash in listings. Init grants every scope. Token creation defaults
  to content read and write. Personal tokens default to 90 days, maximum 365 or explicit
  no expiry. Read tokens without a duration never expire. Bounds (`--collections`, `--paths`,
  `--changeset`) refuse `--read` and any scope beyond reading and writing entries and ChangeSets.
  With `--member`, refuse bounds whose scopes the agent's role allows none of. `token list` shows
  a token in the Worker's order: revoked, expired, then `refused (bounds|role|member)` by
  `boundedGrant` of core, with the scopes it stores that the Worker grants, without those they imply.
  A bounded token stores its scopes in `bounds` and `[]` in `scopes`: a Worker of 2.4 answers it the protocol of MCP with no tool and a 403 to every tool call and protected route of `/v1` (the index and OpenAPI routes are public); its oauth provider advertises `requiredScopes` and enforces none (`tests/token.test.ts`, gates from the tags or probed: `tests/conventions/pinned-release.test.ts`).
  D1 holds no ChangeSet, so `--changeset` warns that Hollware checks it on first use.
- Fail on unfamiliar migration list output. Before pending remote upgrades require an export in .wrangler/hollware-backups or a Time Travel bookmark if full-text tables prevent export. Skip backup for a fresh database (0000_init.sql pending). Exports lock D1. See `tests/migrate.test.ts`.
- Additive migrations run before upgrades while the previous Worker still serves.
  On first deploy migrate afterwards. Rebuild Vite projects with their
  own vp before each deploy, then upload it with `cf deploy --prebuilt`. Stop on build failure. Edit
  a cloudflare.config.ts that exports one object in place, keeping its formatting. With `--mode`, whatever the
  config, or with any other export, write nothing in it and stop before any upload while its public URL is missing:
  a URL written for one environment must never reach another. Replacing HOLLWARE_SECRET would make sealed values unreadable.
  See `tests/deploy.test.ts`.
- `convert-config` writes `cloudflare.config.ts` from wrangler.jsonc, each environment a Vite mode,
  DB's migrations_dir dropped, comments kept. Converts all or writes nothing; a rerun changes
  nothing. `src/convert/project.ts` takes the starter's tools (`TOOLS`, its versions), scripts and
  types, never lowering a version or replacing a script it does not know, and prints the changes of
  vite.config.ts and vitest.config.ts. Its 2.4.0 starter fixture must become `templates/starter/cloudflare.config.ts`. See
  `tests/convert-config.test.ts`.

## Import

- Read regular UTF-8 files at <collection>/<locale>/<slug>.md byte for byte, including
  BOM. Skip hidden files and symlinks, report misplaced Markdown. Reject bad slugs and
  encoding before connecting. Validate with destination asset IDs before uploading. A failed validation
  call or REFUSAL_CONTRACTS violation stops the import. Other errors stay on drafts.
- Create missing drafts or update at the version read. Replays must leave identical
  Markdown unchanged. With --publish, after all writes succeed publish every entry with
  hasUnpublishedChanges, even when this run left it unchanged. Without content:publish this requests review. Never acknowledge
  warnings. See `tests/import.test.ts` and `tests/corpus.test.ts`.
- Use stdin or --token-file, HTTPS (HTTP on localhost), no URL credentials or cross-origin
  redirects. Redact all output and errors. `src/import/session.ts` checks core schemas.
  Suggest a remedy for transport errors. Keep them distinct from operation outcomes. See `tests/import.test.ts`.

## Export and edited imports

- Require an empty or absent destination before reading credentials. Reject unsafe paths.
  Read the entire site before writing files with exclusive creation. Preserve Markdown
  bytes except for published automatic fields and --assets reference rewrites. The site argument checks the token's site. Published exports list and read the
  published view. Head omits trash. See `tests/export.test.ts`.
- Keep identifiers out of Markdown. `src/import/manifest.ts` maps files via _export.json to identities,
  versions, revisions, schema version, hashes and sections. Published and asset exports
  omit the manifest. Only same-site imports update it, by atomic rename even on partial
  success. Read back each write in its scope. Keep conflict and unwritten records intact.
- Skip unchanged files. Derive idempotency keys from input for every create_draft and update_draft.
  If the site or ChangeSet holds the recorded revision, use that scope’s current version.
  Reject a different entry ID even for unchanged files. If revisions differ, replay only against the same entry at a higher current version, using the recorded version. `--changeset <id>` edits an open ChangeSet without tree moves. Foreign or absent manifests match by collection, locale and slug.
  See `tests/edited-export.test.ts` and AC-2.0-23.
- For versioned collections, import, export and promote require one collection and
  a version key. Import uses the recorded key when present and rejects a conflicting --content-version. Otherwise require --content-version and list choices if missing. Persist the resolved key instead
  of an alias. See `src/content-version.ts`, `tests/content-version.test.ts` and AC-2.1-12.

## Promote

- `promote` reads the source over MCP and writes the destination as drafts, matched by collection,
  locale and slug, then asks for one review (`request_review` with `group` and `unpublish`, 100
  changes a review). Its state file, `.hollware/promote-<from>-<to>.json`, holds a cursor per
  collection (the newest `updatedAt` the source listed, read again with `changedSince`, which is
  inclusive) and, per entry, the revisions and the SHA-256 of what was promoted: a destination whose
  published revision and Markdown both differ from those is a conflict. In a nested collection it
  reads the collection whole, writes parents first and puts each entry at its source parent and
  position (`move_entry`), and a review never splits a new parent from the entries under it; the
  state keeps each entry's place. Bound by `tests/promote.test.ts`.

## Tests

Use `tests/support/fake-wrangler.ts` for arguments and SQL, `tests/support/stub-hollware.ts`
for stateful MCP tools that must change with core specs, `tests/support/install.ts` for bin tests and
`tests/integration.test.ts` for real Wrangler with local D1 and server migrations (minutes).
Escape invisible characters in source.
