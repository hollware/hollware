---
'hollware': minor
'create-hollware': minor
---

`hollware/vite` exports `hollware()`, the Vite plugin that builds a Hollware Worker as Hollware measures it: the MCP SDK's JSON Schema validator and OpenTelemetry API answered by `@hollware/server/mcp-shims` and `@hollware/server/otel-shims`, the tables of Markdown by `@hollware/server/entity-shims` and `@hollware/server/unicode-shims`, minified, one startup chunk named by its hash, and `hollwareChunks()` after it, which puts the RPC reads and the previews in chunks of their own and merges the other lazy chunks up to 96 KiB only where no two chunks import each other.

New projects have it. An existing project edits `vite.config.ts` once, and then takes later changes to how the Worker is built with the package:

- add `import { hollware } from 'hollware/vite'`, and `hollware()` after `cloudflare(…)` in `plugins`, in place of `hollwareChunks()` if the project has it;
- keep `root: import.meta.dirname`, or add it: the lazy chunks are named from the Vite root;
- remove the `resolve` block (the `@modelcontextprotocol/server/_shims` and `@opentelemetry/api` aliases), the `build` block (`minify` and `rolldownOptions`) and the `fileURLToPath` import;
- keep `hollware` in `devDependencies`, as the starter has it.
