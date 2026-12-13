---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
---

A field marked `.meta(hollware({ index: true }))` is indexed by its kind: a string, a date, a number, a boolean or an array of strings; any other is a problem of the config. `list_entries` with `published: true`, `listEntries` over RPC and the read API filter what the site publishes with `where`, every condition at once, by `eq`, `ne`, `in`, `lt`, `lte`, `gt`, `gte`, `contains` for an array and `exists`, and order it by one indexed field with `orderBy`. Version 21 of the site store's schema keeps the index in `field_index`, written by a trigger in the same transaction as every publish, unpublish, move, activation and rollback; the cron fills the index of a field after it is declared, and until then `where` on it answers `unavailable`. A field that is not indexed, a value of another type or an operator its kind has not is `invalid_input`, which names the indexed fields. `@hollware/client` takes `where` and `orderBy`, over the binding and HTTP. The MCP instructions tell an agent how to filter what is published.
