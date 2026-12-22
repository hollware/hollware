---
'@hollware/core': patch
'@hollware/server': patch
'hollware': patch
---

`GET /v1/admin/tokens` and `hollware token list` show of a bounded token exactly the scopes the Worker grants it: those its bounds store, with the scopes they imply, that a bounded token may hold (`BOUNDED_SCOPES`) and the role of its member allows. A row edited by hand to hold `content:publish`, `schema:admin` or a string that is no scope shows none of them, and a bounded token granted nothing is refused, by the Worker and in both lists. `boundedGrant` of `@hollware/core` is that one rule, beside `ROLES`, `ROLE_SCOPES`, `isRole` and `effectiveScopes`, which moved to core from the server.
