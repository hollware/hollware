---
'hollware': major
'create-hollware': major
'@hollware/server': patch
---

A Hollware project is configured by `cloudflare.config.ts`, as `@cloudflare/vite-plugin` 2 reads it: the plugin no longer reads `wrangler.jsonc`, and a build that finds one fails. New projects pin `@cloudflare/vite-plugin` 2.2.0 and `cf` 1.2.0, the Cloudflare CLI, beside Wrangler.

- `hollware` reads `cloudflare.config.ts` with `@cloudflare/config`. Its own wrangler gets the Wrangler config it derives from it in `.wrangler/hollware/`: the migrations `@hollware/server` ships, and for local commands the local database `vp dev` serves, in `.cloudflare/state`. `--mode <mode>`, before the command, reads it in that mode, as `vp build --mode` builds it.
- `hollware deploy` builds the Worker with the project's vp and uploads the build with `cf deploy --prebuilt`; log in with `cf auth login` and `wrangler login`, or set `CLOUDFLARE_API_TOKEN`. It writes the public URL, and a domain of its own (`domains`), into `cloudflare.config.ts`. `cf deploy` finds the D1 database, the KV namespace and the buckets by name, and writes no id back.
- `hollware doctor` checks `cloudflare.config.ts`: the SQLite export of `SiteStore`, the bindings, the migrations of the installed `@hollware/server` and the admin of the installed `@hollware/admin`.
- `hollware convert-config` writes `cloudflare.config.ts` from `wrangler.jsonc` and removes it: each Wrangler environment becomes the mode of its name, the comments stay above what they described, Wrangler's own settings (`send_metrics`, `alias`, …) go to `wrangler.config.ts`, and the Durable Object migrations become the classes the Worker exports. It moves the local state of `.wrangler/state` to `.cloudflare/state` and renames each local D1 database as Miniflare names it now, so it keeps its content. Running it again changes nothing.
- The types of the bindings are generated, not committed: `cf workers types` writes them to `.cloudflare/types/index.d.ts`, and `vp dev` and `vp build` keep them current.

To upgrade a project of Hollware 2, in its directory:

1. Move `hollware`, `@hollware/core`, `@hollware/server` and `@hollware/admin` to 3.0.0 together, and take the tool versions of a project `create-hollware@3.0.0 --no-install --no-git` makes: `@cloudflare/vite-plugin` 2.2.0, and `cf` 1.2.0 as a new devDependency.
2. Install, then run `npx hollware convert-config`. If npm answers `ERESOLVE`, as it does over the lockfile of a project whose tools are from 0.3.0, delete `package-lock.json` and `node_modules` and install again. Read the `cloudflare.config.ts` it writes, and commit it with the removal of `wrangler.jsonc`.
3. Take these files of the new starter: `vite.config.ts` (the development override of `cloudflare()` sets env bindings, `{ type: 'text', value }`), `vitest.config.ts` (`cloudflareTest({ config: true, … })`, the migrations of `node_modules/@hollware/server/migrations`), `tsconfig.json` (`./.cloudflare/types/index.d.ts` in `types`) and `src/env.d.ts`, which types `SITES`. Delete `worker-configuration.d.ts`.
4. In `package.json`, set the scripts `"types": "cf workers types"` and `"check": "cf workers types && vp check"`, and remove `types:check`. Add `.cloudflare/` to `.gitignore`.
5. Run `npx hollware migrate --local` and `npm test`, then `npx hollware deploy`, which migrates the remote database first while the old Worker still serves.

A project whose environments were `env.<name>` of `wrangler.jsonc` builds each with `vp build --mode <name>`, uploads it with `cf deploy --prebuilt`, and runs `hollware --mode <name> migrate --remote`. Guide: https://hollware.com/docs/upgrade/
