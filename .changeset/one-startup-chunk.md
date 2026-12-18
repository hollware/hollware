---
'create-hollware': patch
---

A new project builds what its Worker runs at startup into one chunk: 14 KiB less gzipped in all, and 12 KiB less read at every cold start. A project you already have takes the same `build.rolldownOptions` in its `vite.config.ts`.
