# AGENTS.md

Hollware is a Markdown CMS on Cloudflare Workers. Agents write through MCP, contracts
validate writes and sites read published content over RPC. See `apps/web/AGENTS.md` for voice
and `apps/web/app/assets/css/main.css` for the shared theme.

Use the workspace `vp` via `pnpm exec` or a package script. Other versions can break the
Cloudflare plugin. For supervised servers start the local binary directly. Avoid `pnpm dev`
because pnpm 12 starts a new process group. Stopping the `vp dev` launcher leaves the listener alive. Stop the listener.

## Commands

| Command                       | Purpose                                               |
| ----------------------------- | ----------------------------------------------------- |
| `pnpm install`                | Install the pinned workspace                          |
| `vp check`                    | Format, lint and check types                          |
| `vp test`                     | All projects or `vp test --project <name>`            |
| `vp run -r build`             | Build all packages                                    |
| `vp run bench`                | Markdown write CPU, p95 ≤ 3 ms                        |
| `vp run check:budgets`        | Worker and admin limits in `budgets.json`             |
| `vp run check:push`           | Check, test, bench, build, budgets, publint, types    |
| `vp run check:local`          | Full pre-push checks on a clean tree                  |
| `vp run test:conformance`     | Both MCP revisions against local Wrangler             |
| `vp run test:acceptance`      | Acceptance against built Workers                      |
| `vp run e2e:admin`            | Chromium, virtual passkey and axe                     |
| `vp run e2e:install`          | Scaffold from this checkout, publish via MCP and read |
| `vp run e2e:upgrade`          | Migrate npm 0.3.0 via 1.15.0 (`-- --from <version>`)  |
| `vp run e2e:integrations`     | Nuxt, Astro and React Router including previews       |
| `vp run eval:search`          | Use `-- --hollware <url> --token-file <file>`         |
| `node scripts/api.ts --write` | Refresh `api/` after public changes                   |

The hook runs `vp run check:commit` before each commit. Install Chromium once with
`playwright install chromium`. Run `vp run eval:mcp -- --preflight` and `vp run eval:mcp:compat` for MCP. A full eval:mcp uses paid model calls. Use
`node scripts/api-check.ts --against <ref>` for breaks. The pre-push hook requires
`vp run review` before signing. Set `HOLLWARE_REVIEW_MODEL=claude-opus-5-5` for both review and push to use Claude Code in restricted mode. Verdicts are scoped to the model. For commits made elsewhere,
`node scripts/pre-push.ts --attest origin` checks HEAD and sends only the note.

## Workers

- Use `*.workerd.test.ts` for tests importing `vitest` or `cloudflare:test`. The Vitest plugin
  enables Node compatibility. Verify the built Workers without it using
  `pnpm --filter @hollware/playground run test`. See `apps/playground/AGENTS.md`.
- A Worker's config is `cloudflare.config.ts` (`cf/config`), its Wrangler settings `wrangler.config.ts`;
  `vp run -r types` writes its types to `.cloudflare/types/`, never committed. `cf deploy` uploads
  the Vite build. Nitro 2 reads only `wrangler.jsonc`, which `apps/web` and `examples/nuxt-blog` keep.
- Keep both Node compatibility opt-outs, Hollware metrics disabled and compatibility dates within
  Wrangler's workerd version. For RPC results containing `unknown`, type the binding as
  `HollwareRpc` (`examples/worker-site/src/env.ts`). `Service` can infer `never`.
- Test content comes from `tests/fixtures/content.ts`, isolated sites from
  `packages/server/tests/support/sites.ts`. Conformance uses `wrangler dev` so Vite cannot
  mask DNS rebinding errors. It resets its local D1 and seeds it with the CLI.
- A higher budget needs a reason. `scripts/check-budgets.ts` checks source maps for lazyPackages and
  lazySources in startup, fails above startup.ms and reports write costs.
  It also rejects write handlers in the static imports of lazy RPC reads, any import cycle
  between chunks and a lazy chunk count outside `lazyChunks` in `budgets.json`. The Vite plugin
  `hollware()` of `hollware/vite` adds `hollwareChunks()`, which merges lazy chunks without making one, planned anew at each
  build's `buildStart` from its module graph, which it checks by building the playground three times
  through one `vite.config`, the third a rebuild of `vite build --watch`, each looking a module up
  at most once; `--sizes-only` skips them.

## Layout

- `packages/core` — contracts, operation specs, schemas, Markdown pipeline. No Cloudflare imports.
- `packages/server` — the Worker: operation handlers, MCP, RPC, HTTP, auth, D1 migrations.
- `packages/client` — the same interface over a service binding or HTTP.
- `packages/admin` — the review and approval UI, prebuilt.
- `packages/cli` — the `hollware` CLI.
- `packages/create-hollware` — `npm create hollware`.
- `packages/nuxt` — `@hollware/nuxt`: reads Hollware from a Nuxt site.
- `packages/astro` — `@hollware/astro`: Astro content loaders for Hollware.
- `packages/react` — `@hollware/react`: Hollware for React apps.
- `packages/vue` — `@hollware/vue`: Hollware for Vue apps.
- `packages/agents` — `@hollware/agents`: a reviewer, a translator and an auditor that never publish.
- `apps/playground` — a local Hollware instance for development.
- `apps/web` — hollware.com: the landing page and the docs, read from Hollware.
- `templates/starter` — the thin project users get.
- `examples/worker-site` — a blog on a Worker that reads Hollware over a service binding.
- `examples/nuxt-blog` — a Nuxt blog on a Worker that reads Hollware through `@hollware/nuxt`.
- `examples/astro-blog` — an Astro blog on a Worker, through `@hollware/astro`.
- `examples/react-router-blog` — a React Router blog.
- `examples/agents-worker` — the Worker of `@hollware/agents` for the playground's blog.
- `tests/conformance/worker` — the Hollware Worker that the MCP conformance suite runs against.

## Conventions

- Everything in the repository is written in English.
- Conventional Commits. A change that touches a published package carries a
  changeset (`pnpm exec changeset`).
- There is no `CLAUDE.md` and there must never be one: agents read this file.
- Dependencies come from the pnpm catalog in `pnpm-workspace.yaml`: exact versions,
  published at least 24 hours before they are pinned. Never lower
  `minimumReleaseAge`; an urgent fix gets an exact `minimumReleaseAgeExclude` entry
  with a reason and an expiry date.
- Every bare import is declared in the importing package's `package.json`.
- Inside the workspace a package resolves to its source: `exports` and `bin` point at
  the source, and only `publishConfig` points at the build. Nothing needs a
  build to type-check or test; `vp pack` writes those fields from each package's
  `vite.config.ts`, so change them there.
- Packages never read `process.env`; configuration arrives as arguments.
- A promise is always awaited or explicitly handled: Workers cancel the rest.
- No comments and no free prose: the code says what it does and why. A product decision goes,
  in one line, in the AGENTS.md of its boundary, and only when an agent needs it.

## Decisions

- Cloudflare only: native primitives, no provider abstraction. One deployment per account; its
  sites are isolated by `site_id`, not by tenant infrastructure.
- A site's structure is data in D1, changed over MCP with no deploy.
- Semver covers `api/` and only it: `/v1/admin`, the text of messages and descriptions, logs,
  the playground, the examples and hollware.com are outside it.
- `create_site` answers, then makes the store of the site in the background, near D1, or leaves it to
  the first open if D1 names no region it knows. Any later open puts the answer first: without a
  region in 2 s, `atSite()` opens every store without it for 30 s, a new site written to in that
  time included, and each isolate logs `store_unplaced` once for each site. Nobody has to watch for
  it: it explains a slow site. A store that exists never moves, so only a site no request had
  reached can be far from D1, and it works there; while it is empty, the remedy is a new site under
  another key. A region Hollware does not know is asked for again every 30 s, a `SELECT 1` in each
  isolate, until `HINTS` in `near.ts` holds it.
- A token whose user left the site or whose member holds no known role does not authenticate:
  401, or 403 `insufficient_role`; the admin and `token list` show it refused.

## Test bar

- Identify the production line a test protects. If you cannot, strengthen or delete the test.
  Use literal expectations or worked examples.
  Definedness or truthiness alone proves nothing. Two tests killed by one mutation count as one.
- Mock only what we do not own. Keep our modules and D1 (Miniflare) real.
- Run `node scripts/break-line.ts --file <f> --find <s> --replace <s> -- <cmd>`.
  Check which test failed. CAUGHT means the baseline passed and the mutation failed.
  NOT CAUGHT means a missing guard. ERROR gives no verdict. Resolve baseline failures, timeouts or interruptions and rerun. No coverage target.

## Guards

Bind every new invariant, convention or source of truth to a test, lint rule or type in the
same change. Register guards in `tests/AGENTS.md`. Never weaken or delete one to pass.

## Updating dependencies

1. Check what is outdated with `pnpm outdated -r`.
2. Pick versions published more than 24 hours ago and update the catalog.
3. Run `pnpm install`, then `vp run check:push`.
4. Read the changelogs of anything 0.x or pre-release before committing, and
   record notable changes in the commit message.
5. Held (see git log): h3 1 (Nitro 2's). `devframe` is overridden away: only the
   fonts devtools load it, and it brings h3 2.
