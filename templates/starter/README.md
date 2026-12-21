# My Hollware

A [Hollware](https://hollware.com) project: a headless CMS on Cloudflare Workers that your agents
write to over MCP. Your sites, their collections and their rules live in the database: shape them
in the admin, or let an agent do it, and every write is checked against them. No deploy.

## What is inside

| Path                        | What it is                                                                     |
| --------------------------- | ------------------------------------------------------------------------------ |
| `src/worker.ts`             | The Worker: `createHollware()` builds it                                       |
| `cloudflare.config.ts`      | The Worker, its D1 database, KV namespace, queues, image bucket and public URL |
| `vite.config.ts`            | Vite with the Cloudflare plugin, and the admin at `/admin/`                    |
| `vitest.config.ts`, `test/` | Tests that run inside workerd                                                  |
| `src/env.d.ts`              | The type of `SITES`, which the types `cf workers types` writes leave open      |
| `AGENTS.md`                 | What an agent that works on this project needs to know                         |

## Run it locally

```sh
pnpm dev     # http://localhost:5199: MCP at /mcp, the admin at /admin/
```

`npm create hollware` already applied the migrations to the local database and made your site,
its owner and a first token. To do it again on a new local database:

```sh
pnpm exec hollware migrate --local
pnpm exec hollware init --site my-site --owner-email you@example.com --local   # --preset, --locales
```

`init` prints a personal token once, and a link to set up your passkey for the admin. Give the
token to your agent:

```sh
claude mcp add --transport http hollware http://localhost:5199/mcp --header "Authorization: Bearer <token>"
```

## Deploy it

```sh
pnpm exec cf auth login
pnpm exec wrangler login
pnpm run deploy                              # creates the database, KV, queues and bucket, and migrates
pnpm exec hollware init --site my-site --owner-email you@example.com --remote
```

`hollware deploy` builds the Worker, uploads it with `cf deploy` and applies the migrations with
wrangler. The first deploy writes the public URL of the Worker into `cloudflare.config.ts`: commit
it. `pnpm run doctor` checks the project and says what to fix.

## Read it from a site

A Worker on the same account reads what you publish over a service binding, with no network and
no token. Any other site reads it over HTTP with a read token: `hollware token create --read`.

## Commands

| Command           | What it does                                                     |
| ----------------- | ---------------------------------------------------------------- |
| `pnpm dev`        | Serve the Worker locally                                         |
| `pnpm build`      | Build the Worker into `.cloudflare/output/`                      |
| `pnpm test`       | Run the tests in workerd                                         |
| `pnpm run check`  | Write the types of `cloudflare.config.ts`, then type-check       |
| `pnpm run deploy` | Deploy to Cloudflare and migrate the remote database             |
| `pnpm run doctor` | Check the project, its database and its owner                    |
| `pnpm types`      | Write `.cloudflare/types/index.d.ts` from `cloudflare.config.ts` |

## Upgrade Hollware

Move `hollware`, `@hollware/core`, `@hollware/server` and `@hollware/admin` to one new version
together, compare the project with one made by `create-hollware` of that version, test, and deploy:
https://hollware.com/docs/upgrade/
