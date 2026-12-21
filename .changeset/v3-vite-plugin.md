---
'hollware': minor
'create-hollware': minor
---

`hollware/vite` exports `hollware()`, the Vite plugin that builds a Hollware Worker as Hollware measures it: the MCP SDK's JSON Schema validator and OpenTelemetry API answered by `@hollware/server/mcp-shims` and `@hollware/server/otel-shims`, one startup chunk, the RPC reads and the previews in chunks of their own, and the other lazy chunks merged up to 96 KiB only where no two chunks import each other. Rolldown's own merge could make two chunks that import each other, and the Worker then ran one before the other had set its exports: `unpublish`, `set_menu` and `preview_entry` answered 500. The Worker of the playground is 555.6 KiB gzipped instead of 561.2, in 13 chunks instead of 18.

New projects have it. An existing project edits `vite.config.ts` once, and then takes later changes to how the Worker is built with the package:

- add `import { hollware } from 'hollware/vite'`, and `hollware()` after `cloudflare(…)` in `plugins`;
- remove the `resolve` block (the `@modelcontextprotocol/server/_shims` and `@opentelemetry/api` aliases), the `build` block (`minify` and `rolldownOptions`) and the `fileURLToPath` import;
- keep `hollware` in `devDependencies`, as the starter has it.
