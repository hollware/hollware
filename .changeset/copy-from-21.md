---
'@hollware/server': patch
---

A copy of a content version that was running when a site moves past 2.1 ends as the site's store upgrades: its receipt fails, saying to delete the version and copy it again, and the version stays as it was, so a version still preparing can be deleted.
