# hollware

## 3.0.4

### Patch Changes

- Updated dependencies [[`5d16066`](https://github.com/hollware/hollware/commit/5d160667cc761d2311cc68279ce5ddc7f2a9a654)]:
  - @hollware/core@3.0.4

## 3.0.3

### Patch Changes

- [#317](https://github.com/hollware/hollware/pull/317) [`3001d11`](https://github.com/hollware/hollware/commit/3001d11a768466a21550b29d36724df69b2a5216) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` no longer takes a config that is read by mode for one of a single worker because a comment holds `defineConfig({`.
- Updated dependencies [[`479b118`](https://github.com/hollware/hollware/commit/479b118be0e63c9bc7e286f518ea293d4ba1ce3f)]:
  - @hollware/core@3.0.3

## 3.0.2

### Patch Changes

- Updated dependencies []:
  - @hollware/core@3.0.2

## 3.0.1

Upgrading from 2.5.1, the last published release: 3.0.1 also ships everything in the 3.0.0 section of this package's CHANGELOG.md, a major version that was never published on its own. Move every package of Hollware together, and follow https://hollware.com/docs/upgrade/ for a project configured by `wrangler.jsonc`.

### Patch Changes

- [#312](https://github.com/hollware/hollware/pull/312) [`5445987`](https://github.com/hollware/hollware/commit/544598747954044dc3fa62adc7d019e015cf80e6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - 3.0.1 is the first published release of Hollware 3: 3.0.0 never reached npm, and this release ships everything its section lists.

  `hollware deploy` never writes in a `cloudflare.config.ts` that does not export one object, such as a function of the mode, nor in any config with `--mode`, even one of a single worker. There, while the public URL is missing, or `--url` names another, it stops before it uploads anything and names the line to write; it also names a domain the worker does not serve. In a config that exports one object, without `--mode`, it still writes the URL and the domain, and a `--url` on workers.dev before the only deploy instead of after a first one.

  `hollware deploy` deploys only a project built with Vite: from 3.0 on it uploads the build of `@cloudflare/vite-plugin` with `cf`, and a project without a `vite.config.ts` takes the one of a new project.

  `hollware()` of `hollware/vite` answers `@opentelemetry/api` with `@hollware/server/otel-shims` to the MCP SDK alone, so any other dependency of the project keeps the real API.

  `hollware convert-config` removes `wrangler.jsonc` only once the local state is moved, so a run that failed halfway finishes when it runs again, and it imports only the helpers of `cf/config` the file calls.

- Updated dependencies:
  - @hollware/core@3.0.1

## 3.0.0

### Major Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Remove the deprecated Notion and Nuxt Content importers. Use an agent over MCP for these migrations. Markdown import and export remain available.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A Hollware project is configured by `cloudflare.config.ts`, as `@cloudflare/vite-plugin` 2 reads it: the plugin no longer reads `wrangler.jsonc`, and a build that finds one fails. New projects pin `@cloudflare/vite-plugin` 2.2.2 and `cf` 1.3.0, the Cloudflare CLI, beside Wrangler.

  - `hollware` reads `cloudflare.config.ts` with `@cloudflare/config`. Its own wrangler gets the Wrangler config it derives from it in `.wrangler/hollware/`: the migrations `@hollware/server` ships, and for local commands the local database `vp dev` serves, in `.cloudflare/state`. `--mode <mode>`, before the command, reads it in that mode, as `vp build --mode` builds it.
  - `hollware deploy` builds the Worker with the project's vp and uploads the build with `cf deploy --prebuilt`; log in with `cf auth login` and `wrangler login`, or set `CLOUDFLARE_API_TOKEN`. It writes the public URL, and a domain of its own (`domains`), into `cloudflare.config.ts`. `cf deploy` finds the D1 database, the KV namespace and the buckets by name, and writes no id back.
  - `hollware doctor` checks `cloudflare.config.ts`: the SQLite export of `SiteStore`, the bindings, the migrations of the installed `@hollware/server` and the admin of the installed `@hollware/admin`.
  - `hollware convert-config` writes `cloudflare.config.ts` from `wrangler.jsonc` and removes it: each Wrangler environment becomes the mode of its name, the comments stay above what they described, Wrangler's own settings (`send_metrics`, `alias`, …) go to `wrangler.config.ts`, and the Durable Object migrations become the classes the Worker exports. It moves the local state of `.wrangler/state` to `.cloudflare/state` and renames each local D1 database as Miniflare names it now, so it keeps its content. It converts the bindings of a Secrets Store too. Running it again changes nothing.
  - The types of the bindings are generated, not committed: `cf workers types` writes them to `.cloudflare/types/index.d.ts`, and `vp dev` and `vp build` keep them current.

  To upgrade a project of Hollware 2, in its directory:

  1. Move `hollware`, `@hollware/core`, `@hollware/server` and `@hollware/admin` to 3.0.0 together, and install.
  2. Run `npx hollware convert-config`. Besides `cloudflare.config.ts` it takes the tools of a new project: their versions, `cf` and the scripts in `package.json`, the generated types in `tsconfig.json` and `src/env.d.ts`, and `.cloudflare/` in `.gitignore`. It never lowers a version nor replaces a script of your own. Read what it wrote.
  3. Make the changes it prints: `vite.config.ts` and `vitest.config.ts` are yours, as are the versions a pnpm catalog pins.
  4. Install again. If npm answers `ERESOLVE`, as it does over the lockfile of a project whose tools are from 0.3.0, delete `package-lock.json` and `node_modules` first.
  5. Run `npx hollware migrate --local` and `npm test`, then `npx hollware deploy`, which migrates the remote database first while the old Worker still serves.

  A project of 1.x goes through 1.15, where `hollware move-site` moves each site to its SiteStore, and 2.2.2 first.

  The move is one way: once a Worker is deployed from `cloudflare.config.ts`, Cloudflare takes no deploy that declares its Durable Objects with `migrations`, as every 2.x project does. Try the upgrade locally and on a staging Worker first.

  A project whose environments were `env.<name>` of `wrangler.jsonc` builds each with `vp build --mode <name>`, uploads it with `cf deploy --prebuilt`, and runs `hollware --mode <name> migrate --remote`. Guide: https://hollware.com/docs/upgrade/

### Minor Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/server/entity-shims` holds the 2,125 HTML character references that the Markdown parser reads from `character-entities`, packed by code point, with the same names and the same text. `hollware()` of `hollware/vite` aliases `character-entities` to it, about 5 KiB less gzipped in the Worker. `@hollware/server/unicode-shims` does the same with the Unicode categories it reads from `uc.micro`, the same regular expressions, about 1 KiB less.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware/vite` exports `hollware()`, the Vite plugin that builds a Hollware Worker as Hollware measures it: the MCP SDK's JSON Schema validator and OpenTelemetry API answered by `@hollware/server/mcp-shims` and `@hollware/server/otel-shims`, the tables of Markdown by `@hollware/server/entity-shims` and `@hollware/server/unicode-shims`, minified, one startup chunk named by its hash, and `hollwareChunks()` after it, which puts the RPC reads and the previews in chunks of their own and merges the other lazy chunks up to 96 KiB only where no two chunks import each other.

  New projects have it. An existing project edits `vite.config.ts` once, and then takes later changes to how the Worker is built with the package:

  - add `import { hollware } from 'hollware/vite'`, and `hollware()` after `cloudflare(…)` in `plugins`, in place of `hollwareChunks()` if the project has it;
  - keep `root: import.meta.dirname`, or add it: the lazy chunks are named from the Vite root;
  - remove the `resolve` block (the `@modelcontextprotocol/server/_shims` and `@opentelemetry/api` aliases), the `build` block (`minify` and `rolldownOptions`) and the `fileURLToPath` import;
  - keep `hollware` in `devDependencies`, as the starter has it.

### Patch Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - MCP runs on `@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.6.0. A request whose parameters do not match the schema of an MCP method answers `-32602` instead of `-32603`, validation errors stop after ten issues per list, and the Host and Origin checks of the SDK match without regard to case.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware doctor`, `create-hollware` and the problems of a site's definition name the Worker in the `wrangler secret put` they suggest (`--name`): wrangler finds no name in a project configured by `cloudflare.config.ts`.
- Updated dependencies [[`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715), [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715), [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715), [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715)]:
  - @hollware/core@3.0.0

## 2.5.1

Upgrading from 2.4.1, the last published release: 2.5.1 also ships everything in the 2.5.0 section of this package's CHANGELOG.md, which was never published on its own (signing out everywhere from the admin, bounded tokens, and the `hollware/vite` plugin). Run `hollware migrate` before deploying the Worker: it applies D1 migrations 0073, 0074 and 0075.

### Patch Changes

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A bounded token stays bounded while a Worker of 2.4 still serves after `hollware migrate`. `hollware token create` with `--collections`, `--paths` or `--changeset` stores the token's scopes in its bounds and none in its `scopes` column, so a Worker of 2.4, which reads no bounds, grants it no operation: it answers the protocol of MCP with no tool, and refuses with 403 every tool call and every protected route of `/v1` and `/v1/admin` (the public index and OpenAPI routes still answer); Hollware reads the scopes of a bounded token from its bounds. Hollware refuses, for its bounds, a token whose stored bounds are incomplete: bounds that are not JSON or bound nothing, a list of collections or paths that is empty or not of text, a ChangeSet that is not text, no list of scopes (no published release stored them), or bounds on a read token. `parseTokenBounds` of `@hollware/core` is that one rule: the Worker checks a token with it, `hollware token list` shows such a token as `refused (bounds)`, `GET /v1/admin/tokens` answers it with `refused: true` and no scopes, and the admin's list of tokens shows it as refused, to revoke and replace with a new token. `hollware token list` and the admin's list of tokens show a bounded token's scopes from its bounds.

  A bounded token reads no public path or URL: every operation it calls answers it each entry's `path` as `null` (in `entry`, `entries`, `related`, `references`, `referrers`, the items of `get_changeset`, the entries of `port_change` and each result of `search`), each passage's `url` of `search` as `null`, and the `fromPath` and `toPath` of the redirect `move_entry` answers, in a ChangeSet or not, as `null`, as `describe_site` answers it no routes. A field of the content named `path` or `passage`, in the frontmatter or the document, reads as written.

  A bounded token's answer with a null element in its results, items, conflicts or referrers reads as written. The admin's first steps count an agent connected only for a personal token it does not refuse.

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `GET /v1/admin/tokens` and `hollware token list` show of a bounded token exactly the scopes the Worker grants it: those its bounds store that a bounded token may hold (`BOUNDED_SCOPES`) and the role of its member allows. A row edited by hand to hold `content:publish`, `schema:admin` or a string that is no scope shows none of them, and a bounded token granted nothing is refused, by the Worker and in both lists. `boundedGrant` of `@hollware/core` is that one rule, beside `ROLES`, `ROLE_SCOPES`, `isRole` and `effectiveScopes`, which moved to core from the server.

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A bounded token whose member's role allows none of its scopes, as when a member is lowered to reviewer after its token was made, is refused for that reason and no longer as revoked: MCP and `/v1/ops` answer it 403 `insufficient_role`, with the CORS headers of any other refusal and the fix to give the member a role that allows them or to revoke the token, and `ops()` of the service binding throws a `HollwareError` of the new code `insufficient_role`, with the same message and fix. `boundedGrant` of `@hollware/core` answers why it refuses a token, `bounds`, `role` or `member`, instead of `null`. `GET /v1/admin/tokens` answers that reason as `refusal` beside `refused`, the admin's list of tokens says what to do for each, and `hollware token list` shows `refused (bounds)`, `refused (role)` or `refused (member)`. `hollware token create --member` refuses bounds whose scopes the agent's role allows none of, and says which scopes it allows.

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A token whose user is no longer a member of the site, bounded or not, is listed as refused for its member, with no scopes: `GET /v1/admin/tokens` answers `refused: true` and `refusal: "member"`, so the admin counts it as no connected agent, and `hollware token list` shows `refused (member)`. `boundedGrant` of `@hollware/core` answers `member` only when there is no member and `role` for a member of a role it does not know, and takes `null` bounds for a token without them. The Worker logs a refused token by the same reason, `bounds`, `role` or `member`, where it logged `revoked` or `unknown`, and still answers `bounds` and `member` 401 alike.

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware token list` and the admin's list of tokens show a token in the order the Worker checks it: revoked, then expired, then refused, so an expired token whose member left or whose bounds are incomplete shows as expired. `boundedGrant` of `@hollware/core` refuses for its role a token without bounds whose member holds no known role, as the Worker grants it nothing, and both lists show it as `refused (role)`. `GET /v1/admin/tokens` and `hollware token list` list the scopes a token stores, as before, limited to those the Worker grants it, without those they imply: of a token without bounds those its member's role allows, and only `content:read` for a read token; of a bounded token those of its bounds that are bounded scopes its member's role allows.
- Updated dependencies [[`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be)]:
  - @hollware/core@2.5.1

## 2.5.0

Not published to npm; its changes ship in 2.5.1.

### Minor Changes

- [#303](https://github.com/hollware/hollware/pull/303) [`042498e`](https://github.com/hollware/hollware/commit/042498e2a0b61b26516fd0ad6cad67f809e5dcb8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Bound a personal token to collections, paths of slugs or a ChangeSet with `hollware token create --collections <list> --paths <list> --changeset <chs_…>`. A bounded token calls a small set of operations over MCP or `/v1/ops`: it describes the site, lists, reads, searches and validates entries, creates and edits drafts, moves them, opens and abandons its own ChangeSets, ports changes and settles their conflicts in them and asks for review, only within its bounds. It translates an entry within them, by its latest revision or one it names, and joins no translation group that holds an entry outside them; no answer, error or cursor it reads names such an entry, even one only another open ChangeSet or the trash holds, or a revision of one, while an entry is judged by where it is now and where an open ChangeSet would move it, never by where it was when a ChangeSet staged it, and none states whether an ancestor of its paths is published. `describe_site` answers it the collections it reaches, without their routes, and the site's key, locales, contracts and style guide: no URL, locale fallbacks, menus, recipes, block types or layouts. In those collections a field or a prop that references a collection outside its bounds stays, without its `x-hollware` reference, and a contract whose rule names such a collection is left out; their content versions stay, as they belong to the same collection. For a token bounded to paths, `list_entries` seals every cursor it answers under `HOLLWARE_SECRET`, takes back only the cursors it sealed for that token, and past ten pages of entries outside its bounds answers what it found; without a secret of 32 characters or more it answers `unavailable` and names the fix. It is refused every other operation and every other route, and it never publishes. Hollware checks the ChangeSet of a token on each call, since the CLI cannot: while the site does not hold it open (it is not there, or it was abandoned or activated), every call answers one refusal that names it and says to create a new token bounded to an open one, and `hollware token create --changeset` warns of this on stderr and in the `changesetCheck` field of `--json`. `hollware token list` adds a BOUNDS column only when a token it lists has bounds, so its columns stay as they were for a site without bounded tokens; on a database without the migration it lists the tokens and says to run `hollware migrate`. The migration `0075_token_bounds` adds the column that holds them.

  A slug is unique in its collection and locale: a bounded token refused a slug under its paths learns that an entry outside them holds it, by the same refusal as any other outside its bounds.

- [#303](https://github.com/hollware/hollware/pull/303) [`042498e`](https://github.com/hollware/hollware/commit/042498e2a0b61b26516fd0ad6cad67f809e5dcb8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A Worker whose lazy chunks import each other no longer loses operations, answering 400 to `set_menu` or 500 to `/mcp`: the registry of every operation and the tools of `/mcp/editorial` are built on their first call, not while their module is evaluated, and no module of the Worker imports one that imports it back, as the checks of a token and the read of a ChangeSet's generation sit in modules of their own.

  `hollware/vite` exports `hollwareChunks()`, a Vite plugin that groups the chunks of a Hollware Worker. It groups the Worker the Cloudflare plugin builds and no other environment, found by `virtual:cloudflare/worker-entry` under any prefix in the `build.rolldownOptions.input` or `build.rollupOptions.input` of a server environment, a string, an array or a record, once every plugin has configured it. It refuses a build in which it finds no such Worker, or auxiliary Workers, until `hollwareChunks({ environments: ['<name>'] })` names the ones to group, and refuses an environment with several outputs. It reads and writes an environment's output only in `build.rolldownOptions`, where Vite reads it: beside that it ignores `build.rollupOptions`, as Vite does, and it refuses an environment that sets any build option in `build.rollupOptions` without `build.rolldownOptions` until its build options move to `build.rolldownOptions`, unless both are the same object, as Vite 8 makes them for an environment that sets only `build.rollupOptions`. Each resolution of the configuration looks for the Worker afresh, so one plugin serves several builders. In each it appends three groups to `build.rolldownOptions.output.codeSplitting.groups`, after the project's own: `read` and `preview` take the modules of the published and preview reads over RPC, and `lazy` merges each lazy chunk under 96 KiB into the one loaded by the most of the same entries, only where no two chunks would then import each other. Each build, each rebuild of `vite build --watch` and each environment starts with no plan; the first module rolldown names plans the whole graph it reaches, asking rolldown about each module once a build, and the modules rolldown keeps external, such as `cloudflare:workers`, are left out. A chunk is named `lazy-<place>-<hash>`, by its place in the plan and a hash of the modules of its graph, each keyed by what follows its last `node_modules/`, or else by its path from the Vite root, `../` included, so one commit builds the same files from any checkout, through any symbolic link, whether or not `resolve.preserveSymlinks` keeps it, and from any store of packages. The Vite root must be the project's directory: the starter and the playground set `root: import.meta.dirname`, so `vp build -c <project>/vite.config.ts` run from another directory builds the same files. A chunk under 96 KiB that shares no entry with any other still merges, into the first chunk it can join, so an entry may load modules it does not run: leaving those apart builds the playground's Worker in 16 lazy chunks instead of 11, 1.50 KiB more gzipped. The starter uses it; the playground's Worker built with it has 11 lazy chunks instead of 16 and is 5.93 KiB smaller gzipped. A project keeps building as it does with its current `vite.config.ts`. To opt in, add `root: import.meta.dirname` and `hollwareChunks()` of `import { hollwareChunks } from 'hollware/vite'` to `plugins` and remove the groups named `read`, `preview` and `lazy`, keeping `{ name: 'startup', tags: ['$initial'] }`; the plugin refuses an environment that still names one of them.

### Patch Changes

- Updated dependencies [[`042498e`](https://github.com/hollware/hollware/commit/042498e2a0b61b26516fd0ad6cad67f809e5dcb8)]:
  - @hollware/core@2.5.0

## 2.4.1

### Patch Changes

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Refuse an import, before it writes anything, when two of its files claim the same translation group in one locale, instead of saving the first and failing on the second. The group is read from the YAML as the server reads it: a number, `null` or a list claims none, and a comment after it changes nothing.

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Keep an edited export on its original revision when a replayed import finds a newer edit on the site. Report a conflict before saving the new base.

  Validate Markdown before uploading assets, accept all exported media formats and send large files directly to the asset endpoint. Report localized alt text differences without applying them to live assets during ChangeSet imports.

  Preserve existing asset identifiers from older installations, recheck local bytes before upload and publish each reordered draft at the version returned by its move.

- Updated dependencies [[`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e), [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e)]:
  - @hollware/core@2.4.1

## 2.4.0

### Minor Changes

- [#297](https://github.com/hollware/hollware/pull/297) [`8619939`](https://github.com/hollware/hollware/commit/86199394d743cacae3f1a69136c0e0f9289e3455) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --from notion` and `--from nuxt-content` say on stderr that they are deprecated: Hollware 3 removes them, and an agent migrates that content over MCP. They still import as before.

  A translation that names only the locale of its source records the source that still goes live once the write is saved: a source scheduled with the translation itself is no longer chosen outside a ChangeSet either. A revision named on purpose is taken when it is of that source, or of the one before the write.

  A write that keeps its translation's source fails when the read of that source fails, instead of answering unchanged by a source it chose without the write.

  `get_translations` lists a translation that waits for its time in the group it goes live in, with whether it is outdated, and the preview of one entry lists that entry by the group of the revision it shows, even when the entry reserves no group.

  A published read over RPC answers unavailable, cached or not, when the Worker took a newer definition of the site, or stopped serving it, while the read was answered.

  Semantic search asks Vectorize for 50 pieces with one filter too, and asks again without the entries it found, at most once for each entry asked for and in halves of a filter the entries to leave out do not fit in, while a full answer may have left out a nearer entry, so the pieces of one page no longer hide the next page. Leaving entries out filters on the `entry` metadata: create a metadata index on `entry` in the Vectorize index. The larger first answer takes effect at once; a vector written before that index is left out of the next answers only once its entry is embedded again.

### Patch Changes

- Updated dependencies [[`278e2f9`](https://github.com/hollware/hollware/commit/278e2f93706cbe6348e45aefaaf2de8034cf50dd), [`25b8611`](https://github.com/hollware/hollware/commit/25b861127c9f9b8dcf88d8e9bc0c7f3fcd0a1d30), [`3291368`](https://github.com/hollware/hollware/commit/3291368ca9823ff22f11c062c39ce6a35235c8e6), [`25b8611`](https://github.com/hollware/hollware/commit/25b861127c9f9b8dcf88d8e9bc0c7f3fcd0a1d30), [`25b8611`](https://github.com/hollware/hollware/commit/25b861127c9f9b8dcf88d8e9bc0c7f3fcd0a1d30)]:
  - @hollware/core@2.4.0

## 2.3.1

### Patch Changes

- Updated dependencies [[`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469)]:
  - @hollware/core@2.3.1

## 2.3.0

### Patch Changes

- [#272](https://github.com/hollware/hollware/pull/272) [`f6ee1dd`](https://github.com/hollware/hollware/commit/f6ee1dd07617d0e0959382b62bcd44c8fdf7c0e9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A published page keeps its path on the site. A change of the structure whose routes would answer it is refused, with the pages it would take: a new content version named as a page with children, a new collection, another route, a deeper nesting, or a ChangeSet that makes another version the default. A page whose path another route answers is blocked from being published, with `unique-slug.route`, and a published one is not moved to such a path: `move_entry` answers `taken`. The store of the site checks it once more at the end of every write, so neither a rollback, a restored version, a copy nor two writes at once hides a page: that write is refused with `conflict`. The routes of a deleted content version and its depth no longer change, so its old paths keep their redirects unless another route takes them, and a route is read without its query. `import` saves a draft whose path another route answers, as `create_draft` does.
- Updated dependencies [[`f7e61a1`](https://github.com/hollware/hollware/commit/f7e61a158422ec6882e8d863076dcdef09e139d9), [`070e813`](https://github.com/hollware/hollware/commit/070e8134df7f02800713bfa9a49b81622b853a69), [`3624b0a`](https://github.com/hollware/hollware/commit/3624b0ae0ebad55b81f3d8ff6ddff9fa4428e12f), [`10aaf17`](https://github.com/hollware/hollware/commit/10aaf17227f7046458344abd6893cb55ab216d5f), [`55198a2`](https://github.com/hollware/hollware/commit/55198a208d7ee3f6fb68ddeb8b7acbc8001670a2), [`66e563c`](https://github.com/hollware/hollware/commit/66e563cbb6c9b5f10672d91b0a463ccf234497e0), [`70a6fdd`](https://github.com/hollware/hollware/commit/70a6fddb1d9ce126fba6683e8b7d75f5b088f55b), [`f6ee1dd`](https://github.com/hollware/hollware/commit/f6ee1dd07617d0e0959382b62bcd44c8fdf7c0e9)]:
  - @hollware/core@2.3.0

## 2.2.2

### Patch Changes

- [#259](https://github.com/hollware/hollware/pull/259) [`e8bfdad`](https://github.com/hollware/hollware/commit/e8bfdad3f71ad5e2af0215bd03df91d1608ee2e1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` writes the backup of a site whose collections have content versions, each in its own directory, where it refused it.

- [#262](https://github.com/hollware/hollware/pull/262) [`e7005cc`](https://github.com/hollware/hollware/commit/e7005cca83bdddbd37fa4339fdf063c816a001bc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` says that `hollware import` does not take back a backup whose collections have content versions.

- [#263](https://github.com/hollware/hollware/pull/263) [`53def67`](https://github.com/hollware/hollware/commit/53def672c10528c6d5a4fc9c367e59d780ded144) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get --published` leaves out the entries of a content version that is deleted or not ready, which the site does not serve.
- Updated dependencies [[`17bbd14`](https://github.com/hollware/hollware/commit/17bbd14ed37304effa5f014f4e17374c635273a6), [`17bbd14`](https://github.com/hollware/hollware/commit/17bbd14ed37304effa5f014f4e17374c635273a6), [`53def67`](https://github.com/hollware/hollware/commit/53def672c10528c6d5a4fc9c367e59d780ded144), [`e8bfdad`](https://github.com/hollware/hollware/commit/e8bfdad3f71ad5e2af0215bd03df91d1608ee2e1), [`e7005cc`](https://github.com/hollware/hollware/commit/e7005cca83bdddbd37fa4339fdf063c816a001bc)]:
  - @hollware/core@2.2.2

## 2.2.1

### Patch Changes

- [#258](https://github.com/hollware/hollware/pull/258) [`7de99cb`](https://github.com/hollware/hollware/commit/7de99cbb607f2cbf933626dc04b246dd4391a453) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware changeset get` prints the evidence of the ChangeSet: how many pieces are current or stale, and the snapshot `record_evidence` takes.
- Updated dependencies [[`2e79690`](https://github.com/hollware/hollware/commit/2e796906d94eb7d0e5b5fed7b1ff44c3d69ab399), [`2e79690`](https://github.com/hollware/hollware/commit/2e796906d94eb7d0e5b5fed7b1ff44c3d69ab399), [`2e79690`](https://github.com/hollware/hollware/commit/2e796906d94eb7d0e5b5fed7b1ff44c3d69ab399)]:
  - @hollware/core@2.2.1

## 2.2.0

### Minor Changes

- [#240](https://github.com/hollware/hollware/pull/240) [`6592a95`](https://github.com/hollware/hollware/commit/6592a951956938ea7de70ca61448e2e0ce3a66cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware token create --scopes` takes the fine scopes of one primitive, such as `menus:manage` or `entries:write`, and for an agent member those of an author. `hollware init` gives the owner's first token every scope.

### Patch Changes

- [#239](https://github.com/hollware/hollware/pull/239) [`a6d2e70`](https://github.com/hollware/hollware/commit/a6d2e702dcf8e6feb921deec93dc3410d1b2fcef) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` and `hollware export` keep the alt of each locale of an image in `_assets/assets.json`, and `hollware import` gives them back with `update_asset`; a directory written before keeps restoring with the one alt of each image. `@hollware/core` exports the spec of `update_asset`.

- [#244](https://github.com/hollware/hollware/pull/244) [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin has a Recipes page in the settings of the site: it reads, saves and deletes a recipe in a ChangeSet, and sets the recipe each collection lays out with. A token may hold `layouts:manage`.
- Updated dependencies [[`ea4cd65`](https://github.com/hollware/hollware/commit/ea4cd65a1132dce69baab7573ea9ad8e3231c6bc), [`a6d2e70`](https://github.com/hollware/hollware/commit/a6d2e702dcf8e6feb921deec93dc3410d1b2fcef), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`950a6f7`](https://github.com/hollware/hollware/commit/950a6f7af72682bce98acedcb77529e1b321ecd2), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11), [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`67f57b3`](https://github.com/hollware/hollware/commit/67f57b3c7aef637f782fe41959a5b92f8b78a8ff), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`6592a95`](https://github.com/hollware/hollware/commit/6592a951956938ea7de70ca61448e2e0ce3a66cd), [`67f57b3`](https://github.com/hollware/hollware/commit/67f57b3c7aef637f782fe41959a5b92f8b78a8ff), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`a6d2e70`](https://github.com/hollware/hollware/commit/a6d2e702dcf8e6feb921deec93dc3410d1b2fcef), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`ad1a924`](https://github.com/hollware/hollware/commit/ad1a9244c5d8f03066fd992ac94b44da44e1b605), [`c23f961`](https://github.com/hollware/hollware/commit/c23f961853b8f57a4a35fb56d8a8c80cc9af24c6), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11), [`6af230a`](https://github.com/hollware/hollware/commit/6af230a8c13d1ed5809a7b8a3069ffe1ebcf06b1), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`5aa3647`](https://github.com/hollware/hollware/commit/5aa3647ba2a1f30883c8aebfdaab5d5d78e7176c)]:
  - @hollware/core@2.2.0

## 2.1.0

### Minor Changes

- [#229](https://github.com/hollware/hollware/pull/229) [`e4416f0`](https://github.com/hollware/hollware/commit/e4416f0cb88df23402aab45d1b629d609413eb14) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware export`, `import` and `promote` take `--content-version <key>` for a collection with versions, with that collection alone: without it they list its versions and stop, and a collection without versions refuses it. An export may name an alias and records the collection and the key it read in `_export.json`; its import writes to that key, also with a new file, and refuses another one. An import of Markdown without an export names the key, never an alias. `promote` reads and writes the same key on both instances, which must have it, and keeps a state of its own per version. Every import reads `describe_site` first.

### Patch Changes

- Updated dependencies [[`f31ae1f`](https://github.com/hollware/hollware/commit/f31ae1f165e7b81b9a4e04c087f53832f3b753b2), [`b25620a`](https://github.com/hollware/hollware/commit/b25620ac4e12ef3e80ec77488dfa9cff6e850de2), [`b6fd59d`](https://github.com/hollware/hollware/commit/b6fd59d318758c68819551342439e550a8351d7b), [`7313856`](https://github.com/hollware/hollware/commit/7313856e3bba0395dd3570d62efa51c4251af897), [`23fd9d6`](https://github.com/hollware/hollware/commit/23fd9d6c98822822f2fe2835a4cd6e1678069d66), [`a9def53`](https://github.com/hollware/hollware/commit/a9def53ff6405427ac630886b661100fbbec50ff), [`d90dd38`](https://github.com/hollware/hollware/commit/d90dd38faef8adbdacdfd71ecea440754016b92b), [`8ad3026`](https://github.com/hollware/hollware/commit/8ad3026332f5690accd188941114da4c810e89e9), [`7cd952a`](https://github.com/hollware/hollware/commit/7cd952a0ff8012a58b54d3b1329036f0aea4c0e4), [`5c78cc0`](https://github.com/hollware/hollware/commit/5c78cc0e604a0c4e2b1f6b263bfff64619ac50a3)]:
  - @hollware/core@2.1.0

## 2.0.0

### Major Changes

- [#212](https://github.com/hollware/hollware/pull/212) [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware 2.0. Every site keeps its content in its SiteStore alone, so `hollware move-site` is gone: a deployment moves its sites with 1.15.x first. A preview opens with the ticket of a link for a session, over the binding or HTTP: the preview token of one entry, its cookie helpers in `@hollware/client`, `@hollware/react` and `@hollware/vue`, and `makePreviewToken`, `verifyPreviewToken` and `PreviewCheck` of `@hollware/core` are gone, and so is the `preview` option of `getEntry` and `resolvePath` over RPC. The options of `getEntry` are `EntryOptions` (`fields`, `sections`, `outline`), those of `listEntries` are `ListOptions` (`where`, `orderBy`), and those of `HollwareOps.ops` are `OpsOptions` (`run`, `parent`, `onBehalfOf`).

### Minor Changes

- [#179](https://github.com/hollware/hollware/pull/179) [`27b5881`](https://github.com/hollware/hollware/commit/27b5881ecf2e528d83f331178a0d9d90d7558dc8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `activate_changeset` puts an approved ChangeSet live, whole, as a release: `{ id, generation, idempotencyKey? }`, for a person of the admin signed in with a passkey with `content:publish`. One batch checks the ChangeSet is still open at the approved generation, the site still at the activation the approval saw and the review still its last decision, then publishes every entry of it (born entries join the site, moves rewrite their descendants and leave redirects), writes a `changeset` release after a `genesis` one when the site had none, and marks the ChangeSet `activated` with its `releaseId` and `activatedAt`. It answers `activated` with the release and the entries whose newer draft of the site it replaced (`replacedDrafts`), or `not_found`, `not_open`, `not_approved`, `void`, `blocked`, `conflict` or `taken`, and writes nothing then. The admin's ChangeSets page puts an approved one live, and `hollware changeset get` prints when one went live.

- [#175](https://github.com/hollware/hollware/pull/175) [`8955214`](https://github.com/hollware/hollware/commit/89552142c148ba0782d4e1c8a12cb372ffd6d1aa) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_changeset` gives `base`: what the site publishes as the ChangeSet was read, as `{ releaseId: null, activationSeq }`. `activationSeq` counts the changes to what the site publishes (a publish, an unpublish, a move and its redirect, an asset, a published entry that joins another translation) and only rises; drafts and ChangeSets never move it. An approval of a ChangeSet will name it, and be void once it moves. `hollware changeset get` prints it.

- [#176](https://github.com/hollware/hollware/pull/176) [`d79ffdb`](https://github.com/hollware/hollware/commit/d79ffdb4d60228b279c366530388aa6d44d3fa7c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `request_review` takes a `changeset`, instead of `id` and `version`: it asks for the review of the ChangeSet at its generation, after its contracts pass. `approve_review` on it answers `approved` and publishes nothing: the approval records the generation, its hash and the activation of what the site publishes, and answers `conflict` when the ChangeSet changed since it was asked. `request_changes` and `reject_review` decide it too, each decision numbered, and abandoning the ChangeSet cancels its pending review. `get_changeset` gives the pending `review` and the `approval`, valid until the ChangeSet or what the site publishes changes, then void with `changed` or `production_moved`. `hollware changeset get` prints the approval.

- [#166](https://github.com/hollware/hollware/pull/166) [`2a9f102`](https://github.com/hollware/hollware/commit/2a9f102bd87cd04c7f6ce4374975fef26c58442b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A ChangeSet has a generation, one more with each change made in it, and `get_changeset` gives the SHA-256 of what it does at that generation: the same changes give the same hash on any runtime. `generationHash` computes it, and `hollware changeset get` prints both.

- [#163](https://github.com/hollware/hollware/pull/163) [`fcdcef8`](https://github.com/hollware/hollware/commit/fcdcef80e81c2ed977dea18f1a1741c829f301ef) Thanks [@sergioazoc](https://github.com/sergioazoc)! - ChangeSets: create_changeset opens one, get_changeset reads it, list_changesets lists them and abandon_changeset drops an open one. The same over the ops binding, `hollware changeset` and a ChangeSets page in the admin. Migration 0048 adds the table changesets.

- [#211](https://github.com/hollware/hollware/pull/211) [`6c261eb`](https://github.com/hollware/hollware/commit/6c261eb06f53d9ab76c4f29b41172e0cadda284c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware export` writes _export.json beside the Markdown, which holds no ids: by file, the entry id, the version and revision exported, `schemaVersion`, the SHA-256 of the file, `fieldHashes` and the sections (none with `--published` or `--assets`). `hollware import` of such a directory into the same site sends nothing for a file as exported, writes an edited one with `update_draft` at the version exported, so its sections keep their ids, and reports an entry the site changed since as `in conflict` without writing over it, with a summary of created, updated, unchanged and in conflict. `--changeset <id>` writes into an open ChangeSet, for a person to review and activate. `create_draft` and `update_draft` carry an `idempotencyKey` derived from their input, so running an import again writes nothing twice.

- [#197](https://github.com/hollware/hollware/pull/197) [`3ed1ab1`](https://github.com/hollware/hollware/commit/3ed1ab18e7ee246fb38e864666784d4a82ea72eb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The content of every site lives in its SiteStore alone: D1 keeps the people, tokens, sign-in, structure history and activity log, and migration 0064 drops the content tables and the columns `store`, `content_version`, `activation_seq` and `release_id` of `sites`. The `SITES` binding is required. A deployment whose D1 still keeps the content of a site refuses the migration and answers every request with 503 `not_migrated`: upgrade to Hollware 1.15.x, run `hollware move-site` for every site, and only then upgrade. `hollware move-site`, the cron that copied a site and the fence of a site that moves are gone.

### Patch Changes

- [#213](https://github.com/hollware/hollware/pull/213) [`9df773b`](https://github.com/hollware/hollware/commit/9df773ba0e9f8924527175c030aca55df5a5bc14) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import` writes back into _export.json the revision each write made, the files it created included, so a directory exported once can be edited and imported again and again with no conflict against its own writes. With `--changeset` it records the revision in the ChangeSet: a second import into it writes on it, and one into the site is in conflict. A file in conflict keeps its entry; the file is replaced by a rename, and kept even when an import stops halfway. An edited file whose revision the site still holds is written at the version the site is at, so a publish since the export is no conflict. An export of another site, or Markdown with no _export.json, gets none.
- Updated dependencies [[`27b5881`](https://github.com/hollware/hollware/commit/27b5881ecf2e528d83f331178a0d9d90d7558dc8), [`8955214`](https://github.com/hollware/hollware/commit/89552142c148ba0782d4e1c8a12cb372ffd6d1aa), [`da0f432`](https://github.com/hollware/hollware/commit/da0f432feb16c10bb87a18b15d20be3483fdb864), [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0), [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0), [`e60c592`](https://github.com/hollware/hollware/commit/e60c592d80f7229798432121af84cd246de68539), [`d79ffdb`](https://github.com/hollware/hollware/commit/d79ffdb4d60228b279c366530388aa6d44d3fa7c), [`a457824`](https://github.com/hollware/hollware/commit/a45782456d392c9cdeafe69b7c57e7f5d66b0391), [`2a9f102`](https://github.com/hollware/hollware/commit/2a9f102bd87cd04c7f6ce4374975fef26c58442b), [`7a9c45d`](https://github.com/hollware/hollware/commit/7a9c45d1a4e1683ca43291b9786d3f2612696651), [`fcdcef8`](https://github.com/hollware/hollware/commit/fcdcef80e81c2ed977dea18f1a1741c829f301ef), [`a98e7ca`](https://github.com/hollware/hollware/commit/a98e7cadf998786bcabd7f4ec95d028d65beeefe), [`ab7fe98`](https://github.com/hollware/hollware/commit/ab7fe98547735188bc40869d8b26870c5b75feb0), [`2c5a07c`](https://github.com/hollware/hollware/commit/2c5a07c44af303681b22d7b64dba1ecb5e5cff99), [`248ce5d`](https://github.com/hollware/hollware/commit/248ce5d70a7605df5c6bcf903aa03593e0fff5ce), [`5ce53d8`](https://github.com/hollware/hollware/commit/5ce53d861f6e12aeb55b6b0de657921e473a1858), [`d2b4b92`](https://github.com/hollware/hollware/commit/d2b4b92953dac78bba239f8a72b15cfb47d42ba1), [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f), [`5b3bb9c`](https://github.com/hollware/hollware/commit/5b3bb9c5b40d7ec759f192e2e014a24e288ed871), [`0e74c92`](https://github.com/hollware/hollware/commit/0e74c921eb03151d455e8ed62d7a41fa2cd2f8f2), [`1cc1d74`](https://github.com/hollware/hollware/commit/1cc1d74ca5f699429dd66f1f50a8988270a9eec1), [`c89eb44`](https://github.com/hollware/hollware/commit/c89eb448fde16278a5bb1e35eaa5c736d780efcf), [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f), [`351ba6c`](https://github.com/hollware/hollware/commit/351ba6cd22b326b8a7d4e72d1b275455993c69b9), [`7b4957a`](https://github.com/hollware/hollware/commit/7b4957a572cdb7e8d3017477d9b8a6aa63f16855), [`6aef803`](https://github.com/hollware/hollware/commit/6aef803a968c6c646ac8fd0307f373874a32f949), [`0e74c92`](https://github.com/hollware/hollware/commit/0e74c921eb03151d455e8ed62d7a41fa2cd2f8f2), [`fb2f98c`](https://github.com/hollware/hollware/commit/fb2f98c669f17310293b173d89545b372f2dbcf1), [`a654a5b`](https://github.com/hollware/hollware/commit/a654a5b6603cd002e3af6cba1d079de372ec27ef), [`a0a397e`](https://github.com/hollware/hollware/commit/a0a397e20aeb81329c6c3db7c07ff09e6b58890f), [`89e67d1`](https://github.com/hollware/hollware/commit/89e67d1d87a9913c5ed836882069cccafd3ec3dd), [`3e8ad79`](https://github.com/hollware/hollware/commit/3e8ad79f55e6c085d7f426c26af9b6bc212b191b), [`4a19791`](https://github.com/hollware/hollware/commit/4a197911bd18cf1abfb984a61a26c2a1281c38cd), [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0), [`1cc1d74`](https://github.com/hollware/hollware/commit/1cc1d74ca5f699429dd66f1f50a8988270a9eec1), [`22364b3`](https://github.com/hollware/hollware/commit/22364b351f2bc573ed98f7c2fc198b9c82d699b0), [`ab5bb37`](https://github.com/hollware/hollware/commit/ab5bb37292c74ebfc650d8c63b59112c6af1fac0), [`3cbb4dd`](https://github.com/hollware/hollware/commit/3cbb4dd0fb807b2c4517a5cb5e1320893414c854)]:
  - @hollware/core@2.0.0

## 1.15.0

### Minor Changes

- [#157](https://github.com/hollware/hollware/pull/157) [`b20be1f`](https://github.com/hollware/hollware/commit/b20be1fe294a742969292cf44cadea67d64267c7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware move-site` moves the content of a site from D1 to its SiteStore: it marks the site as moving, and the cron copies it, checks the copy and switches it within a minute. Run it again to see where the move is. It refuses a project whose Worker binds no SiteStore.

- [#144](https://github.com/hollware/hollware/pull/144) [`11a1a7c`](https://github.com/hollware/hollware/commit/11a1a7c45508dbcc54e137f4b3b6bb1e38967975) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/server` exports `SiteStore`, the Durable Object that holds the content of one site, and `HollwareEnv` gains `SITES`, its namespace. A new project declares both: the starter binds `SITES` to `SiteStore`, makes it a class with SQLite storage in `migrations`, and exports it from `src/worker.ts`. `hollware doctor` reports a project without them, with what to add.

### Patch Changes

- Updated dependencies [[`0e24d52`](https://github.com/hollware/hollware/commit/0e24d52d91294b55eea43773173af9cccbd154a0)]:
  - @hollware/core@1.15.0

## 1.14.0

### Patch Changes

- [#136](https://github.com/hollware/hollware/pull/136) [`46c9fab`](https://github.com/hollware/hollware/commit/46c9fabc910c2e99a783a50ea0b88ad5c5b65369) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Checks an agent can trust, and answers that cost fewer tokens.

  - `validate` checks a file without `id` as a new entry, so a slug or a translation group another entry holds is an error (`unique-slug`, `unique-translation`), as `create_draft` would refuse it; with `id`, as a change to that entry. The admin, the auditor and `hollware import` pass the id.
  - A new always-on contract, `asset-exists`: an `asset:ast_…` reference of the frontmatter or the body that names no asset of the site is an error, with its path and line.
  - `describe_site` lists the contracts every collection has once, in `site.contracts`; a collection's `contracts` holds only its own. With `collection`, it describes that collection alone.
  - `list_entries` and `search` take `fields`, to answer only those fields of each entry's frontmatter.

- Updated dependencies [[`46c9fab`](https://github.com/hollware/hollware/commit/46c9fabc910c2e99a783a50ea0b88ad5c5b65369)]:
  - @hollware/core@1.14.0

## 1.13.4

### Patch Changes

- [`861ca7b`](https://github.com/hollware/hollware/commit/861ca7bedeedab6ef6e331081333f8fd4372a9e8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Dependencies up to date: `@cfworker/json-schema` 4.1.7 in `@hollware/core`, `@cloudflare/workers-oauth-provider` 1.4.0 in `@hollware/server`, and `cross-spawn` 7.1.2 under the `hollware` CLI, past GHSA-ghv9-86vm-4v8m.
- Updated dependencies [[`861ca7b`](https://github.com/hollware/hollware/commit/861ca7bedeedab6ef6e331081333f8fd4372a9e8)]:
  - @hollware/core@1.13.4

## 1.13.3

### Patch Changes

- [#132](https://github.com/hollware/hollware/pull/132) [`6c9f15b`](https://github.com/hollware/hollware/commit/6c9f15b00f2f66543b4399cf4837a2d71d010011) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` builds the project with its `vp` before deploying it. After a `vp build`, wrangler deploys what is in `dist/`, so a deploy after an upgrade of Hollware could put the older version back in production, and miss the public URL and the route that `deploy` writes into `wrangler.jsonc`. If you upgraded and deployed with an earlier `hollware`, deploy again.
- Updated dependencies []:
  - @hollware/core@1.13.3

## 1.13.2

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.13.2

## 1.13.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.13.1

## 1.13.0

### Patch Changes

- Updated dependencies [[`4a9953d`](https://github.com/hollware/hollware/commit/4a9953d4f52a5e598d5989e881132a7b757b2933)]:
  - @hollware/core@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.12.0

## 1.11.0

### Patch Changes

- Updated dependencies [[`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187)]:
  - @hollware/core@1.11.0

## 1.10.1

### Patch Changes

- [#118](https://github.com/hollware/hollware/pull/118) [`6dfebab`](https://github.com/hollware/hollware/commit/6dfebabe6262f44f431222f908930b7e37914fec) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `promote` keeps the tree of a nested collection. It created every entry at the root of the destination, in the order the source listed them, so a child lost its parent, the links to its path broke, and siblings changed places. It now creates parents before their children, creates each entry under the parent it has in the source, and moves an entry the destination holds to the parent and the place among its siblings it has there. The state remembers that place, so an entry that only moved in the source is promoted on the next run, and a dry run names each entry that moves. A published entry that goes under a parent the same run creates waits for the review to publish that parent and moves on the next run; a parent a filter leaves out is promoted when the destination lacks it or holds it unpublished; and a nested collection is read whole on an incremental run, since a move in the source shifts siblings without changing them. A new parent and the entries under it go in the same review, and so do a parent and the entries under it that leave the source, so none waits on a parent another review holds; a tree larger than one review stops promote before it copies an image or writes an entry, and so does a destination that nests the collection less deep than the source; and a JSON dry run gives, for each entry that moves, its parent and position. An entry whose parent waits in a pending review waits for the next run instead of asking for a review the parent's would block, and `--publish` unpublishes the entries under a parent before the parent.
- Updated dependencies []:
  - @hollware/core@1.10.1

## 1.10.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.10.0

## 1.9.0

### Minor Changes

- [#114](https://github.com/hollware/hollware/pull/114) [`143d90e`](https://github.com/hollware/hollware/commit/143d90efb5e27c224be945378a9149f4451d219b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --from notion` takes `--sections headings`, for a root that groups its pages under headings rather than under pages: each page below the root takes the heading above it on the root as its section, a heading inside a callout or a column too, and in a nested collection only those pages carry it. `--skip-root` imports the pages below the root and not the root itself, and points a link to the root at the route of the collection without a slug.

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.9.0

## 1.8.0

### Minor Changes

- [#113](https://github.com/hollware/hollware/pull/113) [`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --from notion` into a nested collection keeps the tree of Notion: each page goes under its parent, the pages below the root at the root, in their order, and links point at the whole path; a page deeper than the collection allows stops the import before anything is written. `hollware import` reads a folder below the locale as the parent of its files, checks that each folder has its entry, and moves an entry that is already there to the parent its folder says. `hollware export` and `hollware backup get` write a nested entry in the folders of its ancestors and the order of siblings in `_order.json`, which an import follows, so an export imports back as the same tree; without that file, the order on the site stays as it is.

### Patch Changes

- Updated dependencies [[`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625)]:
  - @hollware/core@1.8.0

## 1.7.0

### Patch Changes

- [#108](https://github.com/hollware/hollware/pull/108) [`b47357d`](https://github.com/hollware/hollware/commit/b47357da68fbcda24040bc0aac00bf2cd87680a0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware doctor --remote` checks with wrangler that no R2 bucket of the project is open to the internet (no r2.dev URL, no custom domain), and fails when it cannot confirm it. A new project turns on Workers observability (logs).
- Updated dependencies []:
  - @hollware/core@1.7.0

## 1.6.0

### Minor Changes

- [#96](https://github.com/hollware/hollware/pull/96) [`22066b4`](https://github.com/hollware/hollware/commit/22066b4dc9257329fb9caba4179e643ba3acfdf7) Thanks [@fforres](https://github.com/fforres)! - A site takes videos (MP4, WebM) and PDFs besides images, kept as they arrive, up to the new `maxBytes` of its media setting (100 MB by default, up to 5 GB). `PUT /v1/assets?filename=…&alt=…` streams the body of the request to R2 as it arrives, so the size of a file is bounded by that setting and the plan of the zone, not by the memory of the Worker; `upload_asset` streams a URL that declares its `Content-Length` the same way. Assets are served with `Range`, so a video seeks, and a link in Markdown may name an asset: `[the policy](asset:ast_…)`. Images stay at 10 MB, what Cloudflare Images converts. The CLI exports and backs up videos and PDFs with the images.

### Patch Changes

- Updated dependencies [[`22066b4`](https://github.com/hollware/hollware/commit/22066b4dc9257329fb9caba4179e643ba3acfdf7), [`a166b61`](https://github.com/hollware/hollware/commit/a166b61169538916ecb4364c98a337e21066c8b1)]:
  - @hollware/core@1.6.0

## 1.5.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.5.1

## 1.5.0

### Minor Changes

- [#98](https://github.com/hollware/hollware/pull/98) [`9725c1d`](https://github.com/hollware/hollware/commit/9725c1ddb7f4fcb12c8aa1d9a85ebf2a22a2c3b6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Two roles join owner, editor and author: an admin runs the site and its people with every scope of an owner but the new `site:owner`, which names, changes and removes owners, deletes and restores sites, reads backups, purges entries and anonymizes people; a reviewer reads and comments. A site may let reviewers in through `access.autoProvision`.

  Invitations are mailed: with a `send_email` binding `EMAIL` of Cloudflare Email Service and `HOLLWARE_EMAIL_FROM`, an invitation that names an address goes to it in the inviter's language, its link is shown to nobody, and the address of whoever accepts it is verified. Without them, or when the mail fails, the admin shows the link as before. An invitation can be renewed with a new link, an expired one stays listed until it is renewed or revoked, and a second invitation of an address or one of a member is refused.

  Every account of a person has an address. An invitation names one, in the admin, in `POST /v1/admin/invitations` and in `hollware invite --email`, and the account made from it keeps it, verified when Hollware mailed the link or when the person signs in with it through a provider. `hollware init` and `npm create hollware` ask for `--owner-email`.

  A person of this Hollware accepts an invitation to another site with the passkey they have, from the setup page, instead of making a second account. In the admin a reviewer reads entries without an editor, and what a person sees follows their scopes.

  Migration `0032_roles_and_invitations` rebuilds `members`, `invitations` and `auth_challenges`. Tokens of an owner made before it carry no `site:owner`: make a new one for `hollware backup` and the site's deletion.

### Patch Changes

- Updated dependencies [[`9725c1d`](https://github.com/hollware/hollware/commit/9725c1ddb7f4fcb12c8aa1d9a85ebf2a22a2c3b6)]:
  - @hollware/core@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.4.0

## 1.3.0

### Patch Changes

- Updated dependencies [[`ac0553d`](https://github.com/hollware/hollware/commit/ac0553d353d78ecba792d2bbf3731c87a69b52d0)]:
  - @hollware/core@1.3.0

## 1.2.0

### Minor Changes

- [#88](https://github.com/hollware/hollware/pull/88) [`0cfa409`](https://github.com/hollware/hollware/commit/0cfa409f4f2c3f21326f281241e7d7889f018e89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An agent member can hold a lasting personal token, for an agent that hears no events, such as an MCP gateway: `hollware token create --member <usr_…>` and `member` of `POST /v1/admin/tokens`, for an owner only and never over MCP. Its scopes are an author's at most (content:publish and schema:admin are refused with their fix), what it writes is the agent's, and its publish asks for a review. A token expires when asked like Cloudflare's: in days, at a date (`--expires-at`, `expiresAt`) or never. Removing an agent revokes its tokens with its grants; `hollware token list` and `GET /v1/admin/tokens` say whose each token is.

- [#88](https://github.com/hollware/hollware/pull/88) [`0cfa409`](https://github.com/hollware/hollware/commit/0cfa409f4f2c3f21326f281241e7d7889f018e89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --from nuxt-content --public-dir <dir>` uploads the images the pages show by path, `/blog/x.webp` from that folder and `./x.webp` from the folder of the page, in the Markdown or as a value of the frontmatter, once each however many pages show them, and writes `asset:ast_…` in their place. A missing image, or one over 10 MB, stops the import before anything is sent, with how to fix it.

### Patch Changes

- [#88](https://github.com/hollware/hollware/pull/88) [`0cfa409`](https://github.com/hollware/hollware/commit/0cfa409f4f2c3f21326f281241e7d7889f018e89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The CLI trusts the certificates of the system besides Node's, so `import`, `export`, `promote` and every command with `--url` work behind a proxy that inspects TLS, such as Cloudflare WARP or Gateway, instead of failing with `SELF_SIGNED_CERT_IN_CHAIN`.
- Updated dependencies []:
  - @hollware/core@1.2.0

## 1.1.0

### Minor Changes

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Add `hollware agent add|list|remove` to manage the agent members of a site and revoke their grants.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - People sign in through Google, Microsoft, GitHub, any OpenID Connect provider or Cloudflare Access, with passkeys optional. `auth: { providers: [...], passkeys }` in the config lists the providers, each client secret by the name of its Worker secret; a Microsoft tenant must be one directory (`common`, `organizations` and `consumers` are refused). An account signs in by its provider and subject; its verified email links it to the person who has it, accepts an invitation sent to that address, or makes the person a member of a site whose new `access.autoProvision` lets in that address or its domain. An unverified email links nothing. The account page lists the accounts of providers and adds passkeys, and the last passkey goes when an account of a provider signs the person in. An invitation takes an address (`email` of `POST /v1/admin/invitations`, `hollware invite --email`), `hollware init --owner-email` gives the owner theirs, `hollware doctor` says which secret of a provider the local project lacks, and `npm create hollware` takes `--auth <kind>` with its credentials.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --from notion --root <page> --collection <name>` imports a public Notion page and its subpages as drafts of one collection. Each page is an entry, with its title in `title`, the title of its top page below the root in `section` and its place among its siblings in `order` (`--section-field`, `--order-field`); slugs come from the titles in ASCII, numbered when two match, unless `--slug-map` names them. Blocks become Markdown: headings, nested lists, tasks, quotes, code, GFM tables, callouts as `::callout` (or GitHub alerts by their color with `--callouts alerts`), toggles as `::details` (or flat with `--toggles flatten`), videos and embeds as `::embed` when the collection declares it. Images and custom emoji are downloaded at once and uploaded as assets, with the caption as their alt or the title of the page and their place in it. Links to imported pages point at the route of the collection. It checks first that the collection declares the components the pages use; `--id-map` writes the page id of each entry and `--report` what each page lost on the way.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `list_entries` takes `changedSince`, an ISO 8601 time: only the entries changed at or after it, in the same order. `hollware promote --from <url> --to <url>` copies what one Hollware publishes to another (staging to production) as drafts there, in one grouped review that also unpublishes what the source no longer publishes; `--publish` publishes instead. A state file (`.hollware/promote-<from>-<to>.json`) keeps where it stopped, so the next run reads only what changed; an entry changed in the destination since the last promotion is still promoted, with a comment on it in the review that shows the difference. The images the entries show are copied when the destination lacks them. `--dry-run` prints the plan and writes nothing.

### Patch Changes

- Updated dependencies [[`b4d307a`](https://github.com/hollware/hollware/commit/b4d307ace92e54fe19be97b3ce40e8184fe3ccbf), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400)]:
  - @hollware/core@1.1.0

## 1.0.0

### Major Changes

- [#73](https://github.com/hollware/hollware/pull/73) [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The public API of 1.0 loses 54 values that nothing outside their own package used and no page of the docs names: constants, defaults and helpers internal to how Hollware works. Every type stays, as the names of what remains. Code that imported one of them takes the value from what uses it, or asks for it in an issue:

  - `@hollware/agents`: `AGENTS_CLIENT`, `ALLOWED_TOOLS`, `AUDIT_STATE`, `auditDue`, `capped`, `DailyLimitReached`, `DEFAULT_MODEL`, `kvMemory`, `LAST_AUDIT`, `reportOf`, `ROLES`, `slugOf`, `workersAiModel`
  - `@hollware/astro`: `createSource`
  - `@hollware/client`: `isPreviewToken`, `PREVIEW_COOKIE_MAX_AGE`, `previewCookie`
  - `@hollware/core`: `ASSET_SCHEME`, `assetIdIn`, `AUDIT_ACTOR_KINDS`, `AUDIT_OUTCOMES`, `CHUNK_LIMITS`, `componentDefinitionData`, `DEFAULT_AUDIT`, `DEFAULT_BACKUPS`, `DEFAULT_MAX_MARKDOWN_BYTES`, `DEFAULT_MEDIA`, `defineOperation`, `describeContract`, `describedSchemaOf`, `ERROR_CODES`, `IDENTITY_AUDIT_ACTIONS`, `IMAGE_FORMATS`, `listAssets`, `MEDIA_FORMATS`, `PERSONAL_TOKEN_PREFIX`, `PREVIEW_SECRET_MIN_LENGTH`, `PREVIEW_TOKEN_PREFIX`, `PREVIEW_TTL_SECONDS`, `READ_TOKEN_PREFIX`, `routesFor`, `ruleDefinition`, `SITE_KEY_PATTERN`, `sizesOf`, `updateAsset`, `webhookDefinition`, `WORDS_PER_MINUTE`
  - `@hollware/nuxt`: `ROUTES`
  - `@hollware/server`: `defineHandlers`, `MAX_BOUND_PARAMETERS`, `OPERATION_TIMEOUT_MS`, `OUTPUT_CAP_BYTES`
  - `create-hollware`: `USAGE`
  - `hollware`: `createWranglerRunner`

### Minor Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Setting Hollware up from an agent: `hollware init` and `hollware token create` take `--token-file <path>` (mode 0600, refused when the file exists unless `--force`) and print its path instead of the token, and `create-hollware` passes it through. `--json` on `create-hollware`, `init`, `token create`, `invite` and `doctor` prints one JSON object and nothing else. `hollware dev` starts the project's local server, waits for `/health` and stays in the foreground until SIGINT or SIGTERM (`--detach` and `--stop` run it in the background), and `hollware mcp-config` prints the `claude mcp add` line or the JSON block of Claude Code, Cursor and VS Code, which name `HOLLWARE_TOKEN` and never the token. The output of `init` and `create-hollware` says the passkey link is for the admin and an agent starts with the token alone. `GET /v1` answers 200 with the URLs of the OpenAPI document and of `/v1/site`, with no token. `update_site` and `set_collection` answer `conflict` on a stale version with a `message` and a `fix` that say to call `get_structure` again.

- [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware no longer counts page views: a site connects the analytics it already has, and `content_stats` reads them. Connect Cloudflare Web Analytics, PostHog, Plausible or GA4 in the admin (Site, Analytics), with `hollware analytics connect <provider> --credential-file <file>`, or with the new tool `connect_analytics`; the read-only key is tested before it is kept, sealed under `HOLLWARE_SECRET`, and never shown again (`get_analytics`, `disconnect_analytics`).

  To upgrade: remove `beacon` from `hollware` in `nuxt.config`; remove the `analytics_engine_datasets` binding `ANALYTICS` and the variables `HOLLWARE_ANALYTICS_ACCOUNT_ID` and `HOLLWARE_ANALYTICS_DATASET` from the Worker's `wrangler.jsonc`, and delete its secret `HOLLWARE_ANALYTICS_TOKEN` (`wrangler secret delete HOLLWARE_ANALYTICS_TOKEN`); then connect the site's analytics. `POST /events` is gone, and `@hollware/server` no longer exports `AnalyticsWriter` and `PageView`.

- [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Fields Hollware fills itself: a collection's `automaticFields` names them and how, `firstPublished` (the date an entry first went out; a date written wins), `lastModified` (the date of a change published after that), `readingTime` (minutes at 200 words a minute) and `wordCount`. Nobody writes them: they are never required, `describe_site` marks them `readOnly`, and the admin's entry form leaves them out. A site reads them filled (RPC, the read API, `createHollware()`), `get_entry` answers their values as `automatic`, and `hollware export --published` writes them into the frontmatter; the Markdown stored stays what was written. The admin chooses them per field on the page of a collection, and a new blog fills its `date`.

- [#66](https://github.com/hollware/hollware/pull/66) [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` writes a backup as an export would: the entries and site.json, `redirects.json` with the 301s of the entries that moved, and the images of the site in `_assets`, which `hollware import` uploads again. An image whose original the deployment no longer has is named and left out. A new project binds the R2 bucket `BACKUPS`, `<name>-backups`, so its backups live apart from its images, and `hollware doctor` says whether a project has one.

- [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Daily backups of each site to R2: after 03:00 UTC the cron writes `backups/<site>/<date>.json` to the bucket `MEDIA`, with the definition of the site and every entry, its latest Markdown and the published one, and keeps 30 days. `list_backups` (MCP and the admin's Site page) lists them, `GET /v1/backups/<date>` downloads one with `schema:admin`, and `hollware backup list` and `hollware backup get <date> <dir> [--published]` turn one back into the files `hollware import` reads.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project consumes the dead-letter queue of its events, `<name>-events-dlq`, so Hollware keeps the events it gave up on for the admin to send again. `hollware doctor` says when the consumer of the events has no dead-letter queue, or when nothing consumes it. A project made before adds `{ "queue": "<name>-events-dlq" }` to `queues.consumers` in its wrangler.jsonc.

- [`055d933`](https://github.com/hollware/hollware/commit/055d9332daf8cd27117e0a0e5868ffb2c735b1c1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy --url https://cms.example.com` now serves the Worker there: a public URL on a domain of your own (not workers.dev) gets a `custom_domain` route in `wrangler.jsonc` before the first deploy, so Cloudflare makes its DNS record and its certificate, and the Worker is deployed once. A config with routes of its own is left as it is, and deploy says which route is missing.

- [#69](https://github.com/hollware/hollware/pull/69) [`b14218b`](https://github.com/hollware/hollware/commit/b14218bbb905f2d8542af396fb83aeeaaa2f437e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor of the admin writes far fewer revisions. It saves 8 seconds after the last change, and at least once a minute while the typing goes on, instead of a second and a half after each pause; it also saves when the tab is hidden, the page is left or another entry opens, such as a translation. Until then the browser keeps what was typed, so a crash loses nothing: the next time the entry opens, the changes come back with a notice, to keep or discard, and changes kept for an older version are offered rather than applied. Home shows an owner how big the database of the deployment is, against the 500 MB of a D1 database on the Free plan (`GET /v1/admin/database`), and `hollware doctor --remote` says it too.

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images. `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

- [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `media.keepOriginals` (true by default): a site that sets it to `false` keeps only the file it serves and its copies, not the file as it was uploaded, which takes less storage in R2. The download of an original then gives the file served, and `hollware export` names each image by what its bytes are. The admin sets it under Site → Images.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

- [#52](https://github.com/hollware/hollware/pull/52) [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An invitation that waits can be revoked, and its link stops working at once: from People in the admin (`POST /v1/admin/invitations/:id/revoke`), or with `hollware invite revoke <id>` after `hollware invite list`. The activity log records it as `invitation.revoke`.

- [#40](https://github.com/hollware/hollware/pull/40) [`9305e2d`](https://github.com/hollware/hollware/commit/9305e2dc7bb336c97523a05ea79190c2f733b5c6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A personal token expires after 90 days unless its maker asks for other days or for none: `hollware token create` takes `--no-expiry`, the admin's Tokens page has a "Never expires" box, and `POST /v1/admin/tokens` takes `expiresInDays: null`. A read token still never expires unless it is given days.

### Patch Changes

- [`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The same image uploaded to two sites of one deployment is two assets, each with an id of its site and its bytes; with rc.2 the second upload failed with a server error and left its files in R2. Assets uploaded before keep their ids and are found by their bytes. `hollware import` of an export into another site writes the `asset:` references with the ids that site gives.

- [#78](https://github.com/hollware/hollware/pull/78) [`c238a55`](https://github.com/hollware/hollware/commit/c238a5583cdc8eaa63733586951208b824f158cc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` creates the dead-letter queue of the events when it does not exist yet: wrangler creates the other queues, the database, the KV namespace and the buckets of a new project by itself, but stopped the first deploy at a dead-letter queue it does not make. `npm create hollware .` no longer says `cd .`, and the README of `create-hollware` lists every option of `--help`.

- [`28f0198`](https://github.com/hollware/hollware/commit/28f0198a417044d1d67584dcccaa9977bb97f657) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` says why wrangler failed in full, over every line of a wrapped `[ERROR]`, and suggests `wrangler login` only when wrangler's failure is about logging in. Its closing line no longer says the deploy wrote ids into `wrangler.jsonc`: wrangler now binds what it creates to the deployed Worker by name.

- [`20f1fe3`](https://github.com/hollware/hollware/commit/20f1fe3d065d6b8484f1264ea23c41dcf061005b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` of a project deployed before applies the new migrations to the remote database first, while its Worker still serves, and then deploys the new Worker, which so never serves a database without its tables. The starter's README and AGENTS.md say how to upgrade: one version for every package, a project of the new release to compare with, then deploy.

- [`d6ef107`](https://github.com/hollware/hollware/commit/d6ef10750cbd045b20225eb289b3b76859cba61a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project keeps working at localhost after `hollware deploy`: the starter's `vite.config.ts` sets `HOLLWARE_PUBLIC_URL` to `http://localhost:5199` in development (`vp dev`), whatever public URL the deploy wrote into `wrangler.jsonc`, and `hollware dev` waits for the server there. `hollware deploy` writes `worker-configuration.d.ts` again whenever it rewrites `wrangler.jsonc`, so `wrangler types --check` keeps passing.

- [`9e07b1e`](https://github.com/hollware/hollware/commit/9e07b1e893afc0c808ad2cfaff8c5edae91dca3f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware doctor` also checks the cron trigger, the events queue (its producer and its consumer) and the rate limit `HOLLWARE_RATE_LIMIT`, which a project needs for scheduled publications, webhooks and IndexNow, and limits on sign-in.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What a rehearsal of moving a real site into Hollware turned up. A database that lacks the migrations of its release answers a 503 `not_migrated` that names the command to run, instead of a bare 500. `hollware import` shows an unchanged entry with the verdict of this run, not the one kept since it was written, which a change of the site's definition can have made stale. `npm create hollware` prints how to connect an agent once (init's block, which names `HOLLWARE_TOKEN`, never the token), and starts the project with `hollware dev`.
- Updated dependencies [[`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354), [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb), [`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55), [`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85), [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44), [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4), [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7), [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac), [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837), [`1530a5f`](https://github.com/hollware/hollware/commit/1530a5f2a49cc6e47682e123e35a8d45cef4553b), [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda), [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67), [`fe98663`](https://github.com/hollware/hollware/commit/fe98663f342ff4f69ea6e579c9dc28670ded00d7), [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55), [`18aac23`](https://github.com/hollware/hollware/commit/18aac23e3ef8309fb802437d5166094cb4a7eb03), [`4d9b15e`](https://github.com/hollware/hollware/commit/4d9b15ea2d854cbec6f4390d14317b705d56cc45), [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072), [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58), [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`b47f74a`](https://github.com/hollware/hollware/commit/b47f74aefaf518df6cc95b8cf9f33388b488cd22), [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db), [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c), [`9e93f74`](https://github.com/hollware/hollware/commit/9e93f740a5d3c5fd68d16ea43b2ec79853ab1ee6), [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83), [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea), [`d0f43a4`](https://github.com/hollware/hollware/commit/d0f43a433a29618c763a8fde6662f777b4bb00e2), [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260), [`7f6ca95`](https://github.com/hollware/hollware/commit/7f6ca9528c258518065dedb22b3703910ec5e985), [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3), [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3), [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f), [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8), [`ca4225d`](https://github.com/hollware/hollware/commit/ca4225d3d0a04eb59323c89156ed167ec1b4b905), [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2), [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5), [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba), [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f), [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e)]:
  - @hollware/core@1.0.0

## 1.0.0-rc.11

### Patch Changes

- [#78](https://github.com/hollware/hollware/pull/78) [`c238a55`](https://github.com/hollware/hollware/commit/c238a5583cdc8eaa63733586951208b824f158cc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` creates the dead-letter queue of the events when it does not exist yet: wrangler creates the other queues, the database, the KV namespace and the buckets of a new project by itself, but stopped the first deploy at a dead-letter queue it does not make. `npm create hollware .` no longer says `cd .`, and the README of `create-hollware` lists every option of `--help`.
- Updated dependencies []:
  - @hollware/core@1.0.0-rc.11

## 1.0.0-rc.10

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.10

## 1.0.0-rc.9

### Major Changes

- [#73](https://github.com/hollware/hollware/pull/73) [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The public API of 1.0 loses 54 values that nothing outside their own package used and no page of the docs names: constants, defaults and helpers internal to how Hollware works. Every type stays, as the names of what remains. Code that imported one of them takes the value from what uses it, or asks for it in an issue:

  - `@hollware/agents`: `AGENTS_CLIENT`, `ALLOWED_TOOLS`, `AUDIT_STATE`, `auditDue`, `capped`, `DailyLimitReached`, `DEFAULT_MODEL`, `kvMemory`, `LAST_AUDIT`, `reportOf`, `ROLES`, `slugOf`, `workersAiModel`
  - `@hollware/astro`: `createSource`
  - `@hollware/client`: `isPreviewToken`, `PREVIEW_COOKIE_MAX_AGE`, `previewCookie`
  - `@hollware/core`: `ASSET_SCHEME`, `assetIdIn`, `AUDIT_ACTOR_KINDS`, `AUDIT_OUTCOMES`, `CHUNK_LIMITS`, `componentDefinitionData`, `DEFAULT_AUDIT`, `DEFAULT_BACKUPS`, `DEFAULT_MAX_MARKDOWN_BYTES`, `DEFAULT_MEDIA`, `defineOperation`, `describeContract`, `describedSchemaOf`, `ERROR_CODES`, `IDENTITY_AUDIT_ACTIONS`, `IMAGE_FORMATS`, `listAssets`, `MEDIA_FORMATS`, `PERSONAL_TOKEN_PREFIX`, `PREVIEW_SECRET_MIN_LENGTH`, `PREVIEW_TOKEN_PREFIX`, `PREVIEW_TTL_SECONDS`, `READ_TOKEN_PREFIX`, `routesFor`, `ruleDefinition`, `SITE_KEY_PATTERN`, `sizesOf`, `updateAsset`, `webhookDefinition`, `WORDS_PER_MINUTE`
  - `@hollware/nuxt`: `ROUTES`
  - `@hollware/server`: `defineHandlers`, `MAX_BOUND_PARAMETERS`, `OPERATION_TIMEOUT_MS`, `OUTPUT_CAP_BYTES`
  - `create-hollware`: `USAGE`
  - `hollware`: `createWranglerRunner`

### Minor Changes

- [#66](https://github.com/hollware/hollware/pull/66) [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` writes a backup as an export would: the entries and site.json, `redirects.json` with the 301s of the entries that moved, and the images of the site in `_assets`, which `hollware import` uploads again. An image whose original the deployment no longer has is named and left out. A new project binds the R2 bucket `BACKUPS`, `<name>-backups`, so its backups live apart from its images, and `hollware doctor` says whether a project has one.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project consumes the dead-letter queue of its events, `<name>-events-dlq`, so Hollware keeps the events it gave up on for the admin to send again. `hollware doctor` says when the consumer of the events has no dead-letter queue, or when nothing consumes it. A project made before adds `{ "queue": "<name>-events-dlq" }` to `queues.consumers` in its wrangler.jsonc.

- [#69](https://github.com/hollware/hollware/pull/69) [`b14218b`](https://github.com/hollware/hollware/commit/b14218bbb905f2d8542af396fb83aeeaaa2f437e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor of the admin writes far fewer revisions. It saves 8 seconds after the last change, and at least once a minute while the typing goes on, instead of a second and a half after each pause; it also saves when the tab is hidden, the page is left or another entry opens, such as a translation. Until then the browser keeps what was typed, so a crash loses nothing: the next time the entry opens, the changes come back with a notice, to keep or discard, and changes kept for an older version are offered rather than applied. Home shows an owner how big the database of the deployment is, against the 500 MB of a D1 database on the Free plan (`GET /v1/admin/database`), and `hollware doctor --remote` says it too.

- [#52](https://github.com/hollware/hollware/pull/52) [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An invitation that waits can be revoked, and its link stops working at once: from People in the admin (`POST /v1/admin/invitations/:id/revoke`), or with `hollware invite revoke <id>` after `hollware invite list`. The activity log records it as `invitation.revoke`.

- [#40](https://github.com/hollware/hollware/pull/40) [`9305e2d`](https://github.com/hollware/hollware/commit/9305e2dc7bb336c97523a05ea79190c2f733b5c6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A personal token expires after 90 days unless its maker asks for other days or for none: `hollware token create` takes `--no-expiry`, the admin's Tokens page has a "Never expires" box, and `POST /v1/admin/tokens` takes `expiresInDays: null`. A read token still never expires unless it is given days.

### Patch Changes

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.
- Updated dependencies [[`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55), [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4), [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac), [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837), [`fe98663`](https://github.com/hollware/hollware/commit/fe98663f342ff4f69ea6e579c9dc28670ded00d7), [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55), [`18aac23`](https://github.com/hollware/hollware/commit/18aac23e3ef8309fb802437d5166094cb4a7eb03), [`4d9b15e`](https://github.com/hollware/hollware/commit/4d9b15ea2d854cbec6f4390d14317b705d56cc45), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db), [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c), [`7f6ca95`](https://github.com/hollware/hollware/commit/7f6ca9528c258518065dedb22b3703910ec5e985), [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3), [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5), [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba)]:
  - @hollware/core@1.0.0-rc.9

## 1.0.0-rc.8

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.8

## 1.0.0-rc.7

### Minor Changes

- [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware no longer counts page views: a site connects the analytics it already has, and `content_stats` reads them (ADR-040). Connect Cloudflare Web Analytics, PostHog, Plausible or GA4 in the admin (Site, Analytics), with `hollware analytics connect <provider> --credential-file <file>`, or with the new tool `connect_analytics`; the read-only key is tested before it is kept, sealed under `HOLLWARE_SECRET`, and never shown again (`get_analytics`, `disconnect_analytics`).

  To upgrade: remove `beacon` from `hollware` in `nuxt.config`; remove the `analytics_engine_datasets` binding `ANALYTICS` and the variables `HOLLWARE_ANALYTICS_ACCOUNT_ID` and `HOLLWARE_ANALYTICS_DATASET` from the Worker's `wrangler.jsonc`, and delete its secret `HOLLWARE_ANALYTICS_TOKEN` (`wrangler secret delete HOLLWARE_ANALYTICS_TOKEN`); then connect the site's analytics. `POST /events` is gone, and `@hollware/server` no longer exports `AnalyticsWriter` and `PageView`.

### Patch Changes

- Updated dependencies [[`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb)]:
  - @hollware/core@1.0.0-rc.7

## 1.0.0-rc.6

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.6

## 1.0.0-rc.5

### Patch Changes

- Updated dependencies [[`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072)]:
  - @hollware/core@1.0.0-rc.5

## 1.0.0-rc.4

### Patch Changes

- Updated dependencies [[`9e93f74`](https://github.com/hollware/hollware/commit/9e93f740a5d3c5fd68d16ea43b2ec79853ab1ee6)]:
  - @hollware/core@1.0.0-rc.4

## 1.0.0-rc.3

### Minor Changes

- [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Fields Hollware fills itself: a collection's `automaticFields` names them and how, `firstPublished` (the date an entry first went out; a date written wins), `lastModified` (the date of a change published after that), `readingTime` (minutes at 200 words a minute) and `wordCount`. Nobody writes them: they are never required, `describe_site` marks them `readOnly`, and the admin's entry form leaves them out. A site reads them filled (RPC, the read API, `createHollware()`), `get_entry` answers their values as `automatic`, and `hollware export --published` writes them into the frontmatter; the Markdown stored stays what was written. The admin chooses them per field on the page of a collection, and a new blog fills its `date`.

- [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Daily backups of each site to R2: after 03:00 UTC the cron writes `backups/<site>/<date>.json` to the bucket `MEDIA`, with the definition of the site and every entry, its latest Markdown and the published one, and keeps 30 days. `list_backups` (MCP and the admin's Site page) lists them, `GET /v1/backups/<date>` downloads one with `schema:admin`, and `hollware backup list` and `hollware backup get <date> <dir> [--published]` turn one back into the files `hollware import` reads.

- [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `media.keepOriginals` (true by default): a site that sets it to `false` keeps only the file it serves and its copies, not the file as it was uploaded, which takes less storage in R2. The download of an original then gives the file served, and `hollware export` names each image by what its bytes are. The admin sets it under Site → Images.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

### Patch Changes

- [`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The same image uploaded to two sites of one deployment is two assets, each with an id of its site and its bytes; with rc.2 the second upload failed with a server error and left its files in R2. Assets uploaded before keep their ids and are found by their bytes. `hollware import` of an export into another site writes the `asset:` references with the ids that site gives.

- [`20f1fe3`](https://github.com/hollware/hollware/commit/20f1fe3d065d6b8484f1264ea23c41dcf061005b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` of a project deployed before applies the new migrations to the remote database first, while its Worker still serves, and then deploys the new Worker, which so never serves a database without its tables. The starter's README and AGENTS.md say how to upgrade: one version for every package, a project of the new release to compare with, then deploy.

- [`9e07b1e`](https://github.com/hollware/hollware/commit/9e07b1e893afc0c808ad2cfaff8c5edae91dca3f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware doctor` also checks the cron trigger, the events queue (its producer and its consumer) and the rate limit `HOLLWARE_RATE_LIMIT`, which a project needs for scheduled publications, webhooks and IndexNow, and limits on sign-in.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.
- Updated dependencies [[`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85), [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44), [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7), [`1530a5f`](https://github.com/hollware/hollware/commit/1530a5f2a49cc6e47682e123e35a8d45cef4553b), [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda), [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67), [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3), [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619), [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83), [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea), [`d0f43a4`](https://github.com/hollware/hollware/commit/d0f43a433a29618c763a8fde6662f777b4bb00e2), [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260), [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3), [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f), [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8), [`ca4225d`](https://github.com/hollware/hollware/commit/ca4225d3d0a04eb59323c89156ed167ec1b4b905), [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2), [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f)]:
  - @hollware/core@1.0.0-rc.3

## 1.0.0-rc.2

### Minor Changes

- [`055d933`](https://github.com/hollware/hollware/commit/055d9332daf8cd27117e0a0e5868ffb2c735b1c1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy --url https://cms.example.com` now serves the Worker there: a public URL on a domain of your own (not workers.dev) gets a `custom_domain` route in `wrangler.jsonc` before the first deploy, so Cloudflare makes its DNS record and its certificate, and the Worker is deployed once. A config with routes of its own is left as it is, and deploy says which route is missing.

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images (ADR-038). `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

### Patch Changes

- [`28f0198`](https://github.com/hollware/hollware/commit/28f0198a417044d1d67584dcccaa9977bb97f657) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` says why wrangler failed in full, over every line of a wrapped `[ERROR]`, and suggests `wrangler login` only when wrangler's failure is about logging in. Its closing line no longer says the deploy wrote ids into `wrangler.jsonc`: wrangler now binds what it creates to the deployed Worker by name.

- [`d6ef107`](https://github.com/hollware/hollware/commit/d6ef10750cbd045b20225eb289b3b76859cba61a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project keeps working at localhost after `hollware deploy`: the starter's `vite.config.ts` sets `HOLLWARE_PUBLIC_URL` to `http://localhost:5199` in development (`vp dev`), whatever public URL the deploy wrote into `wrangler.jsonc`, and `hollware dev` waits for the server there. `hollware deploy` writes `worker-configuration.d.ts` again whenever it rewrites `wrangler.jsonc`, so `wrangler types --check` keeps passing.
- Updated dependencies [[`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58), [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e)]:
  - @hollware/core@1.0.0-rc.2

## 1.0.0-rc.1

### Minor Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Setting Hollware up from an agent: `hollware init` and `hollware token create` take `--token-file <path>` (mode 0600, refused when the file exists unless `--force`) and print its path instead of the token, and `create-hollware` passes it through. `--json` on `create-hollware`, `init`, `token create`, `invite` and `doctor` prints one JSON object and nothing else. `hollware dev` starts the project's local server, waits for `/health` and stays in the foreground until SIGINT or SIGTERM (`--detach` and `--stop` run it in the background), and `hollware mcp-config` prints the `claude mcp add` line or the JSON block of Claude Code, Cursor and VS Code, which name `HOLLWARE_TOKEN` and never the token. The output of `init` and `create-hollware` says the passkey link is for the admin and an agent starts with the token alone. `GET /v1` answers 200 with the URLs of the OpenAPI document and of `/v1/site`, with no token. `update_site` and `set_collection` answer `conflict` on a stale version with a `message` and a `fix` that say to call `get_structure` again.

### Patch Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What a rehearsal of moving a real site into Hollware turned up. A database that lacks the migrations of its release answers a 503 `not_migrated` that names the command to run, instead of a bare 500. `hollware import` shows an unchanged entry with the verdict of this run, not the one kept since it was written, which a change of the site's definition can have made stale. `npm create hollware` prints how to connect an agent once (init's block, which names `HOLLWARE_TOKEN`, never the token), and starts the project with `hollware dev`.
- Updated dependencies [[`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354)]:
  - @hollware/core@1.0.0-rc.1

## 1.0.0-rc.0

### Patch Changes

- Updated dependencies [[`b47f74a`](https://github.com/hollware/hollware/commit/b47f74aefaf518df6cc95b8cf9f33388b488cd22)]:
  - @hollware/core@1.0.0-rc.0

## 0.11.0

### Minor Changes

- [`069c95f`](https://github.com/hollware/hollware/commit/069c95f1e940ea4f9ac013cac3a69d5ad5d7732d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An activity log of who did what (ADR-037). Every operation that is not a read, every change of tokens, people and invitations in the admin, sign-in and sign-out, an invitation accepted, an app allowed or revoked, and each scheduled publication write a line: who did it as Hollware verified it (a person, a token, an app, or the deployment), what the client declared apart, the action, its target and its outcome, refusals of a scope included. The log is append-only in D1 (migration `0016_audit_log`). Owners read it on the admin's Activity page and download it as CSV.

  The owner decides what it keeps, in the site's `audit`: `ipAddresses` is `off` by default (`hashed` keeps an HMAC of each address keyed by the site, never the address), and `retentionDays` is `null` by default (forever), or 30 to 3650 days. `hollware init` and `npm create hollware` take `--ip-addresses` and `--audit-retention-days`.

- [`3893d8e`](https://github.com/hollware/hollware/commit/3893d8e6b2d66ceb429cc24dbad51a5a2191dd89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A token's expiry is the person's choice: `hollware token create` and the admin's Tokens page make a token that never expires when no days are given, and one that expires in the days given (1 to 365) otherwise. Revoking it ends it at once.

### Patch Changes

- [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Security fixes from the threat model:

  - `verifyWebhook` takes `isNew(eventId)`. Given it, a webhook replayed within the tolerance is refused, by the id of its signed body (T-67).
  - The renderer reads a URL bound to the frontmatter (`:href="frontmatter.url"`) under its own rules instead of leaving it to `@comark/html`, which let a `data:image/svg+xml` link through (T-59).
  - An invitation link carries its secret in the fragment (`/setup#invitation=…`), which no request log holds. Older links still work (T-55).
  - Sign-in requires user verification explicitly. A counter that went back, or an assertion from another origin, is a refused passkey, not a server error (T-52, T-53).
  - The admin shows the preview of a draft in a sandboxed frame. Nothing it renders can run, reach the admin or draw over it (T-60).

- Updated dependencies [[`069c95f`](https://github.com/hollware/hollware/commit/069c95f1e940ea4f9ac013cac3a69d5ad5d7732d), [`304e18d`](https://github.com/hollware/hollware/commit/304e18d68482c88db6987e2453bcfa0b75467595), [`ead05f6`](https://github.com/hollware/hollware/commit/ead05f60b7240ede34e78a9f2694a238ac8932a6), [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f)]:
  - @hollware/core@0.11.0

## 0.10.0

### Minor Changes

- [`2d70e42`](https://github.com/hollware/hollware/commit/2d70e428142983d3859dbc68450dfa9510baabc2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware export <directory>` writes the entries of a site over MCP as `<collection>/<locale>/<slug>.md`, byte for byte as Hollware keeps them, so that `hollware import` takes them back unchanged, with `--published`, `--collection`, `--locale`, `--site` and `--dry-run`.

- [`2d70e42`](https://github.com/hollware/hollware/commit/2d70e428142983d3859dbc68450dfa9510baabc2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --from nuxt-content` moves a Nuxt Content site to Hollware: the pages of its `content/` routed as Nuxt Content routes them, their Markdown kept, a `title` from their first heading when they have none, and with `--locale-dirs` their locale from the first folder and their translations tied in a group.

### Patch Changes

- Updated dependencies [[`eb4df6d`](https://github.com/hollware/hollware/commit/eb4df6dd3a8eafc7b04266478a2f0950adea0bbc), [`6a8e7b5`](https://github.com/hollware/hollware/commit/6a8e7b57f894722d808f1708b353884ad2f0a6d7), [`ad56b86`](https://github.com/hollware/hollware/commit/ad56b8656041396926ab9b1de602cf15519a5f38), [`75341bf`](https://github.com/hollware/hollware/commit/75341bf1134084e2ac8b316a661ee46fe863b1ca)]:
  - @hollware/core@0.10.0

## 0.9.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@0.9.1

## 0.9.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@0.9.0

## 0.8.0

### Minor Changes

- [`eaa743d`](https://github.com/hollware/hollware/commit/eaa743d4f6a6cb7ec5977f73379e6f414f43403f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project has no `hollware.config.ts` (ADR-033): the starter's Worker is `createHollware()`, and `hollware init` gives the site its first definition from a preset, `--preset blog|docs|empty` (blog by default) in `--locales` (en by default), which `create-hollware` takes too and hands to it. A project that still has a config keeps it: `init` writes no definition there, and the Worker moves the config into the database on its first request. The presets live in `@hollware/core` (`sitePreset`, `collectionPreset`), shared by the CLI and the admin. The fixes Hollware gives point at the admin and the operations instead of a config file.

- [`286149b`](https://github.com/hollware/hollware/commit/286149b7106adb84b5ee02b0433dc780b50be6e3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Webhooks need no Worker secret of their own (ADR-033): one that names none is signed with a secret Hollware makes with the new operation `make_webhook_secret`, answers once, and keeps sealed in D1 (migration `0012_site_secrets`) under `HOLLWARE_SECRET`, which `hollware deploy` now makes when the Worker has none. The admin's Site adds and removes webhooks and makes their secrets. A site in the trash keeps its rows until it is restored.

### Patch Changes

- Updated dependencies [[`501174a`](https://github.com/hollware/hollware/commit/501174a4b9cd7e0a5191fa587c09e39f71ff3bd7), [`eaa743d`](https://github.com/hollware/hollware/commit/eaa743d4f6a6cb7ec5977f73379e6f414f43403f), [`f2f2c3d`](https://github.com/hollware/hollware/commit/f2f2c3d6ac6123d26bc1bc0d2b668b61d42afd9d), [`d1ea96e`](https://github.com/hollware/hollware/commit/d1ea96e61df8a7b58e0a9b5e76b85abdddc78a7a), [`3f3cb16`](https://github.com/hollware/hollware/commit/3f3cb16b9779defecc14c95b6607989a3dd22367), [`286149b`](https://github.com/hollware/hollware/commit/286149b7106adb84b5ee02b0433dc780b50be6e3)]:
  - @hollware/core@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [[`e43c814`](https://github.com/hollware/hollware/commit/e43c81420272ed1a0835ec681df11ac4cc259539)]:
  - @hollware/core@0.7.0

## 0.6.0

### Patch Changes

- [`03df44d`](https://github.com/hollware/hollware/commit/03df44d3ff8a24a3b285645f137cd973ff9e1b9c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The agents fit the Workers free plan: Hollware's cron wakes them every ten minutes over an `AGENTS` service binding to their `run` entrypoint, so they need no cron trigger of their own (five per account), and each run is one agent in turn, within the fifty calls a free run may make (the translator reads each locale in one listing, the reviewer takes eight reviews a run, the auditor checks a dozen entries a run and writes its report from them once a week). Their requests carry the Host of Hollware's public URL, which a service binding does not set. `hollware migrate --remote` takes a Time Travel bookmark of a database D1 cannot export, as any database with the full-text index of 0.5 is, instead of stopping.
- Updated dependencies [[`30339e0`](https://github.com/hollware/hollware/commit/30339e000c290ddbceab88161be35ef071ccbe0e), [`059ecdf`](https://github.com/hollware/hollware/commit/059ecdffdd9d4394918dd594cf855898bf34b6d1)]:
  - @hollware/core@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [[`02b2fe2`](https://github.com/hollware/hollware/commit/02b2fe2afc509bb3fb6a0f0110d1002b50953e26), [`0712311`](https://github.com/hollware/hollware/commit/071231163dbf2bb7f5e3368466c5ed0ea5a3c20c), [`310b3ab`](https://github.com/hollware/hollware/commit/310b3abbadfe303be1c90e4c5009ef99bc08c8e1), [`b84107c`](https://github.com/hollware/hollware/commit/b84107c9d0dd0d60d9521c7314a030cf4ab0cc67)]:
  - @hollware/core@0.5.0

## 0.4.0

### Minor Changes

- [`2b76bb0`](https://github.com/hollware/hollware/commit/2b76bb01979986c7f9ec8bb2b2080bad7c252fcd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `npm create hollware <dir>` makes a project: the starter, every Hollware package at its own version, `git init`, the install, the local migrations, and the site with its owner and a first token, then the `claude mcp add` line for it. `hollware deploy` deploys to Cloudflare, creating the D1 database, the KV namespace and the queues on the first run and setting the public URL of the Worker, and migrates the remote database. `hollware doctor` checks a project and says what to fix. `hollware migrate --remote` takes no backup of a database that has none of the migrations yet.

- [`43333d3`](https://github.com/hollware/hollware/commit/43333d309843e464c47b20412d2d1d05738c835a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A deployment serves every site of its config (ADR-027). A personal token, an OAuth grant and an RPC call each act on the one site they name; a person has one passkey and one session for the deployment, with a role per site. The consent page asks which site when the person is in several, the admin switches sites (`GET /v1/admin/me`), and `hollware init --site <key>` on a database with an owner adds the site to that owner. Migration `0006_people_across_sites.sql` drops `site_id` from passkeys, sessions and sign-in challenges.

- [`a7b5f26`](https://github.com/hollware/hollware/commit/a7b5f261d08bf8b58e3dc98ee0a7148de71d394b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Read tokens and CORS for the read API (ADR-028). A read token (`hw_read_`) reads the published content of one site over `GET /v1/…` and is refused everywhere else; make one with `hollware token create --read` or in the admin. A site lists the origins of its pages in `cors.origins`, and those pages may read it from the browser. Migration `0007_read_tokens.sql` adds the `kind` of a token.

### Patch Changes

- [`6109c83`](https://github.com/hollware/hollware/commit/6109c832f1a789d856f8c5af13674b92aff08606) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --publish` with a token without `content:publish` asks for a review of each entry: the server refuses a group from it, and the import then sends each entry on its own.
- Updated dependencies [[`43333d3`](https://github.com/hollware/hollware/commit/43333d309843e464c47b20412d2d1d05738c835a), [`a7b5f26`](https://github.com/hollware/hollware/commit/a7b5f261d08bf8b58e3dc98ee0a7148de71d394b)]:
  - @hollware/core@0.4.0

## 0.3.0

### Minor Changes

- [`88b921f`](https://github.com/hollware/hollware/commit/88b921fac97aca124cadbe171d4d422d4e318e93) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware import --publish` publishes what it imported as one group (in groups of 100), so entries that link to each other are published together; an entry that stops the group is reported and left out, and the rest is published. The CLI also reads wrangler's JSON past a warning printed before it, which made `hollware init` lose its token. `publish` with a group names the entry that has a warning to acknowledge in `failedEntry`.

- [`736214b`](https://github.com/hollware/hollware/commit/736214b5f8656113a5f52f46e96c328da4ab819e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Passkeys, invitations and sessions for the admin. The server adds migration `0004_identity.sql` and the `/setup` and `/signin` pages; a person's role in a site is their row of the new `members` table, `owner`, `editor` or `author` (every person with a token becomes a member of its site, a `reviewer` of v0.2 an `author`). `hollware init` prints the owner's link to set up a passkey, and `hollware invite --role editor|author` invites a person.

- [`ee1786b`](https://github.com/hollware/hollware/commit/ee1786be92bf76ff3ef7583763eb4400070dd096) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware invite --owner` prints a setup link for the owner of the site, to set up a passkey: on a deployment made before the admin existed, or on a new device.

- [`777ce1d`](https://github.com/hollware/hollware/commit/777ce1dee559ffa13ad576ab2f60d485097f104b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reviews. `publish` needs `content:write`: without `content:publish` it runs the same checks and answers `pending_review`, and a person who may publish answers with the new operations `approve_review`, which publishes the revision in their name, or `request_changes`, with a note; `list_reviews` lists them. A new revision of the entry cancels its pending review. The server adds migration `0005_reviews.sql`. `hollware import --publish` reports `pending_review` for an entry that a token without `content:publish` asked to publish. A schedule made through OAuth now publishes as that client.

### Patch Changes

- Updated dependencies [[`bf0d98c`](https://github.com/hollware/hollware/commit/bf0d98cf151ddb7ae4167ffa43e92cdd2a1709ae), [`2580f76`](https://github.com/hollware/hollware/commit/2580f7658f82a534624b7343b1f1d55e121f6b19), [`30479f5`](https://github.com/hollware/hollware/commit/30479f5402b29b934ce5bc06c8f3d2af3cf1bfdf), [`777ce1d`](https://github.com/hollware/hollware/commit/777ce1dee559ffa13ad576ab2f60d485097f104b)]:
  - @hollware/core@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [[`705aabf`](https://github.com/hollware/hollware/commit/705aabf95c83ef7ddb2b2c0b2b633a25f03dabe4), [`24faa62`](https://github.com/hollware/hollware/commit/24faa62acd99f961885adb76fe05813df1d9adcb), [`58b2bb1`](https://github.com/hollware/hollware/commit/58b2bb135ab37f295c4043331f914ba2d3bd78f8)]:
  - @hollware/core@0.2.0

## 0.1.0

### Minor Changes

- [`1660281`](https://github.com/hollware/hollware/commit/1660281f9ea7e048060c4f65801caff9f92ba29a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - v0.1, the core: an agent writes and publishes Markdown over MCP, contracts check every write, and a site reads what is published over a service binding.

  - `@hollware/core`: the config (`defineConfig`, `defineCollection`, `defineComponent`), the contracts and their opt-in factories, the nine operation specs and the Markdown pipeline on Comark.
  - `@hollware/server`: `createHollware(config)`, the Worker with the MCP endpoint behind personal tokens and the read-only `Hollware` entrypoint for sites, and the D1 migrations.
  - `hollware`: the CLI's `init`, `migrate`, `token` and `import`.

### Patch Changes

- Updated dependencies [[`1660281`](https://github.com/hollware/hollware/commit/1660281f9ea7e048060c4f65801caff9f92ba29a)]:
  - @hollware/core@0.1.0

## 0.0.2

### Patch Changes

- [`d834e1e`](https://github.com/hollware/hollware/commit/d834e1e6cff6d04795842f0d847af64067f104af) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Releases now ship from the `release` branch and are published directly from CI with provenance, after the maintainer approves the `npm` environment (ADR-015). The packages themselves are unchanged.

## 0.0.1

### Patch Changes

- [`622b862`](https://github.com/hollware/hollware/commit/622b8621227246aec6425471de2b257516cea3e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - First release: the package skeletons. Nothing is usable yet; this release proves the publishing pipeline end to end.
