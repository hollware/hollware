---
'@hollware/server': minor
---

D1 fences the content of a site that is not kept there: triggers refuse every insert, update and delete of its tables for a site whose `sites.store` is `moving` or `site`, so a Worker that still places it in D1 fails instead of writing what no one reads. A site that `moving` is read from D1 while its writes wait.
