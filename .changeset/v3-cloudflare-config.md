---
'hollware': major
'create-hollware': major
'@hollware/server': patch
---

A Hollware project is configured by `cloudflare.config.ts`, as `@cloudflare/vite-plugin` 2 reads it: the plugin no longer reads `wrangler.jsonc`, and a build that finds one fails. New projects pin `@cloudflare/vite-plugin` 2.2.2 and `cf` 1.3.0, the Cloudflare CLI, beside Wrangler.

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

The move is one way: once a Worker is deployed from `cloudflare.config.ts`, Cloudflare takes no deploy that declares its Durable Objects with `migrations`. To deploy 2.x again, replace `migrations` in its `wrangler.jsonc` with `"exports": { "SiteStore": { "type": "durable-object", "storage": "sqlite" } }`.

A project whose environments were `env.<name>` of `wrangler.jsonc` builds each with `vp build --mode <name>`, uploads it with `cf deploy --prebuilt`, and runs `hollware --mode <name> migrate --remote`. Guide: https://hollware.com/docs/upgrade/
