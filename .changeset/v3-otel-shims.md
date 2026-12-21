---
'@hollware/server': minor
'create-hollware': patch
---

`@hollware/server/otel-shims` answers the OpenTelemetry API that the MCP SDK imports since 2.5 and uses only with `openTelemetry: true`, which Hollware never sets. `hollware()` of `hollware/vite` aliases `@opentelemetry/api` to it, 2.7 KiB less gzipped.
