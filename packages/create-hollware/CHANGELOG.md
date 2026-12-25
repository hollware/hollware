# create-hollware

## 3.0.4

No changes in this release.

## 3.0.3

No changes in this release.

## 3.0.2

No changes in this release.

## 3.0.1

Upgrading from 2.5.1, the last published release: 3.0.1 also ships everything in the 3.0.0 section of this package's CHANGELOG.md, a major version that was never published on its own. Move every package of Hollware together, and follow https://hollware.com/docs/upgrade/ for a project configured by `wrangler.jsonc`.

## 3.0.0

### Major Changes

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

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Update Comark to 0.10.1. The reparse rebuilds every stored document once, because the Comark version changed.

  Existing projects build their Worker with `hollware()` of `hollware/vite`, which merges no chunks that import each other: without it a build can mix Comark with Hollware's modules in such chunks, and the Worker then answers 500.

  What readers can see:

  - An image written without alt text (`![](/a.png)`) renders with `alt=""`.
  - A tight list item that holds a nested list renders its words without a `<p>`.
  - Text after a `{` that is never closed stays in the paragraph, and is no longer reported as an attribute.
  - The renderers drop an `as` that is not a plain tag name. A component bound to `props` gets `key` as a string in Vue and Nuxt, and no `key` in React.

  Frontmatter still ends at the first line that starts with `---`, as before, so stored files read the same. The Markdown write path loads `comark/core` without Comark's default plugins, so the Worker is 4.3 KiB smaller and a write uses less CPU. `@hollware/vue` and `@hollware/nuxt` no longer declare `comark`, which they never imported.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware/vite` exports `hollware()`, the Vite plugin that builds a Hollware Worker as Hollware measures it: the MCP SDK's JSON Schema validator and OpenTelemetry API answered by `@hollware/server/mcp-shims` and `@hollware/server/otel-shims`, the tables of Markdown by `@hollware/server/entity-shims` and `@hollware/server/unicode-shims`, minified, one startup chunk named by its hash, and `hollwareChunks()` after it, which puts the RPC reads and the previews in chunks of their own and merges the other lazy chunks up to 96 KiB only where no two chunks import each other.

  New projects have it. An existing project edits `vite.config.ts` once, and then takes later changes to how the Worker is built with the package:

  - add `import { hollware } from 'hollware/vite'`, and `hollware()` after `cloudflare(…)` in `plugins`, in place of `hollwareChunks()` if the project has it;
  - keep `root: import.meta.dirname`, or add it: the lazy chunks are named from the Vite root;
  - remove the `resolve` block (the `@modelcontextprotocol/server/_shims` and `@opentelemetry/api` aliases), the `build` block (`minify` and `rolldownOptions`) and the `fileURLToPath` import;
  - keep `hollware` in `devDependencies`, as the starter has it.

### Patch Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/server/entity-shims` holds the 2,125 HTML character references that the Markdown parser reads from `character-entities`, packed by code point, with the same names and the same text. `hollware()` of `hollware/vite` aliases `character-entities` to it, about 5 KiB less gzipped in the Worker. `@hollware/server/unicode-shims` does the same with the Unicode categories it reads from `uc.micro`, the same regular expressions, about 1 KiB less.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/server/otel-shims` answers the OpenTelemetry API that the MCP SDK imports since 2.5 and uses only with `openTelemetry: true`, which Hollware never sets. `hollware()` of `hollware/vite` aliases `@opentelemetry/api` to it, 2.7 KiB less gzipped.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware doctor`, `create-hollware` and the problems of a site's definition name the Worker in the `wrangler secret put` they suggest (`--name`): wrangler finds no name in a project configured by `cloudflare.config.ts`.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - New projects pin Wrangler 4.176.2, `@cloudflare/vitest-plugin` 1.13.2, TypeScript 7.1.2 and Vite+ 1.11.1.

## 2.5.1

Upgrading from 2.4.1, the last published release: 2.5.1 also ships everything in the 2.5.0 section of this package's CHANGELOG.md, which was never published on its own (signing out everywhere from the admin, bounded tokens, and the `hollware/vite` plugin).

No changes in this release.

## 2.5.0

Not published to npm; its changes ship in 2.5.1.

No changes in this release.

## 2.4.1

### Patch Changes

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Keep RPC reads separate from write handlers and merge small lazy chunks to reduce the Worker upload. Existing projects can copy the starter's `build` configuration into Vite.

  Group preview code separately and keep menu and block queries with public reads.

## 2.4.0

### Patch Changes

- [#300](https://github.com/hollware/hollware/pull/300) [`ab418e8`](https://github.com/hollware/hollware/commit/ab418e8985302ff82dfcc3fd018a276753c640b8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/server/mcp-shims` gives the MCP SDK its JSON Schema validator on the one copy of `@cfworker/json-schema` that Hollware already loads, instead of the copy the SDK carries inside it. A new project aliases it in `vite.config.ts`; add its `resolve`, and the `import { fileURLToPath } from 'node:url'` it needs, to yours to upload about 6 KiB less, gzipped.

## 2.3.1

### Patch Changes

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project names the chunks of its Worker by their hash, about 4 KiB less gzipped than the names that list their modules.

## 2.3.0

### Patch Changes

- [#284](https://github.com/hollware/hollware/pull/284) [`e838801`](https://github.com/hollware/hollware/commit/e8388018f2d2f516f61fe496cba63e5e4f041629) Thanks [@sergioazoc](https://github.com/sergioazoc)! - New projects build with `@cloudflare/vite-plugin` 1.72.3.

- [#281](https://github.com/hollware/hollware/pull/281) [`3624b0a`](https://github.com/hollware/hollware/commit/3624b0ae0ebad55b81f3d8ff6ddff9fa4428e12f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The dependencies are the latest of 2026-12-18: hono 5.0.3, the stable 5.0, with its fixes of a trailing slash that skipped middleware and of a validator that read no body under a repeated `Content-Type`; `@simplewebauthn/server` 14.2.1, `@levischuck/tiny-cbor` 0.4.2 with bounds checks, `@cloudflare/workers-oauth-provider` 1.4.2 and `@cfworker/json-schema` 4.1.9. The starter builds its Worker with a second `codeSplitting` group that merges the lazy chunks the same entries load, up to 16 KiB, about 12 KiB less in all; a project copies the `build` block of its `vite.config.ts` to have it.

- [#279](https://github.com/hollware/hollware/pull/279) [`f7534ec`](https://github.com/hollware/hollware/commit/f7534ec3944c85b78ddb12f4ecacd0b89bc74ad2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project builds the modules its Worker imports at startup into one chunk. On the playground that is 14 KiB less gzipped in all, and 12 KiB less gzipped in the modules a cold start imports. A project you already have takes the same `build.rolldownOptions` in its `vite.config.ts`.

## 2.2.2

No changes in this release.

## 2.2.1

No changes in this release.

## 2.2.0

No changes in this release.

## 2.1.0

No changes in this release.

## 2.0.0

### Minor Changes

- [#169](https://github.com/hollware/hollware/pull/169) [`ab7fe98`](https://github.com/hollware/hollware/commit/ab7fe98547735188bc40869d8b26870c5b75feb0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - preview_changeset makes a link to the site as an open ChangeSet would make it. The link opens once, on the url of the site, and gives a session that the new `HollwarePreview` entrypoint reads the candidate with, until the ChangeSet changes or an hour passes.

## 1.15.0

### Minor Changes

- [#144](https://github.com/hollware/hollware/pull/144) [`11a1a7c`](https://github.com/hollware/hollware/commit/11a1a7c45508dbcc54e137f4b3b6bb1e38967975) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/server` exports `SiteStore`, the Durable Object that holds the content of one site, and `HollwareEnv` gains `SITES`, its namespace. A new project declares both: the starter binds `SITES` to `SiteStore`, makes it a class with SQLite storage in `migrations`, and exports it from `src/worker.ts`. `hollware doctor` reports a project without them, with what to add.

## 1.14.0

No changes in this release.

## 1.13.4

No changes in this release.

## 1.13.3

No changes in this release.

## 1.13.2

No changes in this release.

## 1.13.1

No changes in this release.

## 1.13.0

No changes in this release.

## 1.12.0

No changes in this release.

## 1.11.0

No changes in this release.

## 1.10.1

No changes in this release.

## 1.10.0

No changes in this release.

## 1.9.0

No changes in this release.

## 1.8.0

No changes in this release.

## 1.7.0

### Patch Changes

- [#108](https://github.com/hollware/hollware/pull/108) [`b47357d`](https://github.com/hollware/hollware/commit/b47357da68fbcda24040bc0aac00bf2cd87680a0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware doctor --remote` checks with wrangler that no R2 bucket of the project is open to the internet (no r2.dev URL, no custom domain), and fails when it cannot confirm it. A new project turns on Workers observability (logs).

## 1.6.0

No changes in this release.

## 1.5.1

No changes in this release.

## 1.5.0

### Minor Changes

- [#98](https://github.com/hollware/hollware/pull/98) [`9725c1d`](https://github.com/hollware/hollware/commit/9725c1ddb7f4fcb12c8aa1d9a85ebf2a22a2c3b6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Two roles join owner, editor and author: an admin runs the site and its people with every scope of an owner but the new `site:owner`, which names, changes and removes owners, deletes and restores sites, reads backups, purges entries and anonymizes people; a reviewer reads and comments. A site may let reviewers in through `access.autoProvision`.

  Invitations are mailed: with a `send_email` binding `EMAIL` of Cloudflare Email Service and `HOLLWARE_EMAIL_FROM`, an invitation that names an address goes to it in the inviter's language, its link is shown to nobody, and the address of whoever accepts it is verified. Without them, or when the mail fails, the admin shows the link as before. An invitation can be renewed with a new link, an expired one stays listed until it is renewed or revoked, and a second invitation of an address or one of a member is refused.

  Every account of a person has an address. An invitation names one, in the admin, in `POST /v1/admin/invitations` and in `hollware invite --email`, and the account made from it keeps it, verified when Hollware mailed the link or when the person signs in with it through a provider. `hollware init` and `npm create hollware` ask for `--owner-email`.

  A person of this Hollware accepts an invitation to another site with the passkey they have, from the setup page, instead of making a second account. In the admin a reviewer reads entries without an editor, and what a person sees follows their scopes.

  Migration `0032_roles_and_invitations` rebuilds `members`, `invitations` and `auth_challenges`. Tokens of an owner made before it carry no `site:owner`: make a new one for `hollware backup` and the site's deletion.

## 1.4.0

No changes in this release.

## 1.3.0

No changes in this release.

## 1.2.0

No changes in this release.

## 1.1.0

### Minor Changes

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - People sign in through Google, Microsoft, GitHub, any OpenID Connect provider or Cloudflare Access, with passkeys optional. `auth: { providers: [...], passkeys }` in the config lists the providers, each client secret by the name of its Worker secret; a Microsoft tenant must be one directory (`common`, `organizations` and `consumers` are refused). An account signs in by its provider and subject; its verified email links it to the person who has it, accepts an invitation sent to that address, or makes the person a member of a site whose new `access.autoProvision` lets in that address or its domain. An unverified email links nothing. The account page lists the accounts of providers and adds passkeys, and the last passkey goes when an account of a provider signs the person in. An invitation takes an address (`email` of `POST /v1/admin/invitations`, `hollware invite --email`), `hollware init --owner-email` gives the owner theirs, `hollware doctor` says which secret of a provider the local project lacks, and `npm create hollware` takes `--auth <kind>` with its credentials.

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

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images. `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

### Patch Changes

- [#81](https://github.com/hollware/hollware/pull/81) [`648c299`](https://github.com/hollware/hollware/commit/648c2990429ddcbc6ec14f2cc33fc149711e9274) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware 1.0: `npm create hollware` installs it, with no tag, and the README of `create-hollware` says so.

- [#66](https://github.com/hollware/hollware/pull/66) [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` writes a backup as an export would: the entries and site.json, `redirects.json` with the 301s of the entries that moved, and the images of the site in `_assets`, which `hollware import` uploads again. An image whose original the deployment no longer has is named and left out. A new project binds the R2 bucket `BACKUPS`, `<name>-backups`, so its backups live apart from its images, and `hollware doctor` says whether a project has one.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project consumes the dead-letter queue of its events, `<name>-events-dlq`, so Hollware keeps the events it gave up on for the admin to send again. `hollware doctor` says when the consumer of the events has no dead-letter queue, or when nothing consumes it. A project made before adds `{ "queue": "<name>-events-dlq" }` to `queues.consumers` in its wrangler.jsonc.

- [#78](https://github.com/hollware/hollware/pull/78) [`c238a55`](https://github.com/hollware/hollware/commit/c238a5583cdc8eaa63733586951208b824f158cc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` creates the dead-letter queue of the events when it does not exist yet: wrangler creates the other queues, the database, the KV namespace and the buckets of a new project by itself, but stopped the first deploy at a dead-letter queue it does not make. `npm create hollware .` no longer says `cd .`, and the README of `create-hollware` lists every option of `--help`.

- [`20f1fe3`](https://github.com/hollware/hollware/commit/20f1fe3d065d6b8484f1264ea23c41dcf061005b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` of a project deployed before applies the new migrations to the remote database first, while its Worker still serves, and then deploys the new Worker, which so never serves a database without its tables. The starter's README and AGENTS.md say how to upgrade: one version for every package, a project of the new release to compare with, then deploy.

- [`d6ef107`](https://github.com/hollware/hollware/commit/d6ef10750cbd045b20225eb289b3b76859cba61a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project keeps working at localhost after `hollware deploy`: the starter's `vite.config.ts` sets `HOLLWARE_PUBLIC_URL` to `http://localhost:5199` in development (`vp dev`), whatever public URL the deploy wrote into `wrangler.jsonc`, and `hollware dev` waits for the server there. `hollware deploy` writes `worker-configuration.d.ts` again whenever it rewrites `wrangler.jsonc`, so `wrangler types --check` keeps passing.

- [#47](https://github.com/hollware/hollware/pull/47) [`c7403f4`](https://github.com/hollware/hollware/commit/c7403f413993cab6f899d8b993b02d978d7d873a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The README installs the release candidate, `npm create hollware@rc`: without the tag, npm still gets the last stable release, 0.11.0.

- [`d8e7306`](https://github.com/hollware/hollware/commit/d8e730611739d6fb335702ae01f4f4e38cdedaba) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project's local server has a `HOLLWARE_SECRET` of its own, for development only, so preview links and the secrets of webhooks work before the first deploy; a `.dev.vars` with `HOLLWARE_SECRET` takes its place.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What a rehearsal of moving a real site into Hollware turned up. A database that lacks the migrations of its release answers a 503 `not_migrated` that names the command to run, instead of a bare 500. `hollware import` shows an unchanged entry with the verdict of this run, not the one kept since it was written, which a change of the site's definition can have made stale. `npm create hollware` prints how to connect an agent once (init's block, which names `HOLLWARE_TOKEN`, never the token), and starts the project with `hollware dev`.

- [`f1c5806`](https://github.com/hollware/hollware/commit/f1c5806937109e52a1cd2b9d468bc3b583179a95) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project's own test of its database no longer breaks when Hollware adds a migration: it checks that every migration of `@hollware/server` is applied and that the tables of content are there, instead of listing every table of one release.

- [#43](https://github.com/hollware/hollware/pull/43) [`4070b0c`](https://github.com/hollware/hollware/commit/4070b0ccaeffa77a53e155edc9f198bee21307b7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project made with npm, the default, gets the commands of npm in its AGENTS.md and README (`npm test`, `npx hollware doctor`, `npm install -E`), so an agent that follows them no longer runs pnpm in a project that npm installed.

- [`0f69adb`](https://github.com/hollware/hollware/commit/0f69adbd8f17cf0dc66175a60b98afc6dd4d9bdd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project passes its own `vp check`: the starter formats and lints as Hollware writes it (no semicolons, single quotes, generated files left alone), has a `check` script, and `npm create hollware` formats the project after the install, so a longer name than the starter's never leaves a line too wide. Its `AGENTS.md` says how to update Hollware: every package to one exact version, then `hollware deploy`.

- [#58](https://github.com/hollware/hollware/pull/58) [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The AGENTS.md of a new project says why it keeps `global_fetch_strictly_public`: `upload_asset` downloads the URL an agent gives over the public internet only, as the OAuth server does with the metadata documents of clients.

- [`f38af74`](https://github.com/hollware/hollware/commit/f38af744088d5985b6cf5c849d56bb0183bae15f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project's tests pass after `hollware deploy`: the starter's `vitest.config.ts` gives the Worker under test `HOLLWARE_PUBLIC_URL=http://localhost:5199`, whatever public URL the deploy wrote into `wrangler.jsonc`. They used to answer 403 in CI, where no `.dev.vars` sets it back to localhost.

- [`0783887`](https://github.com/hollware/hollware/commit/0783887e0ca06684143ddd0de531a137ba6f0950) Thanks [@sergioazoc](https://github.com/sergioazoc)! - New projects pin Vite+ 1.3.0, Vitest 5.0.5, wrangler 4.151.1 and @cloudflare/vitest-plugin 1.4.4.

## 1.0.0-rc.11

### Patch Changes

- [#78](https://github.com/hollware/hollware/pull/78) [`c238a55`](https://github.com/hollware/hollware/commit/c238a5583cdc8eaa63733586951208b824f158cc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` creates the dead-letter queue of the events when it does not exist yet: wrangler creates the other queues, the database, the KV namespace and the buckets of a new project by itself, but stopped the first deploy at a dead-letter queue it does not make. `npm create hollware .` no longer says `cd .`, and the README of `create-hollware` lists every option of `--help`.

## 1.0.0-rc.10

No changes in this release.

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

### Patch Changes

- [#66](https://github.com/hollware/hollware/pull/66) [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware backup get` writes a backup as an export would: the entries and site.json, `redirects.json` with the 301s of the entries that moved, and the images of the site in `_assets`, which `hollware import` uploads again. An image whose original the deployment no longer has is named and left out. A new project binds the R2 bucket `BACKUPS`, `<name>-backups`, so its backups live apart from its images, and `hollware doctor` says whether a project has one.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project consumes the dead-letter queue of its events, `<name>-events-dlq`, so Hollware keeps the events it gave up on for the admin to send again. `hollware doctor` says when the consumer of the events has no dead-letter queue, or when nothing consumes it. A project made before adds `{ "queue": "<name>-events-dlq" }` to `queues.consumers` in its wrangler.jsonc.

- [#47](https://github.com/hollware/hollware/pull/47) [`c7403f4`](https://github.com/hollware/hollware/commit/c7403f413993cab6f899d8b993b02d978d7d873a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The README installs the release candidate, `npm create hollware@rc`: without the tag, npm still gets the last stable release, 0.11.0.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [#43](https://github.com/hollware/hollware/pull/43) [`4070b0c`](https://github.com/hollware/hollware/commit/4070b0ccaeffa77a53e155edc9f198bee21307b7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project made with npm, the default, gets the commands of npm in its AGENTS.md and README (`npm test`, `npx hollware doctor`, `npm install -E`), so an agent that follows them no longer runs pnpm in a project that npm installed.

- [#58](https://github.com/hollware/hollware/pull/58) [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The AGENTS.md of a new project says why it keeps `global_fetch_strictly_public`: `upload_asset` downloads the URL an agent gives over the public internet only, as the OAuth server does with the metadata documents of clients.

## 1.0.0-rc.8

No changes in this release.

## 1.0.0-rc.7

No changes in this release.

## 1.0.0-rc.6

No changes in this release.

## 1.0.0-rc.5

No changes in this release.

## 1.0.0-rc.4

No changes in this release.

## 1.0.0-rc.3

### Patch Changes

- [`20f1fe3`](https://github.com/hollware/hollware/commit/20f1fe3d065d6b8484f1264ea23c41dcf061005b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware deploy` of a project deployed before applies the new migrations to the remote database first, while its Worker still serves, and then deploys the new Worker, which so never serves a database without its tables. The starter's README and AGENTS.md say how to upgrade: one version for every package, a project of the new release to compare with, then deploy.

- [`d8e7306`](https://github.com/hollware/hollware/commit/d8e730611739d6fb335702ae01f4f4e38cdedaba) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project's local server has a `HOLLWARE_SECRET` of its own, for development only, so preview links and the secrets of webhooks work before the first deploy; a `.dev.vars` with `HOLLWARE_SECRET` takes its place.

- [`f1c5806`](https://github.com/hollware/hollware/commit/f1c5806937109e52a1cd2b9d468bc3b583179a95) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project's own test of its database no longer breaks when Hollware adds a migration: it checks that every migration of `@hollware/server` is applied and that the tables of content are there, instead of listing every table of one release.

- [`0783887`](https://github.com/hollware/hollware/commit/0783887e0ca06684143ddd0de531a137ba6f0950) Thanks [@sergioazoc](https://github.com/sergioazoc)! - New projects pin Vite+ 1.3.0, Vitest 5.0.5, wrangler 4.151.1 and @cloudflare/vitest-plugin 1.4.4.

## 1.0.0-rc.2

### Minor Changes

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images (ADR-038). `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

### Patch Changes

- [`d6ef107`](https://github.com/hollware/hollware/commit/d6ef10750cbd045b20225eb289b3b76859cba61a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project keeps working at localhost after `hollware deploy`: the starter's `vite.config.ts` sets `HOLLWARE_PUBLIC_URL` to `http://localhost:5199` in development (`vp dev`), whatever public URL the deploy wrote into `wrangler.jsonc`, and `hollware dev` waits for the server there. `hollware deploy` writes `worker-configuration.d.ts` again whenever it rewrites `wrangler.jsonc`, so `wrangler types --check` keeps passing.

- [`0f69adb`](https://github.com/hollware/hollware/commit/0f69adbd8f17cf0dc66175a60b98afc6dd4d9bdd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project passes its own `vp check`: the starter formats and lints as Hollware writes it (no semicolons, single quotes, generated files left alone), has a `check` script, and `npm create hollware` formats the project after the install, so a longer name than the starter's never leaves a line too wide. Its `AGENTS.md` says how to update Hollware: every package to one exact version, then `hollware deploy`.

- [`f38af74`](https://github.com/hollware/hollware/commit/f38af744088d5985b6cf5c849d56bb0183bae15f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project's tests pass after `hollware deploy`: the starter's `vitest.config.ts` gives the Worker under test `HOLLWARE_PUBLIC_URL=http://localhost:5199`, whatever public URL the deploy wrote into `wrangler.jsonc`. They used to answer 403 in CI, where no `.dev.vars` sets it back to localhost.

## 1.0.0-rc.1

### Minor Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Setting Hollware up from an agent: `hollware init` and `hollware token create` take `--token-file <path>` (mode 0600, refused when the file exists unless `--force`) and print its path instead of the token, and `create-hollware` passes it through. `--json` on `create-hollware`, `init`, `token create`, `invite` and `doctor` prints one JSON object and nothing else. `hollware dev` starts the project's local server, waits for `/health` and stays in the foreground until SIGINT or SIGTERM (`--detach` and `--stop` run it in the background), and `hollware mcp-config` prints the `claude mcp add` line or the JSON block of Claude Code, Cursor and VS Code, which name `HOLLWARE_TOKEN` and never the token. The output of `init` and `create-hollware` says the passkey link is for the admin and an agent starts with the token alone. `GET /v1` answers 200 with the URLs of the OpenAPI document and of `/v1/site`, with no token. `update_site` and `set_collection` answer `conflict` on a stale version with a `message` and a `fix` that say to call `get_structure` again.

### Patch Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What a rehearsal of moving a real site into Hollware turned up. A database that lacks the migrations of its release answers a 503 `not_migrated` that names the command to run, instead of a bare 500. `hollware import` shows an unchanged entry with the verdict of this run, not the one kept since it was written, which a change of the site's definition can have made stale. `npm create hollware` prints how to connect an agent once (init's block, which names `HOLLWARE_TOKEN`, never the token), and starts the project with `hollware dev`.

## 1.0.0-rc.0

No changes in this release.

## 0.11.0

### Minor Changes

- [`069c95f`](https://github.com/hollware/hollware/commit/069c95f1e940ea4f9ac013cac3a69d5ad5d7732d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An activity log of who did what (ADR-037). Every operation that is not a read, every change of tokens, people and invitations in the admin, sign-in and sign-out, an invitation accepted, an app allowed or revoked, and each scheduled publication write a line: who did it as Hollware verified it (a person, a token, an app, or the deployment), what the client declared apart, the action, its target and its outcome, refusals of a scope included. The log is append-only in D1 (migration `0016_audit_log`). Owners read it on the admin's Activity page and download it as CSV.

  The owner decides what it keeps, in the site's `audit`: `ipAddresses` is `off` by default (`hashed` keeps an HMAC of each address keyed by the site, never the address), and `retentionDays` is `null` by default (forever), or 30 to 3650 days. `hollware init` and `npm create hollware` take `--ip-addresses` and `--audit-retention-days`.

- [`1b3f3a2`](https://github.com/hollware/hollware/commit/1b3f3a27d6f42852fae1761ca34a9269e19f0609) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The routes anyone may call without a token (sign-in and passkeys, OAuth's token and registration endpoints, the beacon) are rate limited per address when the Worker has a Workers Rate Limiting binding, `HOLLWARE_RATE_LIMIT`, which new projects get (60 requests a minute): past it they answer 429 with Retry-After. And the cron trigger drops the expired sessions and the sign-in challenges nobody took, which anyone could make pile up a row a request.

## 0.10.0

### Patch Changes

- [`f21e6f8`](https://github.com/hollware/hollware/commit/f21e6f8e4245d0a2ead778d120e4d2e6c63213d2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin loads less than half the JavaScript it did on its first page (Nuxt UI 4.12 loads the code of a component only on the pages that use it, and its menus, palette and toasts when they open), and its site and person buttons, and the links to translations, are named by what they show. New projects get wrangler 4.151.0 and zod 4.6.7.

## 0.9.1

No changes in this release.

## 0.9.0

No changes in this release.

## 0.8.0

### Minor Changes

- [`eaa743d`](https://github.com/hollware/hollware/commit/eaa743d4f6a6cb7ec5977f73379e6f414f43403f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project has no `hollware.config.ts` (ADR-033): the starter's Worker is `createHollware()`, and `hollware init` gives the site its first definition from a preset, `--preset blog|docs|empty` (blog by default) in `--locales` (en by default), which `create-hollware` takes too and hands to it. A project that still has a config keeps it: `init` writes no definition there, and the Worker moves the config into the database on its first request. The presets live in `@hollware/core` (`sitePreset`, `collectionPreset`), shared by the CLI and the admin. The fixes Hollware gives point at the admin and the operations instead of a config file.

## 0.7.0

No changes in this release.

## 0.6.0

No changes in this release.

## 0.5.0

No changes in this release.

## 0.4.0

### Minor Changes

- [`2b76bb0`](https://github.com/hollware/hollware/commit/2b76bb01979986c7f9ec8bb2b2080bad7c252fcd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `npm create hollware <dir>` makes a project: the starter, every Hollware package at its own version, `git init`, the install, the local migrations, and the site with its owner and a first token, then the `claude mcp add` line for it. `hollware deploy` deploys to Cloudflare, creating the D1 database, the KV namespace and the queues on the first run and setting the public URL of the Worker, and migrates the remote database. `hollware doctor` checks a project and says what to fix. `hollware migrate --remote` takes no backup of a database that has none of the migrations yet.

### Patch Changes

- [`92ccc02`](https://github.com/hollware/hollware/commit/92ccc02ce181db4f291f543a109cd2bd3bf0d7d1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A project installs with npm, whose peer check refused Vite+'s core in place of `vite` (the starter now overrides every `vite` with its own), and with pnpm, which refused the build scripts of esbuild and workerd (a pnpm project gets a `pnpm-workspace.yaml` that allows them). A step that fails shows the last 30 lines of what it printed.

## 0.3.0

No changes in this release.

## 0.2.0

No changes in this release.

## 0.1.0

No changes in this release.

## 0.0.2

### Patch Changes

- [`d834e1e`](https://github.com/hollware/hollware/commit/d834e1e6cff6d04795842f0d847af64067f104af) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Releases now ship from the `release` branch and are published directly from CI with provenance, after the maintainer approves the `npm` environment (ADR-015). The packages themselves are unchanged.

## 0.0.1

### Patch Changes

- [`622b862`](https://github.com/hollware/hollware/commit/622b8621227246aec6425471de2b257516cea3e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - First release: the package skeletons. Nothing is usable yet; this release proves the publishing pipeline end to end.
