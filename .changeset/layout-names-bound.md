---
'@hollware/server': patch
---

The entries that name a recipe are read in one statement of seven bound values, however many versions and recipes a site has, where many versions sharing a field went over SQLite's limit.
