---
'create-hollware': patch
---

Keep RPC reads separate from write handlers and merge small lazy chunks to reduce the Worker upload. Existing projects get it with `hollware()` of `hollware/vite`.

Group preview code separately and keep menu and block queries with public reads.
