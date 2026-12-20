---
'@hollware/server': minor
'create-hollware': patch
---

`@hollware/server/mcp-shims` gives the MCP SDK its JSON Schema validator on the one copy of `@cfworker/json-schema` that Hollware already loads, instead of the copy the SDK carries inside it. A new project aliases it in `vite.config.ts`; add its `resolve`, and the `import { fileURLToPath } from 'node:url'` it needs, to yours to upload about 6 KiB less, gzipped.
