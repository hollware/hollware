---
'@hollware/server': patch
'hollware': patch
---

A bounded token stays bounded while a Worker of 2.4 still serves after `hollware migrate`. `hollware token create` with `--collections`, `--paths` or `--changeset` stores the token's scopes in its bounds and none in its `scopes` column, so a Worker that reads no bounds grants it nothing and refuses every operation and route; Hollware reads the scopes of a bounded token from its bounds. A bounded token whose bounds hold no scopes, which only an unreleased 2.5.0 stored, is refused as revoked: `hollware token list` shows it as `refused`, and a new token replaces it. `hollware token list` and the admin's list of tokens show a bounded token's scopes from its bounds.

A bounded token reads no public path or URL: `search`, `list_entries` and `get_entry` answer it each entry's `path` as `null` and each passage's `url` as `null`, as `describe_site` answers it no routes.
