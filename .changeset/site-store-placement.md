---
'@hollware/server': minor
---

A site says where it keeps its content: the new column `sites.store` is `d1`, the default, or `site`, its `SiteStore`. The operations, the cron trigger, the read API and RPC, and the admin read and write a site's content where it says. Every site stays in D1 until it is moved.
