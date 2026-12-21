---
'create-hollware': patch
---

Keep RPC reads separate from write handlers and merge small lazy chunks to reduce the Worker upload. Existing projects can copy the starter's `build` configuration into Vite.
