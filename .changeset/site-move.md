---
'@hollware/server': minor
---

The cron moves a site whose store is `moving` from D1 to its SiteStore: it copies every table of the site a page at a time, skips what an earlier attempt copied, checks that both hold the same rows, and only then marks the site `site`. A Worker that binds no SITES logs why the site stays moving.
