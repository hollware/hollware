---
'hollware': patch
---

3.0.1 is the first published release of Hollware 3: 3.0.0 never reached npm, and this release ships everything its section lists.

`hollware deploy` never writes in a `cloudflare.config.ts` that is read by mode: one that is a function, or any config with `--mode`. While the public URL of the mode is missing, or `--url` names another, it stops before it uploads anything and names the line to write; a domain the worker of the mode does not serve it names too. In a config of one worker it still writes the URL and the domain, and a `--url` on workers.dev before the only deploy instead of after a first one.

`hollware deploy` deploys only a project built with Vite: from 3.0 on it uploads the build of `@cloudflare/vite-plugin` with `cf`, and a project without a `vite.config.ts` takes the one of a new project.

`hollware()` of `hollware/vite` answers `@opentelemetry/api` with `@hollware/server/otel-shims` to the MCP SDK alone, so any other dependency of the project keeps the real API.

`hollware convert-config` removes `wrangler.jsonc` only once the local state is moved, so a run that failed halfway finishes when it runs again, and it imports only the helpers of `cf/config` the file calls.
