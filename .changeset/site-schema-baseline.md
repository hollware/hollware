---
'@hollware/server': patch
---

A site's store is built from one schema at version 39 instead of 39 migrations, which makes the Worker smaller. A store that Hollware older than 2.2 left behind is refused: open it with Hollware 2.2 first, then with this version.
