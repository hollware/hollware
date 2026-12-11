---
'@hollware/server': patch
---

The cron asks each site once a minute what it has due, in one batch, and runs only the work that is due: an idle site in its SiteStore takes one call a minute.
