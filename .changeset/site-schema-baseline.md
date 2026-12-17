---
'@hollware/server': patch
---

A site's store is built from the schema Hollware 2.2.2 left, at version 38, instead of 38 migrations, which makes the Worker smaller. A store that an older Hollware left is refused: upgrade to Hollware 2.2.2, read or write each site once, then upgrade to this version.
