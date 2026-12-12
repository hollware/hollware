---
'@hollware/server': patch
---

A rollback that finds the release already moved looks for its idempotency key again before it answers conflict, so a retry that races the rollback it repeats is answered as that rollback, replayed.
