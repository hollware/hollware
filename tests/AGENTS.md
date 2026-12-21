# Tests

In `tests/`: the guards of the repository's claims, the tests of its CI scripts and fixtures. A package's tests sit by its code.

- `tests/guards/` holds the guards: pure functions, `check...(input): Violation[]`, of repository facts as arguments, with no exceptions.
- `tests/conventions/` tests one guard of a repository fact per file, `tests/meta/` one of the docs, tests and guards: on the repository and, in `describe('self-test: ...')`, on bad fixtures, asserting the exact violation.
- `tests/support/` holds what guards stand on: the file list, readers of JSONC, Markdown, YAML, syntax trees and Vite+ tasks, fixtures.
- `tests/ci/` runs the workflows' shell scripts (`tests/ci/AGENTS.md`).
- `tests/acceptance/`: acceptance by stage (`tests/acceptance/AGENTS.md`).
- `tests/conformance/`: the MCP conformance suite against `tests/conformance/worker`: runner, token proxy, probes, baselines, profile.
- `tests/fixtures/` holds the tests' synthetic content (`tests/fixtures/README.md`).

Run the guards with `pnpm exec vp test --project repo`. Prove one can fail with `node scripts/break-line.ts`. After a build, `node scripts/check-bins.ts` runs each bin with `--version`.

## Guards

What each guard binds, one line per file of `tests/conventions/` and `tests/meta/`.

- `tests/conventions/manifests.test.ts`: packages share one manifest shape and version; `exports`/`bin` point at the source, `publishConfig` at `dist`; apps and templates are private; `tsconfig.base.json` sets `erasableSyntaxOnly`.
- `tests/conventions/pre-push.test.ts`: pre-push runs `check:local` (changesets, `pnpm audit`), whose commands `ci.yml` (PRs, `main`), `release.yml`, `deploy.yml` verify, with a review before signing. `scripts/review.test.ts` and `scripts/review/codex.test.ts` bind model-specific verdicts and read-only review tools. `scripts/commit-subjects.test.ts`: Conventional Commits.
- `tests/conventions/build-order.test.ts`: `check:push` runs `vp check` and `vp test` before any build.
- `tests/conventions/licenses.test.ts`: every package `LICENSE` is a byte copy of the root MIT one and its copyright line.
- `tests/conventions/no-claude-md.test.ts`: no `CLAUDE.md`, tracked or not.
- `tests/conventions/core-purity.test.ts`: `packages/core` has no Cloudflare or Node import, global or dependency; `src` type-checks against the web platform only; each test runs in Node and workerd.
- `tests/conventions/server-types.test.ts`: `packages/server/src` type-checks with the generated Workers runtime types only, so a Node global is a type error.
- `tests/conventions/schema.test.ts`: each table has an `id` primary key and timestamps; one outside `TABLES_WITHOUT_SITE` has `site_id`, its foreign key to `sites` and `UNIQUE(id, site_id)`, and its foreign keys to site tables carry `site_id`.
- `tests/conventions/shipped-migrations.test.ts`: no migration of a `@hollware/server@*` tag is edited or removed, with the tags there to compare.
- `tests/conventions/declared-imports.test.ts`: every bare import is declared by its package; `virtual:` only per `VIRTUAL_IMPORTS`.
- `tests/conventions/brand.test.ts`: site and admin share one dark look (one theme block; same Nuxt UI colors, radius, width; no slot changed), text at 4.5:1; the sign-in pages its ground and accent; every logo and icon one mark; no `rounded-full`; the media kit in theme colors.
- `tests/conventions/starter-template.test.ts`: create-hollware's template is `templates/starter`, synced by `scripts/sync-starter.ts` on build or pack, not committed: its files, the catalog's exact versions, `HOLLWARE_VERSION`, a standalone tsconfig.
- `tests/conventions/install-tag.test.ts`: READMEs, hollware.com and the starter install with the tag of changesets' pre mode, none after.
- `tests/conventions/catalog-deps.test.ts`: every dependency is `catalog:` or `workspace:*`, but a caret-range peer also a catalog dev dependency.
- `tests/conventions/single-copies.test.ts`: each of `SINGLE_COPY_PACKAGES` has one version.
- `tests/conventions/changesets.test.ts`: `fixed` is one group, the published packages; public access.
- `tests/conventions/pnpm-policy.test.ts`: release age, trust policy, reasoned builds, excludes, ignored advisories, exact catalog.
- `tests/conventions/wrangler-dates.test.ts`: no `compatibility_date` newer than the bundled workerd.
- `tests/conventions/wrangler-flags.test.ts`: every `wrangler.jsonc`: both `no_nodejs_compat` flags, no Node.js opt-in, no metrics outside `templates/`; a Hollware Worker (D1 `DB`): `global_fetch_strictly_public`, `SiteStore` in `new_sqlite_classes`; per env `OAUTH_KV`, `SITES` (its `SiteStore`), `secrets.required` `HOLLWARE_SECRET` if deployed, a cron, a consumer whose `<queue>-dlq` is consumed, but `WORKERS_WITHOUT_EVENTS`.
- `tests/conventions/worker-projects.test.ts`: every Wrangler config sits in a workspace package defining `build` and a `types:check` that names a config inside it.
- `tests/conventions/dev-port.test.ts`: the playground and the starter serve `vp dev` on a fixed port with `strictPort`, which their `HOLLWARE_PUBLIC_URL` names.
- `tests/conventions/worker-build.test.ts`: starter and playground split startup, reads and previews, merge lazy chunks up to 96 KiB, use hash names and one JSON Schema validator.
- `tests/conventions/conformance-baselines.test.ts`: each revision's baseline names single checks with class and reason, none must-pass, at its recorded size; the profile keeps its claims.
- `tests/conventions/workflow-pinning.test.ts`: every action is a commit SHA with its `# vX.Y.Z`.
- `tests/conventions/workflow-permissions.test.ts`: `permissions: {}`, `id-token: write` only in `publish` and Scorecard, other writes per `WRITE_SCOPES`, no kept credentials, Scorecard rules.
- `tests/conventions/workflow-forbidden.test.ts`: no npm token, `pnpm`/`yarn`/`changeset publish`, `npm stage`, `git push`, `npx`, `dlx`; `npm publish` only with `--provenance` in `release.yml`'s `publish`; zizmor ignores allowlisted.
- `tests/conventions/release-workflow.test.ts`: `release.yml` versions on `main`, promotes, packs, publishes and finalizes on `release`; jobs gated, chained by `needs`; `publish` isolated; one run per ref; scripts get only their env; `finalize_only` takes only `RELEASE_SHA`/`release_sha`; the Version Packages title; `finalize` outlasts its wait.
- `tests/conventions/deploy-workflow.test.ts`: `deploy.yml` deploys staging from `main`, production from `release` or either by hand, gated by `DEPLOY_ENABLED`, in `environment: deploy`.
- `tests/conventions/required-checks.test.ts`: rulesets require only names of jobs.
- `tests/conventions/setup-vp-version.test.ts`: `setup-vp` pins the catalog `vite-plus`; Node comes from `.node-version`.
- `tests/conventions/reserved-collections.test.ts`: the `/v1/` segments of routes are the reserved collection names.
- `tests/conventions/error-statuses.test.ts`: each error code's status is in `ERROR_STATUSES` alone; 500 is `internal`'s.
- `tests/conventions/scopes.test.ts`: pinned scopes per tool; broad scopes imply only their own fine ones.
- `tests/conventions/dispatch.test.ts`: a write's handler is reached only through `boundary.ts`.
- `tests/conventions/admin-parity.test.ts`: the admin calls every MCP operation, or says why not.
- `tests/conventions/voice.test.ts`: no word Hollware never says; no price in public copy.
- `tests/conventions/web-pages.test.ts`: hollware.com's collections: each component rendered, no free-text prop, voice words banned.
- `tests/conventions/issue-forms.test.ts`: the issue forms are valid for GitHub and ask what `CONTRIBUTING.md` says.
- `tests/conventions/advisory-url.test.ts`: one private vulnerability reporting address in the docs.
- `tests/conventions/principles.test.ts`: the feature request dropdown lists the README principles; MCP manages no people or tokens, issues no grant.
- `tests/conventions/code-of-conduct.test.ts`: no placeholder, the issues as contact.
- `tests/conventions/personal-email.test.ts`: no personal email address.
- `tests/conventions/invisible-characters.test.ts`: no text file but `INVISIBLE_CHARACTER_FILES` holds an invisible or bidirectional character.
- `tests/conventions/drizzle-api.test.ts`: `packages/server/src` uses no `db.query` or drizzle `relations`.
- `tests/conventions/moved-first.test.ts`: D1 drops `entries` after a trigger refuses unmoved sites.
- `tests/conventions/legacy-role.test.ts`: no package source reads `users.role`; a site's roles are in `members`.
- `tests/conventions/admin-isolation.test.ts`: only `packages/admin` imports `@hollware/admin`, but a project's `vite.config.ts` may import its root (`adminAssets()`).
- `tests/conventions/admin-messages.test.ts`: admin and site templates read every text from messages.
- `tests/conventions/public-api.test.ts`: `api/` is the public API; `scripts/api-check.test.ts`: a break needs a major changeset or version, or an accepted-breaks.json line, an rc none.
- `tests/conventions/comments.test.ts`: no comment but a shebang, a top `/// <reference>`, a reasoned `@ts-expect-error` or `oxlint-disable-next-line`, theme markers, action pins, pnpm reasons, `ZIZMOR_IGNORES`, migration breakpoints, shipped migrations, TSDoc of exports.
- `tests/conventions/doc-refs.test.ts`: no file cites a removed document (ADR, design, brand book) or an unknown threat id, but `DOC_REF_FILES` and shipped migrations.
- `tests/conventions/threats.test.ts`: each threat of `tests/security/threats.ts` cites existing tests or why it is accepted.
- `tests/conventions/workerd-tests.test.ts`: `*.workerd.test.ts` names the tests importing `vitest` or `cloudflare:*`; no `fsModuleCache: true`.
- `tests/conventions/mcp-directory.test.ts`: on `/mcp` and `/mcp/editorial`, but `MCP_DIRECTORY` (sizes `≤bytes`, the rest `×count`, each once): texts within 2 KiB; tools titled, hints as their effect has them but the test's; a description naming what it answers, or answering as a tool of its surface with that `outputSchema` or a part, not itself or a cycle; no name or title twice; no tool called that the surface lacks, but the test's references. Not caught: an unlisted name in prose with no call verb.
- `tests/meta/agents-paths.test.ts`: backticked paths in `AGENTS.md` and `README.md` files exist.
- `tests/meta/agents-commands.test.ts`: cited commands exist and root tasks are discoverable.
- `tests/meta/markdown-links.test.ts`: relative links and anchors in every Markdown file lead somewhere.
- `tests/meta/package-lists.test.ts`: Layout, README table and changeset README list the real packages.
- `tests/meta/agents-size.test.ts`: 12,000 characters per file, 32 KiB per chain.
- `tests/meta/test-projects.test.ts`: every test file is in a project of `vp test`, or under its own runner, a root task `check:local` runs.
- `tests/meta/disabled-tests.test.ts`: no test is skipped, postponed, focused or conditioned, with no exception.
- `tests/meta/test-bar.test.ts`: imports the TypeScript checker resolves, or a failure; no test whose own assertions (or else its hooks') only check that a value exists or was called; no expected value computed by code the test does not exercise, via aliases, `length`/`size`, builtin wrappers and support helpers, but `DERIVED_EXPECTED` (per test and callee); no mock of a module here, by path, constant, alias, `import()`. Not caught: other properties of a result, a helper's arguments.
- `tests/meta/contributing.test.ts`: `CONTRIBUTING.md` agrees on Node.js, pnpm and the commands table.
- `tests/meta/exceptions.test.ts`: exception lists keep their recorded size; none lives outside `tests/guards/exceptions.ts`.
- `tests/meta/patches.test.ts`: a dependency patch starts with `PATCHED (reason)` and a test mentions it.
- `tests/meta/guards-registry.test.ts`: each guard file is cited here once with what it binds; the root `AGENTS.md` points here, repeating no line.
- `tests/meta/self-tests.test.ts`: each exported `check...` of a guard runs, directly or via a helper, in a `self-test` with `expect(`.
- `tests/meta/scanners.test.ts`: the JSONC, Markdown, source, comment, syntax-tree, Vite+ task and workspace readers.
