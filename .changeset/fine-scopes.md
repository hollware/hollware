---
'@hollware/core': minor
'@hollware/server': minor
---

Fine scopes, one per primitive: `entries:write`, `changesets:write`, `menus:manage` and `media:write`, which `content:write` implies, and `versions:manage`, `analytics:manage` and `webhooks:manage`, which `schema:admin` implies (`IMPLIED`). Each operation that writes asks for the fine scope of its primitive, besides any other scope it needed, so a token may hold one primitive alone, such as `menus:manage` to set menus and nothing else. A token or OAuth grant that holds `content:write` or `schema:admin` keeps doing what it did: the roles grant the fine scopes their broad ones imply, the OAuth server lists every scope, and the consent page names each one. An agent may ask for the fine scopes of an author.
