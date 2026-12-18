---
'create-hollware': patch
---

A new project builds the modules its Worker imports at startup into one chunk. On the playground that is 14 KiB less gzipped in all, and 12 KiB less gzipped in the modules a cold start imports. A project you already have takes the same `build.rolldownOptions` in its `vite.config.ts`.
