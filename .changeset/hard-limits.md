---
'@hollware/core': minor
'@hollware/server': minor
---

Hard limits per site, held by the database that owns the rows: a ChangeSet holds at most 1,000 entries, a site keeps 200 ChangeSets open and 50 agents, and a member 50 personal tokens that have not expired or been revoked. One more answers the new error `limit_reached` (409), whichever way it is made (MCP, the admin, the CLI); a site already over a limit keeps changing what it has. With a new, optional `HOLLWARE_WRITE_LIMIT` binding (a Workers Rate Limiting binding of its own, apart from `HOLLWARE_RATE_LIMIT`, which keeps limiting only the routes without a token), the writes of each token, app or agent grant in a site go through it too, and one over it answers `rate_limited` (429), now an error code of its own.
