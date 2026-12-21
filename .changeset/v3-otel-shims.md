---
'@hollware/server': minor
'create-hollware': patch
---

`@hollware/server/otel-shims` answers the OpenTelemetry API that the MCP SDK imports since 2.5 and uses only with `openTelemetry: true`, which Hollware never sets. New projects alias `@opentelemetry/api` to it in `vite.config.ts`, 2.7 KiB less gzipped; an existing project adds `'@opentelemetry/api': fileURLToPath(import.meta.resolve('@hollware/server/otel-shims'))` next to its `@modelcontextprotocol/server/_shims` alias.
