---
'hollware': patch
---

3.0.1 is the first published release of Hollware 3: 3.0.0 never reached npm, and this release ships everything its section lists.

`hollware deploy` uploads nothing until it knows it can write the public URL. In a `cloudflare.config.ts` with several modes, whose `HOLLWARE_PUBLIC_URL` it cannot tell apart, it stops first and asks you to write the URL of that mode. A `--url` on workers.dev is written before the only deploy, instead of after a first one. In a config that reads its mode it adds no custom domain by itself: it names the `domains` line the worker of that mode needs.

`hollware deploy` deploys only a project built with Vite: from 3.0 on it uploads the build of `@cloudflare/vite-plugin` with `cf`, and a project without a `vite.config.ts` takes the one of a new project.

`hollware()` of `hollware/vite` answers `@opentelemetry/api` with `@hollware/server/otel-shims` to the MCP SDK alone, so any other dependency of the project keeps the real API.

`hollware convert-config` removes `wrangler.jsonc` only once the local state is moved, so a run that failed halfway finishes when it runs again, and imports only the helpers of `cf/config` the file calls.
