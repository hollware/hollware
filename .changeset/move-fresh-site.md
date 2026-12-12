---
'@hollware/server': patch
---

The cron writes the definitions of the config before it moves a site to its SiteStore, so a site moved before its first request keeps its definition.
