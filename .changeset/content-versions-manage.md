---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
'@hollware/nuxt': patch
---

The versions of a collection are managed over MCP and in the admin, all with `schema:admin`: `create_content_version` adds an empty version under a key, with the definition of `from` (stable when not given), in prerelease and public; `update_content_version` changes the label, order, maintenance, visibility or indexing of a version named by its key, never an alias, and an archived version answers `archived` to every write of its entries; `set_content_version_alias` points an alias at a ready version, or removes it with `null`, and `stable` moves but is never removed. `list_entries` answers the `contentVersion` it listed, even with no entries, and the list tags of `@hollware/nuxt` end with it.
