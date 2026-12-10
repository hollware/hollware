---
'@hollware/server': minor
'hollware': minor
'create-hollware': minor
---

`@hollware/server` exports `SiteStore`, the Durable Object that holds the content of one site, and `HollwareEnv` gains `SITES`, its namespace. A new project declares both: the starter binds `SITES` to `SiteStore`, makes it a class with SQLite storage in `migrations`, and exports it from `src/worker.ts`. `hollware doctor` reports a project without them, with what to add.
