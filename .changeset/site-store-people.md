---
'@hollware/server': patch
---

The SQL of a site's content no longer reads `users`: names come from a separate lookup, and a review keeps the name of who asked for its events (migration 0041).
