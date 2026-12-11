---
'@hollware/server': patch
---

Once a site moved to its SiteStore, the cron deletes the copy of its content that D1 kept, a page at a time. D1 now accepts the deletes of a site kept in its SiteStore, and still refuses its inserts and updates. While a site moves, D1 refuses all three.
