---
'@hollware/server': patch
---

Let the owner of a site in the trash download its backups from `GET /v1/backups/:date` again, to recover its content before it is purged. A site made again with the same key still never reads the backups of the one before.
