---
'hollware': minor
---

`hollware move-site` moves the content of a site from D1 to its SiteStore: it marks the site as moving, and the cron copies it, checks the copy and switches it within a minute. Run it again to see where the move is. It refuses a project whose Worker binds no SiteStore.
